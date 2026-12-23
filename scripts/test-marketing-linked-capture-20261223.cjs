// An executor sees the photography of their own ideas only.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert');
const ts = require('typescript');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'shared/marketing-workflow.ts'), 'utf8');
const start = source.indexOf('export function linkedCaptureItemIds');
assert(start > 0);
const exportsBox = {};
new Function('exports', ts.transpileModule(source.slice(start), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exportsBox);
const linked = exportsBox.linkedCaptureItemIds;

// Same shape as TSK-000233: photography on every idea, the editor on three of them.
const items = [];
for (let idea = 1; idea <= 9; idea++) items.push({ id: `p${idea}`, assigned_to: 'naji', delivery_mode: 'drive_link', idea_name: `idea ${idea}` });
for (const idea of [1, 4, 7]) items.push({ id: `e${idea}`, assigned_to: 'editor', delivery_mode: 'files', idea_name: `idea ${idea}` });
items.push({ id: 'o2', assigned_to: 'other', delivery_mode: 'files', idea_name: 'idea 2' });

assert.deepStrictEqual([...linked(items, 'editor')].sort(), ['p1', 'p4', 'p7']);
assert.deepStrictEqual([...linked(items, 'nobody')], []);
// Codes win over titles when both sides have one; a missing code falls back to the title.
const codes = { e1: 'C9', p9: 'C9', p1: 'C1' };
assert.deepStrictEqual([...linked(items, 'editor', id => codes[id] || '')].sort(), ['p4', 'p7', 'p9']);

const server = fs.readFileSync(path.join(root, 'server/marketing/workflow.ts'), 'utf8');
assert(server.includes('linkedCapture.has(i.id)'));
assert(!server.includes("isColleagueOnTask && i.delivery_mode === 'drive_link'"));
console.log('linked capture visibility: ok');
