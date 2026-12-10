/** Offline: a Snapchat image carousel publishes one Story per image (one minute apart, no caption), and every later step handles several posts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const code = ts.transpileModule(fs.readFileSync(path.resolve('server/_marketing-bulkpublish.ts'), 'utf8'), { fileName: 'x.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
process.env.BULKPUBLISH_API_KEY = 'bp_test';

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);
const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
let posts = [], mediaUploads = 0, failPostNumber = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://storage.mzj.test/')) return new Response(jpeg, { status: 200, headers: { 'content-length': String(jpeg.length), 'content-type': 'image/jpeg' } });
  if (u.endsWith('/api/media') && init.method === 'POST') return json({ file: { id: 9000 + ++mediaUploads } }, 201);
  if (u.endsWith('/api/channels')) return json({ channels: [{ id: 601, platform: 'snapchat', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } }] });
  if (u.endsWith('/api/posts') && init.method === 'POST') {
    const body = JSON.parse(init.body); posts.push(body);
    if (failPostNumber && posts.length === failPostNumber) return json({ error: 'rejected' }, 400);
    return json({ post: { id: 700 + posts.length, status: 'scheduled' } });
  }
  throw new Error(`unexpected fetch ${u}`);
};
const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
const files = n => Array.from({ length: n }, (_, i) => ({ fileUrl: `https://storage.mzj.test/${i}.jpg`, fileName: `صورة ${i + 1}.jpg`, mimeType: 'image/jpeg' }));
const run = n => m.scheduleBulkPublish({ platform: 'snapchat', date: day, time: '17:45', caption: 'كابشن', hashtags: '#MZJ', files: files(n), format: 'story', postTypeName: 'Story' });

// 1) three images -> three Story posts, one image each, one minute apart, in order, no caption.
let res = await run(3);
assert.equal(posts.length, 3);
posts.forEach((post, i) => {
  assert.equal(post.mediaFiles.length, 1, 'one image per Story');
  assert.deepEqual(post.postTypeOverrides, { snapchat: 'story' });
  assert.equal(post.content, undefined, 'Snapchat Story sends no caption');
  assert.equal(Date.parse(post.scheduledAt), Date.parse(posts[0].scheduledAt) + i * 60_000, 'one minute apart');
});
assert.deepEqual(res.postIds, [701, 702, 703]);
assert.equal(res.postId, 701, 'top-level postId stays the first post (old readers keep working)');
assert.equal(res.posts.length, 3); assert.equal(res.mediaIds.length, 3);
assert.equal(res.scheduledAt, posts[0].scheduledAt);

// 2) one image stays a single post; the shape is the same.
posts = []; res = await run(1);
assert.equal(posts.length, 1); assert.deepEqual(res.postIds, [701]); assert.equal(res.posts.length, 1);

// 3) a failure after some Stories were scheduled names them and keeps them on the error, so nobody republishes blindly.
posts = []; failPostNumber = 3;
await assert.rejects(() => run(4), error => {
  assert.equal(error.name, 'BulkPublishPartialError');
  assert.deepEqual(error.posts.map(post => post.postId), [701, 702]);
  assert.match(error.message, /701/); assert.match(error.message, /702/); assert.match(error.message, /2 من 4/);
  return true;
});
// a failure before anything was scheduled stays the plain error (nothing to protect).
posts = []; failPostNumber = 1;
await assert.rejects(() => run(2), error => error.name !== 'BulkPublishPartialError' && /BulkPublish رفض الطلب/.test(error.message));
failPostNumber = 0;

// 4) other platforms keep their limits: Google Business still takes one file, more than ten Snapchat images is refused.
assert.throws(() => m.bulkPublishMediaKind('google_my_business', files(2)), /ملفًا واحدًا/);
assert.throws(() => m.bulkPublishMediaKind('snapchat', files(11)), /حتى 10/);

// 5) helpers used by verify / reschedule.
assert.deepEqual(m.riyadhMinutesAfter('2026-12-10', '23:59', 2), { date: '2026-12-11', time: '00:01' });
assert.deepEqual(m.riyadhMinutesAfter('2026-12-10', '17:45', 0), { date: '2026-12-10', time: '17:45' });
assert.deepEqual(m.bulkPublishPostsOf({ postId: 5, mediaIds: [1], scheduledAt: 'x' }).map(p => p.postId), [5], 'old single-post result');
assert.deepEqual(m.bulkPublishPostsOf({ postId: 5, mediaId: 7 }).map(p => p.mediaIds), [[7]], 'oldest shape with mediaId only');
assert.deepEqual(m.bulkPublishPostsOf({ postId: 701, posts: [{ postId: 701, mediaIds: [1] }, { postId: 702, mediaIds: [2] }] }).map(p => p.postId), [701, 702]);
assert.deepEqual(m.bulkPublishPostsOf({}), []);

// 6) the workflow handles every post (static guards, since it needs a database).
const wf = fs.readFileSync(path.resolve('server/marketing/workflow.ts'), 'utf8');
assert.match(wf, /bulkPublishPostsOf\(target\.publish_result\)[\s\S]{0,400}for \(const post of posts\) statuses\.push\(await bulkPublishStatus/, 'verification reads every post');
assert.match(wf, /statuses\.every\(item => item\.status === 'published'\)/, 'published only when ALL posts are');
assert.match(wf, /for \(const \[index, post\] of posts\.entries\(\)\)[\s\S]{0,400}riyadhMinutesAfter/, 'reschedule moves every post with its offset');
assert.match(wf, /partialPosts/, 'partially scheduled posts are kept on the failed target');
console.log('snapchat story-per-image OK');
