/** Offline: a video larger than 100 MB is streamed to BulkPublish (known Content-Length, exact multipart bytes, never buffered). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const code = ts.transpileModule(fs.readFileSync(path.resolve('server/_marketing-bulkpublish.ts'), 'utf8'), { fileName: 'x.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
process.env.BULKPUBLISH_API_KEY = 'bp_test';

const SIZE = 150 * 1024 * 1024, CHUNK = 1024 * 1024;
const header = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
let uploaded = null, maxHeld = 0;
const realFetch = globalThis.fetch;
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
  if (u.endsWith('/api/media') && init.method === 'POST') {
    assert.equal(init.duplex, 'half');
    const len = Number(init.headers['Content-Length']);
    let total = 0; const reader = init.body.getReader();
    for (;;) { const p = await reader.read(); if (p.done) break; total += p.value.length; maxHeld = Math.max(maxHeld, p.value.length); }
    uploaded = { total, len, type: init.headers['Content-Type'] };
    return json({ file: { id: 4321 } });
  }
  if (u.endsWith('/api/channels')) return json({ channels: [{ id: 502, platform: 'linkedin', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } }] });
  if (u.endsWith('/api/posts') && init.method === 'POST') return json({ post: { id: 777, status: 'scheduled' } });
  throw new Error(`unexpected fetch ${u}`);
};

const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
const res = await m.scheduleBulkPublish({ platform: 'linkedin', date: day, time: '10:00', caption: 'اختبار', hashtags: '#MZJ', files: [{ fileUrl: 'https://storage.mzj.test/big.mp4', fileName: 'فيديو كبير.mp4', mimeType: 'video/mp4' }] });
assert.equal(res.postId, 777, 'post scheduled');
assert.deepEqual(res.mediaIds, [4321], 'media id returned');
assert.equal(uploaded.total, uploaded.len, 'declared Content-Length equals the bytes actually streamed');
assert.ok(uploaded.total > SIZE && uploaded.total < SIZE + 1024, 'body is the file plus a small multipart envelope');
assert.match(uploaded.type, /^multipart\/form-data; boundary=/);
assert.ok(maxHeld <= 2 * CHUNK, 'never more than a chunk at a time');
globalThis.fetch = realFetch;

const src = fs.readFileSync('server/_marketing-bulkpublish.ts', 'utf8');
assert.match(src, /MAX_STREAMED_VIDEO_BYTES = 512/, 'streamed video ceiling');
assert.match(src, /headerBytes > MAX_MEDIA_BYTES\) return streamVideo/, 'large videos stream instead of failing');
console.log('bulkpublish large video OK');
// Regression (2026-12-10): the envelope must be parseable by a real multipart parser. A `filename*=` parameter made BulkPublish reject it.
{
  const env = m.multipartVideoEnvelope('فيديو "كبير".mp4', 'video/mp4');
  const payload = new Uint8Array(5000).fill(7);
  const bytes = new Uint8Array(env.head.length + payload.length + env.tail.length);
  bytes.set(env.head); bytes.set(payload, env.head.length); bytes.set(env.tail, env.head.length + payload.length);
  const form = await new Response(bytes, { headers: { 'content-type': `multipart/form-data; boundary=${env.boundary}` } }).formData();
  const parsed = form.get('file');
  assert.equal(parsed.size, 5000, 'real multipart parser reads the streamed envelope');
  assert.ok(!/filename\*/.test(new TextDecoder().decode(env.head)), 'no RFC 5987 filename* parameter');
}
console.log('bulkpublish multipart envelope parses OK');

