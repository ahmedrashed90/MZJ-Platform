// Carousel ideas: the executor picks the image of each position; the count comes from the brief («الصورة 1 من 4»); upload keeps that order.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const ui = readFileSync(new URL("../src/marketing/workflow/TaskDetail.tsx", import.meta.url), "utf8");
assert.ok(/export function carouselImageCount\(idea: string\)/.test(ui) && /الصورة\\s\+\\d\+\\s\+من\\s\+\(\\d\+\)/.test(ui));
assert.ok(/data-testid="carousel-slots"/.test(ui) && /رفع الصور بالترتيب/.test(ui));
assert.ok(/filter\(\(file\): file is File => Boolean\(file\)\)/.test(ui) && /void upload\(ordered, 'final', \[format\.id\], true\)/.test(ui), "uploads the slots in order");
assert.ok(/disabled=\{busy \|\| \(slotFiles\[format\.id\] \|\| \[\]\)\.filter\(Boolean\)\.length !== carouselCount\}/.test(ui), "needs every position filled");
assert.ok(/carouselCount <= 1 && <label className="mkw-upload-action">/.test(ui), "single image keeps the plain picker");
// same count logic, executed
const count = (idea) => { let t = 1; for (const m of String(idea || "").matchAll(/الصورة\s+\d+\s+من\s+(\d+)/g)) t = Math.max(t, Number(m[1]) || 1); return Math.min(t, 10); };
assert.equal(count("بريف إبداعي:\nالصورة 1 من 4 — الغلاف\nالصورة 2 من 4"), 4);
assert.equal(count("صورة واحدة"), 1);
console.log("carousel slots: passed");
// Re-opening approved files is allowed while the post was never sent (still «waiting»): its preparation is cancelled and rebuilt later.
const wf = readFileSync(new URL("../server/marketing/workflow.ts", import.meta.url), "utf8");
assert.ok(/schedule\.status not in \('cancelled','waiting'\)/.test(wf), "waiting preparations do not block undoing approval");
assert.ok(/update marketing\.publish_schedule set status='cancelled',\n\s+publish_options=[^\n]+autoActivationOff[^\n]+\n\s+where status='waiting' and id in/.test(wf), "waiting preparations are cancelled");
assert.ok(/لا يمكن التراجع عن اعتماد منتج مرتبط بنشر مجدول أو منشور/.test(wf), "scheduled/published still block");
console.log("undo approval with waiting prep: passed");
// The carousel image count comes from the idea bank (ideas page «N صور»), attached to each image item of a task.
assert.ok(/async function withCarouselCounts/.test(wf) && /strategyRead\('idea_detail', \{ code \}\)/.test(wf) && /item\.carousel_count = hit\.count/.test(wf));
assert.ok(/result = await withCarouselCounts\(sql, await taskSummary\(/.test(wf));
assert.ok(/Math\.max\(item\.carousel_count \|\| 1, carouselImageCount\(item\.idea\)\)/.test(ui));
console.log("carousel count from idea bank: passed");
assert.ok(/Undoing ONE size only matters to posts that were built from that size's files/.test(wf) && /jf\.format_id=\$\{requestedFormat \|\| null\}::text/.test(wf), "undoing one size is blocked only by posts that used that size");
console.log("undo one size: passed");
assert.ok(/set status='revision',approved_at=null,approved_by=null,\s+submitted_at=coalesce\(submitted_at,now\(\)\),updated_at=now\(\)\s+where item_id=\$\{itemId\}::uuid and format_id=any\(\$\{formatIds\}::text\[\]\) and status='approved'`;\s+await tx`update marketing\.work_items set status='editing'/.test(wf), "undoing approval reopens the files for the executor (editing)");
console.log("undo reopens for editing: passed");
const schemaSrc = readFileSync(new URL('../server/_marketing-workflow-schema.ts', import.meta.url), 'utf8');
const taskSrc = readFileSync(new URL('../src/marketing/workflow/TaskDetail.tsx', import.meta.url), 'utf8');
assert.ok(/work_uploads add column if not exists slot_index integer/.test(schemaSrc), "uploads keep the chosen slot");
assert.ok(/slot_index\)\s+values/.test(wf) && /coalesce\(\$\{upload\.slot_index\}::int,/.test(wf), "order_index follows the chosen slot, not the finishing order");
assert.ok(/inOrder \? \{ slot: index \}/.test(taskSrc) && /void upload\(ordered, 'final', \[format\.id\], true\)/.test(taskSrc), "slot uploads send their position");
console.log("slot order: passed");
const dimSrc = readFileSync(new URL('../src/marketing/workflow/mediaDimensions.ts', import.meta.url), 'utf8');
assert.ok(/FINAL_VIDEO_MAX_SECONDS = 60/.test(dimSrc) && /FINAL_VIDEO_MIN_SECONDS = 6/.test(dimSrc), "video length limits");
assert.ok(/item\.media_kind === 'video'\) await assertFinalVideoDurations\(selected/.test(taskSrc), "the length is checked before the upload starts");
assert.ok(/schema-27/.test(schemaSrc) && /hasUploadSlots/.test(schemaSrc) && /runSqlScript\(MARKETING_WORKFLOW_UPLOAD_SLOTS_SQL\)/.test(schemaSrc), "slot_index is migrated by schema-27");
console.log("video length + schema-27: passed");
assert.ok(/work_reorder_final_files/.test(wf) && /async function reorderFinalFiles/.test(wf) && /set order_index=\$\{position\}/.test(wf), "reviewer can fix a carousel's order without touching files");
console.log("reorder action: passed");
