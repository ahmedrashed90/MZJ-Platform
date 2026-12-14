// Executor may upload one or several images per size; several images are a carousel everywhere.
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const detail = read("src/marketing/workflow/TaskDetail.tsx");
// images: multiple pick allowed, no automatic submission after the first pick; video still auto-submits
assert.match(detail, /multiple=\{item\.media_kind === 'image'\}/);
assert.match(detail, /category === 'final' && item\.media_kind === 'video' && index === selected\.length - 1/);
assert.match(detail, /data-testid="carousel-count"/);
assert.match(detail, /الكاروسيل: اختر صورة كل ترتيب/);
// server keeps every image of a format (only video replaces its previous file)
const wf = read("server/marketing/workflow.ts");
assert.match(wf, /kind\.media_kind === 'video'\) await tx`delete from marketing\.work_item_files/);
// publishing: several images become a carousel on Instagram / Facebook / BulkPublish regardless of the post type's name
assert.match(read("server/_instagram-publisher.ts"), /if \(files\.length > 1\) return publishCarousel/);
assert.match(read("server/marketing/index.ts"), /publishFormat==='photo_post'\|\|publishFormat==='carousel'\|\|multipleImages/);
assert.match(read("server/_marketing-bulkpublish.ts"), /imageCount > 1 \? 'multi_image'/);
// preview: carousel by image count
const dir = mkdtempSync(join(tmpdir(), "mzj-car-"));
for (const name of ["marketing-workflow", "marketing-publishing", "marketing-publish-kinds"]) {
  let src = read(`shared/${name}.ts`).replace(/from "(\.\/[^"]+)\.js"/g, 'from "$1.js"');
  writeFileSync(join(dir, `${name}.js`), ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText);
}
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
let mod;
mod = await import(pathToFileURL(join(dir, "marketing-workflow.js")).href);
{
  const f = (i, fmt = "f1") => ({ id: `x${i}`, name: `p${i}.jpg`, mime_type: "image/jpeg", category: "final", status: "ready", format_id: fmt, order_index: i });
  const four = mod.selectWorkflowPreviewFiles([1, 2, 3, 4].map((i) => f(i)), "image", { postTypeName: "بوست صور" });
  assert.equal(four.carousel, true); assert.equal(four.files.length, 4);
  const one = mod.selectWorkflowPreviewFiles([f(1)], "image", { postTypeName: "بوست صور" });
  assert.equal(one.carousel, false); assert.equal(one.files.length, 1);
}
console.log("multi image carousel OK");
