// Facebook results table shows the same columns as Instagram: views, reach, likes, comments, saves, shares.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const ui = readFileSync(new URL("../src/marketing/pages/DirectPublishPage.tsx", import.meta.url), "utf8");
const srv = readFileSync(new URL("../server/_direct-meta.ts", import.meta.url), "utf8");
assert.ok(ui.includes("<th>المنشور</th><th>التاريخ</th><th>المشاهدات</th><th>الوصول</th><th>الإعجابات</th><th>التعليقات</th><th>الحفظ</th><th>المشاركات</th></tr></thead>\n                <tbody>{data.facebookPosts"));
assert.ok(/number\(item\.views\)\}<\/td><td>\{number\(item\.reach\)\}<\/td><td>\{number\(item\.reactions\)/.test(ui));
assert.ok(/post_media_view/.test(srv) && /post_total_media_view_unique/.test(srv) && /views: null as number \| null, reach: null as number \| null, saved: null/.test(srv));
console.log("facebook results columns: passed");
