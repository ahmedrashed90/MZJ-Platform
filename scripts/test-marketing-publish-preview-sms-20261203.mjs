import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');

const transpile = (file, mocked = () => ({})) => {
  const content = fs.readFileSync(file, 'utf8');
  const result = ts.transpileModule(content, {
    fileName: file, reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const errors = (result.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error);
  assert.equal(errors.length, 0, `Invalid TypeScript syntax: ${file} ${errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('; ')}`);
  const exports = {};
  vm.runInNewContext(result.outputText, { exports, require: mocked, console, Date, Error, Set, Map, Object, String, Number, RegExp }, { filename:file });
  return exports;
};

const publishing = transpile('shared/marketing-publishing.ts');
const workflow = transpile('shared/marketing-workflow.ts', id => {
  assert.equal(id, './marketing-publishing.js');
  return publishing;
});
const makeFile = (id, name, format_id, order_index, mime_type = name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg') =>
  ({ id, name, format_id, order_index, mime_type, category:'final', status:'ready' });
const images = [makeFile('a','a.jpg','main',2), makeFile('b','b.jpg','main',1), makeFile('c','c.jpg','main',3)];
const regular = workflow.selectWorkflowPreviewFiles(images,'image',{postTypeName:'بوست صور',ideaName:'عرض سيارة'});
// 20261207 (owner): more than one image in the same size is a carousel on every platform, whatever the post type is called.
assert.equal(regular.files.length, 3);
assert.equal(regular.files.map(f=>f.id).join(','), 'b,a,c', 'preview respects order_index');
assert.equal(regular.carousel, true);
const single = workflow.selectWorkflowPreviewFiles([images[1]],'image',{postTypeName:'بوست صور',ideaName:'عرض سيارة'});
assert.equal(single.files.length, 1); assert.equal(single.files[0].id, 'b'); assert.equal(single.carousel, false);
const video = workflow.selectWorkflowPreviewFiles([makeFile('v1','v1.mp4','video',1),makeFile('v2','v2.mp4','video',2)],'video',{ideaName:'فيديو'});
assert.equal(video.files.length, 1); assert.equal(video.carousel, false);
const carousel = workflow.selectWorkflowPreviewFiles(images,'image',{postTypeName:'كاروسيل إنستجرام'});
assert.equal(carousel.files.length,3);assert.equal(carousel.carousel,true);
assert.equal(carousel.files.map(f=>f.id).join(','),'b,a,c');
const mixed = workflow.selectWorkflowPreviewFiles([...images,makeFile('other','other.jpg','other',1)],'image',{ideaName:'كاروسيل للسيارات'});
assert.equal(mixed.files.length,3,'no cross-format duplicates in carousel');
const videoInImages = workflow.selectWorkflowPreviewFiles([...images,makeFile('v','v.mp4','main',4)],'image',{postTypeName:'كاروسيل'});
assert.equal(videoInImages.files.length,3,'carousels only contain images');

for (const file of [
  'src/marketing/workflow/PublishMediaPreview.tsx',
  'src/marketing/workflow/PublishPage.tsx',
  'src/marketing/components/MarketingSmsSettings.tsx',
  'server/marketing/sms-settings.ts',
  'server/_marketing-sms-reminders.ts',
]) {
  const result = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName:file,reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX},
  });
  assert.equal(result.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length || 0, 0, file);
}

const endpoint = fs.readFileSync('server/marketing/sms-settings.ts','utf8');
const settings = fs.readFileSync('src/marketing/components/MarketingSmsSettings.tsx','utf8');
const tracking = fs.readFileSync('server/tracking/sms.ts','utf8');
assert.match(endpoint,/request\.method === 'POST'/);
assert.match(endpoint,/hasPermission\(user,'settings\.marketing\.manage'\)/);
assert.match(endpoint,/sendMarketingSmsTest\(body\.phone,user\.id\)/);
assert.match(settings,/testPhone/);assert.match(settings,/onClick=\{\(\)=>void sendTest\(\)\}/);
assert.match(tracking,/source: "sales\.html"/);

let reservationCount=0,queueCount=0,normalizedPhone='';
const mockSql = async (parts,...values) => {
  const query = parts.join('');
  if (/insert into marketing\.sms_test_deliveries/.test(query)) {
    reservationCount++;
    return reservationCount === 1 ? [{ id:'reservation-id' }] : [];
  }
  return [];
};
const mock = id => {
  if (id === './_db.js') return {getSql:()=>mockSql,tryWithDatabaseAdvisoryLock:async()=>({acquired:false})};
  if (id === './_firebase-sms.js') return {queueFirebaseSms:async data=>{queueCount++;normalizedPhone=data.phone;assert.equal(data.source,'marketing');assert.equal(data.meta.test,true);return {documentId:'test-document-id'};}};
  if (id === './_phone-utils.js') return {normalizePhone(value){const digits=String(value??'').replace(/\D/g,'');return /^05\d{8}$/.test(digits)?'966'+digits.slice(1):digits;}};
  throw new Error('Unexpected import: '+id);
};
const sms = transpile('server/_marketing-sms-reminders.ts',mock);
await assert.rejects(sms.sendMarketingSmsTest('invalid','00000000-0000-0000-0000-000000000001'), /أدخل رقم جوال سعودي صحيح/);
assert.equal(queueCount,0,'bad phone must never queue');
const sent = await sms.sendMarketingSmsTest('0501234567','00000000-0000-0000-0000-000000000001');
assert.equal(sent.status,'queued');assert.equal(sent.documentId,'test-document-id');
assert.equal(normalizedPhone,'966501234567');
await assert.rejects(sms.sendMarketingSmsTest('0501234567','00000000-0000-0000-0000-000000000001'),/خلال الدقيقة الحالية/);
assert.equal(queueCount,1,'no duplicate test within a minute');
console.log('PASS: single image/video preview, carousel grouping/order, isolated Marketing SMS+ test + cooldown');
