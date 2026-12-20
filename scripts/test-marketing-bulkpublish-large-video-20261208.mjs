/** Offline: a video over 100 MB goes through BulkPublish's multipart upload (10 MB parts, ETags, complete) and never one oversized request. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const code = ts.transpileModule(fs.readFileSync(path.resolve('server/_marketing-bulkpublish.ts'), 'utf8'), { fileName: 'x.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
process.env.BULKPUBLISH_API_KEY = 'bp_test';

const SIZE = 150 * 1024 * 1024, CHUNK = 1024 * 1024, PART = 10 * 1024 * 1024;
const header = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
const parts = Math.ceil(SIZE / PART);
let createBody = null, completeBodies = [], putSizes = [], maxPutsInFlight = 0, inFlight = 0, singleMediaPost = false, aborted = false;
const realFetch = globalThis.fetch;
function install({ rejectFirstShape = false } = {}) {
  createBody = null; completeBodies = []; putSizes = []; singleMediaPost = false; aborted = false;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://storage.mzj.test/')) {
      let sent = 0;
      const body = new ReadableStream({ pull(c) {
        if (sent >= SIZE) return c.close();
        const n = Math.min(CHUNK, SIZE - sent); const buf = Buffer.alloc(n, 7); if (sent === 0) header.copy(buf); sent += n; c.enqueue(new Uint8Array(buf));
      } });
      return new Response(body, { status: 200, headers: { 'content-length': String(SIZE), 'content-type': 'video/mp4' } });
    }
    if (u.endsWith('/api/media') && init.method === 'POST') { singleMediaPost = true; return json({ error: 'File too large (max 100MB)' }, 400); }
    if (u.endsWith('/api/media/multipart/create')) {
      createBody = JSON.parse(init.body);
      return json({ uploadId: 'up1', r2Key: 'media/big.mp4', partSize: PART, parts: Array.from({ length: parts }, (_, i) => ({ partNumber: i + 1, url: `https://r2.mzj.test/part/${i + 1}` })) });
    }
    if (u.startsWith('https://r2.mzj.test/part/') && init.method === 'PUT') {
      inFlight++; maxPutsInFlight = Math.max(maxPutsInFlight, inFlight);
      await new Promise(r => setTimeout(r, 2));
      putSizes[Number(u.split('/').pop()) - 1] = init.body.byteLength; inFlight--;
      return new Response('', { status: 200, headers: { etag: `"etag${u.split('/').pop()}"` } });
    }
    if (u.endsWith('/api/media/multipart/complete')) {
      const body = JSON.parse(init.body); completeBodies.push(body);
      if (rejectFirstShape && completeBodies.length === 1) return json({ error: 'invalid parts' }, 400);
      return json({ file: { id: 4321 } }, 201);
    }
    if (u.endsWith('/api/media/multipart/abort')) { aborted = true; return json({ ok: true }); }
    if (u.endsWith('/api/channels')) return json({ channels: [{ id: 502, platform: 'linkedin', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } }] });
    if (u.endsWith('/api/posts') && init.method === 'POST') return json({ post: { id: 777, status: 'scheduled' } });
    throw new Error(`unexpected fetch ${u}`);
  };
}
const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
const run = () => m.scheduleBulkPublish({ platform: 'linkedin', date: day, time: '10:00', caption: 'اختبار', hashtags: '#MZJ', files: [{ fileUrl: 'https://storage.mzj.test/big.mp4', fileName: 'فيديو كبير.mp4', mimeType: 'video/mp4' }] });

install();
let res = await run();
assert.equal(res.postId, 777); assert.deepEqual(res.mediaIds, [4321]);
assert.equal(singleMediaPost, false, 'never a single oversized /api/media request');
assert.deepEqual(createBody, { contentType: 'video/mp4', sizeBytes: SIZE });
assert.equal(putSizes.length, parts); assert.equal(putSizes.reduce((a, b) => a + b, 0), SIZE, 'every byte uploaded exactly once');
assert.ok(putSizes.slice(0, -1).every(n => n === PART), 'full 10 MB parts');
assert.ok(maxPutsInFlight <= 3, 'bounded parallelism (memory)');
assert.equal(completeBodies.length, 1);
assert.equal(completeBodies[0].parts.length, parts); assert.deepEqual(completeBodies[0].parts[0], { partNumber: 1, etag: '"etag1"' });
assert.equal(completeBodies[0].r2Key, 'media/big.mp4'); assert.equal(completeBodies[0].sizeBytes, SIZE);

// A rejected `parts` spelling is retried once with the S3 spelling.
install({ rejectFirstShape: true });
res = await run();
assert.equal(completeBodies.length, 2); assert.deepEqual(completeBodies[1].parts[0], { PartNumber: 1, ETag: '"etag1"' });

// An unreadable create reply explains itself instead of guessing.
assert.throws(() => m.parseMultipartStart({ ok: true, something: 1 }, SIZE), /الحقول: ok, something/);
// Plain-string part URLs are accepted too.
assert.deepEqual(m.parseMultipartStart({ uploadId: 'u', key: 'k', partUrls: ['a', 'b'] }, PART + 1).urls, ['a', 'b']);
globalThis.fetch = realFetch;

const src = fs.readFileSync('server/_marketing-bulkpublish.ts', 'utf8');
assert.match(src, /MAX_STREAMED_VIDEO_BYTES = 512/);
assert.match(src, /headerBytes > MAX_MEDIA_BYTES && !convertSpotlight\) return multipartVideo/, 'large videos use the multipart upload');
assert.ok(!/filename\*/.test(src), 'no RFC 5987 filename*');
console.log('bulkpublish large video (multipart) OK');
