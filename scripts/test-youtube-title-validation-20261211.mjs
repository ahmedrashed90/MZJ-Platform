import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

const yt = fs.readFileSync("shared/youtube-publishing.ts", "utf8");
const fn = yt.match(/export function youtubeSafeTitle[\s\S]*?\n}\n/)[0];
const js = ts.transpileModule(fn, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^export /gm, "");
const { youtubeSafeTitle } = new Function(`${js}; return { youtubeSafeTitle };`)();

// A valid title is never touched.
assert.equal(youtubeSafeTitle("سيدان ولا SUV ولا بيك أب؟ استخدامك يحدد"), "سيدان ولا SUV ولا بيك أب؟ استخدامك يحدد");
// A whole caption (several lines, over 100 characters) becomes its first line.
const caption = "سيدان ولا SUV ولا بيك أب؟\nاستخدامك هو اللي يحدد. عرّفنا احتياجك ونقترح لك الأنسب.\n\n920014635 | mzjcars.com";
assert.equal(youtubeSafeTitle(caption), "سيدان ولا SUV ولا بيك أب؟");
// A single very long line is cut at a word boundary to 100 characters at most; angle brackets are removed.
const long = youtubeSafeTitle(("كلمة ").repeat(60));
assert.ok([...long].length <= 100 && !long.endsWith(" "));
assert.ok(!/[<>]/.test(youtubeSafeTitle("عنوان <خطر>\nسطر ثاني")));
assert.equal(youtubeSafeTitle(""), "");
assert.match(yt, /title: youtubeSafeTitle\(text\(input\.title\) \|\| text\(seed\.title\)\)/, "normalize uses the safe title");

// Source guards: YouTube validation uses the direct connection; a post that cannot start keeps its reason.
const idx = fs.readFileSync("server/marketing/index.ts", "utf8");
const validate = idx.slice(idx.indexOf("async function validateWorkflowPublication"));
assert.match(validate.slice(0, 2500), /direct_social_connections where provider='youtube'/);
assert.ok(validate.indexOf("provider='youtube'") < validate.indexOf("marketing.platform_connections where platform="), "YouTube returns before the old connection check");
const wf = fs.readFileSync("server/marketing/workflow.ts", "utf8");
assert.match(wf, /blockedError: message\.slice\(0, 300\)/);
assert.match(fs.readFileSync("server/agent/_agent-publish-brief.ts", "utf8"), /تعذّر بدء النشر/);
console.log("youtube title validation test passed");
