const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { PassThrough, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = path.resolve(__dirname,'..');
const load = createLoader(root);
const {assertFinalMediaDimensions,mediaDimensions,ENFORCE_FINAL_MEDIA_DIMENSIONS}=load('shared/marketing-media-dimensions.ts');
const {mediaByteRange,mediaResponseRange,inlineMediaMime}=load('server/marketing/media-range.ts');
const format=(width,height)=>({id:`${width}x${height}`,name:'target',width,height});
const square=format(1080,1080),portrait=format(1080,1920),landscape=format(1920,1080);
const checks=[];
function test(name,fn){checks.push([name,fn]);}
test('Exact square, portrait and landscape dimensions are accepted',()=>{
 for(const f of [square,portrait,landscape])assert.deepEqual(assertFinalMediaDimensions(f,[f]),{width:f.width,height:f.height});
});
test('Wrong pixels and swapped orientation are rejected, even at matching aspect ratio',()=>{
 assert.throws(()=>assertFinalMediaDimensions({width:720,height:720},[square]));
 assert.throws(()=>assertFinalMediaDimensions(portrait,[landscape]));
 assert.throws(()=>assertFinalMediaDimensions(square,[square,portrait]));
});
test('Missing, zero, non-integral or unconfigured dimensions fail closed',()=>{
 for(const invalid of [undefined,null,{}, {width:0,height:1080},{width:1080.5,height:1080}])assert.throws(()=>assertFinalMediaDimensions(invalid,[square]));
 assert.throws(()=>assertFinalMediaDimensions(square,[{name:'unknown'}]));
 assert.throws(()=>assertFinalMediaDimensions(square,[]));
 assert.equal(mediaDimensions(null),null);
});
test('HTTP ranges accept browser open-ended, bounded and suffix requests only',()=>{
 for(const r of ['bytes=0-','bytes=0-1','bytes=200-500','bytes=-8192'])assert.equal(mediaByteRange(r),r);
 for(const r of ['bytes=-','bytes=0-1,5-8','bytes=4-1','bytes=-0','bytes=999999999999999999-','items=0-1','bytes=0-1\r\nx: 2'])assert.equal(mediaByteRange(r),undefined);
});
test('Stored generic MIME is resolved without altering explicit types',()=>{
 assert.equal(inlineMediaMime('application/octet-stream','application/octet-stream','VIDEO.MP4'),'video/mp4');
 assert.equal(inlineMediaMime('application/octet-stream','image/png','x.png'),'image/png');
 assert.equal(inlineMediaMime('application/pdf','application/octet-stream','x.mp4'),'application/pdf');
 assert.equal(inlineMediaMime('application/octet-stream','','constructor'),'application/octet-stream');
});
function extract(source,names,scope){
 const file=ts.createSourceFile('source.ts',fs.readFileSync(path.join(root,source),'utf8'),ts.ScriptTarget.Latest,true);
 const text=file.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)).map(node=>node.getText(file)).join('\n');
 assert.equal(text.split(/(?:^|\n)(?:export )?(?:async )?function /).length-1,names.length);
 const js=ts.transpileModule(text.replace(/\bexport (async function)/g,'$1'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 return new Function(...Object.keys(scope),js+'\nreturn {'+names.join(',')+'};')(...Object.values(scope));
}
function response(){
 const stream=new PassThrough(), headers={}, chunks=[];
 stream.on('data',chunk=>chunks.push(chunk));
 stream.setHeader=(key,value)=>{headers[key.toLowerCase()]=String(value);return stream;};
 stream.status=(code)=>{stream.statusCode=code;return stream;};
 return {stream,headers,chunks};
}
const {pipeMarketingFileResponse}=extract('server/marketing/index.ts',['marketingFileDisposition','pipeMarketingFileResponse'],{clean:v=>String(v??'').trim(),mediaResponseRange,inlineMediaMime,Readable,pipeline});
test('Actual private file response forwards partial body and 206 range headers',async()=>{
 const out=response();
 await pipeMarketingFileResponse(out.stream,new Response(Buffer.from('abc'),{status:206,headers:{'Content-Type':'application/octet-stream','Content-Length':'3','Content-Range':'bytes 4-6/100'}}),{mime_type:'application/octet-stream',original_name:'clip.mp4'},false,'Google Drive');
 assert.equal(out.stream.statusCode,206);assert.equal(out.headers['content-range'],'bytes 4-6/100');assert.equal(out.headers['accept-ranges'],'bytes');assert.equal(out.headers['content-type'],'video/mp4');assert.equal(out.headers['content-length'],'3');assert.equal(out.headers['cache-control'],'private, no-store');assert.equal(Buffer.concat(out.chunks).toString(),'abc');
});
test('Unsatisfiable range retains 416; whole-file download retains 200 and attachment',async()=>{
 const bad=response();await pipeMarketingFileResponse(bad.stream,new Response(null,{status:416,headers:{'Content-Range':'bytes */100'}}),{},false,'Google Drive');assert.equal(bad.stream.statusCode,416);assert.equal(bad.headers['content-range'],'bytes */100');
 const all=response();await pipeMarketingFileResponse(all.stream,new Response('file',{status:200,headers:{'Content-Type':'video/mp4'}}),{mime_type:'video/mp4',original_name:'clip.mp4'},true,'Google Drive');assert.equal(all.stream.statusCode,200);assert.match(all.headers['content-disposition'],/^attachment/);assert.equal(Buffer.concat(all.chunks).toString(),'file');
});
test('Google Drive receives the same range without exposing its token',async()=>{
 let request;
 const {openGoogleDriveFile}=extract('server/_google-drive-storage.ts',['openGoogleDriveFile'],{getGoogleDriveRuntime:async()=>({accessToken:'private-token'}),clean:String,fetch:async(url,init)=>{request={url,init};return new Response('chunk',{status:206});}});
 await openGoogleDriveFile({},'drive-file','*/*','bytes=0-1023');
 assert.equal(request.init.headers.Range,'bytes=0-1023');assert.equal(request.init.headers.Authorization,'Bearer private-token');assert.equal(request.init.headers['Accept-Encoding'],'identity');
 await openGoogleDriveFile({},'drive-file','*/*');assert.equal(request.init.headers.Range,undefined);
});
test('Shared rollout switch gates both upload checks; strict validation precedes staging when enabled; preview keeps format identity',()=>{
 assert.equal(typeof ENFORCE_FINAL_MEDIA_DIMENSIONS,'boolean');
 const task=fs.readFileSync(path.join(root,'src/marketing/workflow/TaskDetail.tsx'),'utf8');
 const upload=task.slice(task.indexOf('async function upload(files:'),task.indexOf('function beginRevision'));
 assert.match(upload,/category === 'final' && ENFORCE_FINAL_MEDIA_DIMENSIONS\s*\? await inspectFinalSelection/);
 assert(upload.indexOf('await inspectFinalSelection')<upload.indexOf('await persist()'));
 assert(upload.indexOf('await inspectFinalSelection')<upload.indexOf('await uploadWorkFile'));
 assert(upload.includes('dimensions: dimensions[index]'));
 const server=fs.readFileSync(path.join(root,'server/marketing/workflow.ts'),'utf8');
 assert.match(server,/if \(ENFORCE_FINAL_MEDIA_DIMENSIONS\) \{\s*assertFinalMediaDimensions\(body.dimensions/);
 assert(server.indexOf('assertFinalMediaDimensions(body.dimensions')<server.indexOf('insert into marketing.files',server.indexOf('async function prepareUpload')));
 assert(server.includes('mediaByteRange(request.headers.range)'));
 const preview=fs.readFileSync(path.join(root,'src/marketing/workflow/components.tsx'),'utf8');
 assert(preview.includes('aspectRatio: `${dimensions.width} / ${dimensions.height}`'));
 assert(preview.includes('file.format_id'));assert(preview.includes('onLoadedMetadata'));assert(preview.includes('onError'));assert(preview.includes('!started ? <button'));assert(preview.includes('25000'));
});
// Exercise the transpiled preview component with deterministic hook and JSX
// stand-ins. No browser, database or Drive connection is needed for this UI contract.
function previewHarness(file,format){
 const states=[];let cursor=0;
 const element=(type,props,key)=>({type,props:props||{},key});
 const previewLoad=createLoader(root,{
  react:{useState(initial){const i=cursor++;if(!(i in states))states[i]=initial;return [states[i],next=>{states[i]=typeof next==='function'?next(states[i]):next;}];},useEffect(){},cloneElement(){},isValidElement(){return false;}},
  'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'fragment'},
  '@phosphor-icons/react':new Proxy({},{get:(_target,name)=>String(name)}),
  'src/components/Modal.tsx':{Modal:'Modal'},
  'src/marketing/workflow/api.ts':{fileUrl:(id,download)=>`/test/${id}${download?'?download=1':''}`,useWorkQuery(){}}
 },{'src/marketing/workflow/components.tsx':'\nexport { MediaFilePreview };'});
 const {MediaFilePreview}=previewLoad('src/marketing/workflow/components.tsx');
 const render=()=>{cursor=0;return MediaFilePreview({file,format});};
 return render;
}
function descendants(node){
 if(Array.isArray(node))return node.flatMap(descendants);
 if(!node||typeof node!=='object')return [];
 return [node,...descendants(node.props?.children)];
}
function visibleText(node){
 if(Array.isArray(node))return node.map(visibleText).join('');
 if(node==null||typeof node==='boolean')return '';
 if(typeof node==='object')return visibleText(node.props?.children);
 return String(node);
}
const findNode=(tree,predicate)=>descendants(tree).find(predicate);
test('Video controls render real Arabic and allow play, error and retry',()=>{
 const render=previewHarness({id:'old-video',name:'clip.mp4',mime_type:'video/mp4'},portrait);
 let tree=render();const play=findNode(tree,n=>n.props.className==='mkw-preview-play');
 assert.equal(visibleText(play),'تشغيل الفيديو');assert(!findNode(tree,n=>n.type==='video'));
 assert(!/\\u[0-9a-f]{4}/i.test(visibleText(tree)));
 play.props.onClick();tree=render();let video=findNode(tree,n=>n.type==='video');
 assert.equal(video.props.src,'/test/old-video');assert.equal(video.props.controls,true);
 video.props.onLoadedMetadata({currentTarget:{videoWidth:1600,videoHeight:2844}});
 video.props.onLoadedData();tree=render();assert(!findNode(tree,n=>n.props.role==='status'));
 assert.match(visibleText(tree),/1600 × 2844/);assert(!findNode(tree,n=>n.props.role==='alert'));
 video=findNode(tree,n=>n.type==='video');video.props.onError();tree=render();
 const notice=findNode(tree,n=>n.props.role==='alert');assert.match(visibleText(notice),/تعذر تحميل المعاينة/);
 const retry=findNode(notice,n=>n.type==='button');assert.equal(visibleText(retry),'إعادة المحاولة');
 retry.props.onClick();tree=render();video=findNode(tree,n=>n.type==='video');assert.equal(video.key,1);
 assert(!findNode(tree,n=>n.props.role==='alert'));
});
test('Historical images keep their natural aspect ratio and neutral original dimensions',()=>{
 for(const [format,width,height] of [[square,1600,1600],[portrait,1600,2844],[landscape,2844,1600],[{...portrait,width:1080,height:1350},1600,2000]]){
  const render=previewHarness({id:'old-image',name:'design.png',mime_type:'image/png'},format);
  let tree=render();findNode(tree,n=>n.type==='img').props.onLoad({currentTarget:{naturalWidth:width,naturalHeight:height}});tree=render();
  const stage=findNode(tree,n=>n.props.className==='mkw-preview-stage');assert.equal(stage.props.style.aspectRatio,`${width} / ${height}`);
  const label=findNode(tree,n=>n.props.className==='mkw-preview-actual-dimensions mkw-muted');assert.match(visibleText(label),new RegExp(`${width} × ${height}`));
  assert(!visibleText(tree).includes('يختلف عن المطلوب'));assert(!findNode(tree,n=>n.props.role==='alert'));
  assert.throws(()=>assertFinalMediaDimensions({width,height},[format]));
 }
});
(async()=>{let passed=0;for(const [name,fn] of checks){try{await fn();console.log('PASS:',name);passed++;}catch(e){console.error('FAIL:',name,e);process.exitCode=1;}}console.log(`${passed}/${checks.length} final media size and preview checks passed`);})().catch(e=>{console.error(e);process.exitCode=1;});
