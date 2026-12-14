import fs from "node:fs";
import assert from "node:assert/strict";
const read = (f) => fs.readFileSync(f, "utf8");

const direct = read("server/_direct-youtube.ts");
assert.match(direct, /export async function getDirectYouTubeAccess\(sql: Sql\)/);
assert.match(direct, /youtubeAccess\(sql\)/);

const publisher = read("server/_youtube-publisher.ts");
assert.match(publisher, /getDirectYouTubeAccess/);
assert.doesNotMatch(publisher, /_platform-connections|getYouTubeAccessToken/, "agenda publishing never reads the settings-page token");
assert.match(publisher, /canInsertPlaylistItem\(connection\)/, "playlist scope is still checked before upload");

const engagement = read("server/_marketing-engagement.ts");
assert.match(engagement, /getDirectYouTubeAccess\(sql\)/);
assert.doesNotMatch(engagement, /getYouTubeAccessToken/);

const legacy = read("server/_platform-connections.ts");
assert.match(legacy, /loadYouTubePublishOptions\(sql: Sql, directAccess:/);
assert.match(legacy, /غير مربوطة/);
for (const f of ["server/marketing/index.ts", "server/marketing/platform-connections.ts"]) {
  assert.match(read(f), /loadYouTubePublishOptions\(sql, ?getDirectYouTubeAccess\)/, f);
}
// Nothing outside the legacy settings module may call the old YouTube token reader.
for (const f of fs.readdirSync("server", { recursive: true }).filter((n) => String(n).endsWith(".ts"))) {
  if (String(f).endsWith("_platform-connections.ts")) continue;
  assert.doesNotMatch(read(`server/${f}`), /getYouTubeAccessToken/, f);
}
console.log("youtube direct source test passed");
