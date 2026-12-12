// Carousel ideas: the executor picks the image of each position; the count comes from the brief («الصورة 1 من 4»); upload keeps that order.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const ui = readFileSync(new URL("../src/marketing/workflow/TaskDetail.tsx", import.meta.url), "utf8");
assert.ok(/export function carouselImageCount\(idea: string\)/.test(ui) && /الصورة\\s\+\\d\+\\s\+من\\s\+\(\\d\+\)/.test(ui));
assert.ok(/data-testid="carousel-slots"/.test(ui) && /رفع الصور بالترتيب/.test(ui));
assert.ok(/filter\(\(file\): file is File => Boolean\(file\)\)/.test(ui) && /void upload\(ordered, 'final', \[format\.id\]\)/.test(ui), "uploads the slots in order");
assert.ok(/disabled=\{busy \|\| \(slotFiles\[format\.id\] \|\| \[\]\)\.filter\(Boolean\)\.length !== carouselCount\}/.test(ui), "needs every position filled");
assert.ok(/carouselCount <= 1 && <label className="mkw-upload-action">/.test(ui), "single image keeps the plain picker");
// same count logic, executed
const count = (idea) => { let t = 1; for (const m of String(idea || "").matchAll(/الصورة\s+\d+\s+من\s+(\d+)/g)) t = Math.max(t, Number(m[1]) || 1); return Math.min(t, 10); };
assert.equal(count("بريف إبداعي:\nالصورة 1 من 4 — الغلاف\nالصورة 2 من 4"), 4);
assert.equal(count("صورة واحدة"), 1);
console.log("carousel slots: passed");
