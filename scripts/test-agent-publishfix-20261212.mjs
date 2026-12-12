// Publish fixes: link lookup from page results (never guessed), stuck posts, stories without links, approval-only wiring.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const src = read("server/agent/_agent-publishfix.ts");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace(/^import .*$/gm, "");
const dir = mkdtempSync(join(tmpdir(), "mzj-fix-"));
writeFileSync(join(dir, "m.mjs"), js);
const { matchPagePost, normCaption, isStoryType } = await import(pathToFileURL(join(dir, "m.mjs")).href);

const cap = "تدور سيارتك بالكاش؟ خلّها أسهل 🔍\nتصفح الموقع، فلتر حسب الفئة";
const posts = [
  { platform: "instagram", permalink: "https://www.instagram.com/reel/AAA/", caption: "تدور سيارتك بالكاش؟ خلّها أسهل 🔍 تصفح الموقع", publishedDay: "2026-12-12" },
  { platform: "instagram", permalink: "https://www.instagram.com/p/BBB/", caption: "تدور سيارتك بالكاش؟ خلّها أسهل 🔍 تصفح الموقع", publishedDay: "2026-12-12" },
  { platform: "facebook", permalink: "https://www.facebook.com/x/videos/111", caption: "تدور سيارتك بالكاش؟ خلّها أسهل", publishedDay: "2026-12-12" },
  { platform: "facebook", permalink: "https://www.facebook.com/x/posts/222", caption: "تدور سيارتك بالكاش؟ خلّها أسهل", publishedDay: "2026-12-12" },
];
const line = (platformCode, postType, day = "2026-12-12", caption = cap) => ({ platformCode, postType, caption, day });
// reel vs post are told apart by the permalink kind
assert.deepEqual(matchPagePost(line("instagram", "فيديو · ريل"), posts, new Set()), { url: "https://www.instagram.com/reel/AAA/" });
assert.deepEqual(matchPagePost(line("instagram", "صور · بوست صور"), posts, new Set()), { url: "https://www.instagram.com/p/BBB/" });
assert.deepEqual(matchPagePost(line("facebook", "فيديو · ريل"), posts, new Set()), { url: "https://www.facebook.com/x/videos/111" });
assert.deepEqual(matchPagePost(line("facebook", "صور · بوست صور"), posts, new Set()), { url: "https://www.facebook.com/x/posts/222" });
// a link already used by another line is never offered again
assert.equal(matchPagePost(line("instagram", "فيديو · ريل"), posts, new Set(["https://www.instagram.com/reel/aaa"])), null);
// wrong day, other caption, too short caption: no match (never guessed)
assert.equal(matchPagePost(line("instagram", "فيديو · ريل", "2026-12-05"), posts, new Set()), null);
assert.equal(matchPagePost(line("instagram", "فيديو · ريل", "2026-12-12", "كابشن مختلف تمامًا عن المنشور الموجود"), posts, new Set()), null);
assert.equal(matchPagePost(line("instagram", "فيديو · ريل", "2026-12-12", "قصير"), posts, new Set()), null);
// two same-kind candidates on the same day are ambiguous, not guessed
const two = [posts[0], { ...posts[0], permalink: "https://www.instagram.com/reel/CCC/" }];
assert.deepEqual(matchPagePost(line("instagram", "فيديو · ريل"), two, new Set()), { ambiguous: true });
assert(normCaption("خلّها أسهل 🔍!") === normCaption("خلها اسهل"), "caption normalisation ignores marks, emoji and hamza");
assert(isStoryType("فيديو · ستوري") && isStoryType("Story") && !isStoryType("بوست صور"));

// wiring
const brief = read("server/agent/_agent-publish-brief.ts");
assert(/isStoryType\(/.test(brief) && /"none"/.test(brief) && /!noLinkExpected/.test(brief) && /noLinkExpected \? \(published/.test(brief), "stories are not reported as missing a link");
assert(/watchPublishFixes\(day\)/.test(read("server/agent/_agent-alerts.ts")), "the watcher runs on the agent tick");
const idx = read("server/agent/index.ts");
assert(/a === "fix_apply"/.test(idx) && /marketing\.agent\.decide/.test(idx) && /applyPublishFix\(/.test(idx), "fix_apply needs the decide permission");
assert(/"publish_fix"/.test(read("server/agent/_agent-proposals.ts")), "proposal kind exists");
// nothing is saved without approval: the watcher only creates a proposal; saves/resets live in applyPublishFix
const watch = src.slice(src.indexOf("export async function watchPublishFixes"), src.indexOf("export async function applyPublishFix"));
assert(!/saveAgentPostUrl|resetAgentStuckPublication/.test(watch), "the watcher never saves or resets");
assert(/saveAgentPostUrl\(/.test(src) && /resetAgentStuckPublication\(/.test(src), "approval applies through the normal saves");
assert(/matchPagePost\(/.test(src.slice(src.indexOf("export async function applyPublishFix"))), "a reset re-checks the page right before applying");
assert(!/scheduleId|publishedAt|scheduled_on:/.test(src.slice(src.indexOf("export type LinkItem"), src.indexOf("const STUCK"))), "no date-like keys in the proposal payload");
console.log("agent publish fix test passed");
// Manual-only posts are marked apart; the publishing window ends at 21:00.
{
  const b = read("server/agent/_agent-publish-brief.ts"), ui = read("src/marketing/agent/PublishBrief.tsx");
  assert(/mins <= 1260/.test(b) && /3م–9م/.test(b), "window is 9am-12pm and 3pm-9pm");
  assert(/const manual = /.test(b) && /manual,\s*timing/.test(b) && /!manual\) issues\.push\("النشر الآلي/.test(b), "manual posts are flagged and skip the auto-publish issue");
  assert(/ld-manual/.test(ui) && /نشر يدوي/.test(ui), "manual rows are styled and noted");
}
console.log("agent manual rows + window test passed");
// BulkPublish Compose has no TikTok Story: TikTok «ستوري» publishes as video / photo slideshow, so it is not manual-only any more.
{
  const w = read("shared/marketing-workflow.ts"), idx2 = read("server/marketing/index.ts"), bp = read("server/_marketing-bulkpublish.ts");
  const fn = w.slice(w.indexOf("export function workManualOnlyPublish"), w.indexOf("export function defaultWorkPublishTime"));
  assert(!/tiktok/.test(fn) && /google_my_business/.test(fn), "only Google video stays manual-only");
  assert(!/ستوري تيك توك غير مدعوم/.test(idx2), "TikTok story is no longer refused");
  assert(/case 'tiktok': return kind === 'video' \? 'video' : 'photo_slideshow'/.test(bp), "TikTok publishes by file kind");
  assert(!/tiktok/i.test(read("server/agent/_agent-publish-brief.ts").slice(read("server/agent/_agent-publish-brief.ts").indexOf("const manual ="), read("server/agent/_agent-publish-brief.ts").indexOf("const issues"))), "brief does not mark TikTok manual");
}
console.log("agent tiktok-not-manual test passed");
