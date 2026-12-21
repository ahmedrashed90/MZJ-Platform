/** BulkPublish adapter for approved organic content on TikTok, LinkedIn, Snapchat, Google Business and X.
 * Facebook, Instagram and YouTube never use this adapter (they publish directly); Ads and CRM never call it.
 * Mutations are not automatically retried: an ambiguous response must be verified by a person.
 * A successful call means SCHEDULED at BulkPublish, not posted.
 */
const ORIGIN = 'https://app.bulkpublish.com';
const clean = (value: unknown) => String(value ?? '').trim();
const item = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
/** Images and videos of unknown size are buffered in memory, so they keep the small ceiling. */
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
/** A video whose size the storage reports goes through BulkPublish's multipart upload (documented ceiling 1 GB; we stop at 512 MB so download + upload fit one 120 s function). */
const MAX_STREAMED_VIDEO_BYTES = 512 * 1024 * 1024;
/** Download and upload run at the same time inside one 120 s function, so both share one window. */
const STREAM_WINDOW_MS = 110_000;

export type BulkPublishPlatform = 'tiktok' | 'linkedin' | 'snapchat' | 'google_my_business' | 'x';
/** Must stay identical to WORK_BULKPUBLISH_PLATFORM_ALIASES in shared/marketing-workflow.ts (a test enforces it). */
const CODE_ALIASES: Record<BulkPublishPlatform, string[]> = { tiktok: ['tiktok'], linkedin: ['linkedin'], snapchat: ['snapchat', 'snap'], google_my_business: ['google', 'google-ads', 'google_business', 'google_my_business', 'gmb', 'googlebusiness'], x: ['x', 'twitter'] };
type FinalMedia = { fileName: string; mimeType: string; fileUrl: string };
type Kind = 'video' | 'images';

type PlatformSpec = {
  label: string;
  /** Possible `platform` values BulkPublish returns for a channel of this platform. */
  channelNames: string[];
  charLimit: number;
  maxImages: number;
  allowsVideo: boolean;
  allowsImages: boolean;
  envChannel: string;
};

const SPECS: Record<BulkPublishPlatform, PlatformSpec> = {
  tiktok: { label: 'TikTok', channelNames: ['tiktok'], charLimit: 2200, maxImages: 35, allowsVideo: true, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_TIKTOK_CHANNEL_ID' },
  linkedin: { label: 'LinkedIn', channelNames: ['linkedin'], charLimit: 3000, maxImages: 20, allowsVideo: true, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_LINKEDIN_CHANNEL_ID' },
  snapchat: { label: 'Snapchat', channelNames: ['snapchat'], charLimit: 160, maxImages: 10, allowsVideo: true, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_SNAPCHAT_CHANNEL_ID' },
  google_my_business: { label: 'Google Business', channelNames: ['google_my_business', 'googlemybusiness', 'google_business', 'gmb', 'google'], charLimit: 1500, maxImages: 1, allowsVideo: false, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_GOOGLE_CHANNEL_ID' },
  x: { label: 'X', channelNames: ['x', 'twitter'], charLimit: 280, maxImages: 4, allowsVideo: true, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_X_CHANNEL_ID' },
};

export function bulkPublishPlatform(code: unknown): BulkPublishPlatform {
  const text = typeof code === 'string' ? code : '';
  const key = (Object.keys(CODE_ALIASES) as BulkPublishPlatform[]).find(name => name === text || CODE_ALIASES[name].includes(text));
  if (!key) throw new Error('هذه المنصة لا تُنشر عبر BulkPublish');
  return key;
}
export function bulkPublishLabel(code: unknown): string { return SPECS[bulkPublishPlatform(code)].label; }

function apiKey() {
  const key = clean(process.env.BULKPUBLISH_API_KEY);
  if (!key) throw new Error('للنشر عبر BulkPublish أضف BULKPUBLISH_API_KEY إلى متغيرات Vercel فقط');
  return key;
}
export function bulkPublishConfigured() { return Boolean(clean(process.env.BULKPUBLISH_API_KEY)); }

async function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, key: string, body?: BodyInit, json = false, timeout = 40_000): Promise<Record<string, any>> {
  const response = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {})},
    ...(body ? { body } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  });
  const payload = item(await response.json().catch(() => ({})));
  if (!response.ok || payload.error || payload.success === false) {
    const error = item(payload.error);
    const explanation = clean(payload.message || error.message || payload.error).slice(0, 240);
    if (response.status === 403 && /storage|quota/i.test(explanation)) {
      throw new Error(`مساحة ملفات BulkPublish ممتلئة (${explanation}). احذف الملفات القديمة من Media في BulkPublish أو رقّ الخطة، ثم أعد المحاولة`);
    }
    throw new Error(`BulkPublish رفض الطلب (${response.status})${explanation ? `: ${explanation}` : ''}`);
  }
  return payload;
}

/** Saudi wall-clock date/time mapped to a single UTC instant. Saudi Arabia has no DST. */
export function riyadhPublishIso(date: string, time: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('حدد تاريخ ووقت نشر صحيحين بتوقيت السعودية');
  }
  const target = new Date(`${date}T${time}:00+03:00`);
  if (!Number.isFinite(target.getTime())) throw new Error('تاريخ النشر غير صالح');
  const observed = new Date(target.getTime() + 3 * 3600_000).toISOString().slice(0, 16);
  if (observed !== `${date}T${time}`) throw new Error('تاريخ النشر غير صالح');
  if (target.getTime() <= Date.now() + 120_000) throw new Error('اختر موعد النشر بعد أكثر من دقيقتين من الوقت الحالي');
  return target.toISOString();
}

const isVideo = (file: FinalMedia) => /\.(mp4|mov)$/i.test(file.fileName) || /^video\/(mp4|quicktime)$/i.test(file.mimeType);
const isPhoto = (file: FinalMedia) => /\.(jpe?g|png|webp)$/i.test(file.fileName) || /^image\/(jpeg|png|webp)$/i.test(file.mimeType);

/** Validates the media set for a platform and returns the kind of post it makes. */
export function bulkPublishMediaKind(platform: BulkPublishPlatform, files: FinalMedia[]): Kind {
  const spec = SPECS[platform];
  if (!files.length) throw new Error(`${spec.label} يحتاج ملفًا معتمدًا واحدًا على الأقل`);
  if (files.length === 1 && isVideo(files[0])) {
    if (!spec.allowsVideo) throw new Error(`${spec.label} لا يدعم الفيديو في هذا الربط؛ اختر صورة`);
    return 'video';
  }
  if (files.every(isPhoto)) {
    if (!spec.allowsImages) throw new Error(`${spec.label} لا يدعم الصور في هذا الربط`);
    if (files.length > spec.maxImages) throw new Error(spec.maxImages === 1 ? `${spec.label} يقبل ملفًا واحدًا فقط (صورة أو فيديو) في كل منشور` : `${spec.label} يقبل حتى ${spec.maxImages} صورة في المنشور`);
    if (platform === 'linkedin' && files.length === 1) return 'images';
    return 'images';
  }
  throw new Error(`${spec.label} يحتاج فيديو MP4/MOV واحدًا أو صور JPG/PNG/WebP فقط، دون خلط الصور والفيديو`);
}

/** BulkPublish postTypeOverride value for the platform. `format` is the normalized marketing format. */
export function bulkPublishPostType(platform: BulkPublishPlatform, kind: Kind, imageCount: number, format: string, postTypeName = ''): string | null {
  switch (platform) {
    case 'tiktok': return kind === 'video' ? 'video' : 'photo_slideshow';
    case 'linkedin': return kind === 'images' && imageCount > 1 ? 'multi_image' : 'post';
    case 'snapchat': {
      if (kind !== 'video') return 'story'; // Spotlight accepts video only.
      const name = `${format} ${postTypeName}`.toLowerCase();
      return /spotlight|سبوت/.test(name) || format === 'reel' || format === 'video' ? 'spotlight' : 'story';
    }
    case 'google_my_business': return 'standard';
    case 'x': return null;
  }
}

/** Builds the post text and enforces per-platform limits. Snapchat Spotlight captions are cut to 160 characters. */
export function bulkPublishContent(platform: BulkPublishPlatform, caption: string, hashtags: string, postType: string | null) {
  const spec = SPECS[platform];
  const full = [clean(caption), clean(hashtags)].filter(Boolean).join('\n\n');
  if (platform === 'snapchat') {
    if (postType === 'story') return { content: '', truncated: false }; // Snapchat Story does not send a caption.
    const chars = Array.from(full);
    if (!chars.length) return { content: '', truncated: false }; // Spotlight is published without a caption or hashtags.
    if (chars.length <= spec.charLimit) return { content: full, truncated: false };
    const cut = chars.slice(0, spec.charLimit).join('');
    const lastSpace = cut.lastIndexOf(' ');
    return { content: (lastSpace > 100 ? cut.slice(0, lastSpace) : cut).trim(), truncated: true };
  }
  if (!full) throw new Error(`الكابشن مطلوب للنشر على ${spec.label}`);
  if (Array.from(full).length > spec.charLimit) throw new Error(`الكابشن والهاشتاج على ${spec.label} لا يمكن أن يتجاوزا ${spec.charLimit} حرفًا`);
  return { content: full, truncated: false };
}

function platformSpecific(platform: BulkPublishPlatform) {
  if (platform === 'tiktok') return { tiktok: { privacyLevel: 'PUBLIC_TO_EVERYONE', brandOrganicToggle: true } };
  return undefined;
}

function mediaMime(bytes: Uint8Array, kind: Kind): string {
  if (kind === 'video') {
    if (new TextDecoder().decode(bytes.subarray(4, 8)) !== 'ftyp') throw new Error('رابط الملف لم يرجع فيديو MP4/MOV صالحًا');
    return 'video/mp4';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((n, i) => bytes[i] === n)) return 'image/png';
  if (new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  throw new Error('رابط الصورة لم يرجع ملف JPG/PNG/WebP صالحًا');
}

/** BulkPublish returns the new media item under `file` (same shape as PATCH /api/media/{id}); older shapes are kept for safety. */
export function uploadedMediaId(upload: Record<string, any>): number {
  const files = Array.isArray(upload.files) ? upload.files : [];
  const candidates = [upload.id, upload.mediaId, item(upload.file).id, item(upload.media).id, item(upload.mediaFile).id, item(upload.data).id, item(item(upload.data).file).id, item(files[0]).id];
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  return 0;
}

/** Best-effort removal of media we uploaded for a post that was never created, so failed attempts never fill the plan's storage. */
async function discardMedia(key: string, mediaIds: number[]) {
  for (const id of mediaIds) {
    try { await request('DELETE', `/api/media/${id}`, key, undefined, false, 15_000); } catch { /* storage cleanup must never hide the real error */ }
  }
}

const MULTIPART_PART_BYTES = 10 * 1024 * 1024;
const MULTIPART_PARALLEL = 3;

/** Reads the fields BulkPublish returns when a multipart upload starts. Its docs do not name them, so every plausible
 * spelling is accepted; if none matches, the error lists what came back so the next fix needs no guessing. */
export function parseMultipartStart(reply: Record<string, any>, size: number): { uploadId: string; r2Key: string; partBytes: number; urls: string[] } {
  const root = { ...item(reply.data), ...reply };
  const pick = (...names: string[]) => { for (const name of names) { const value = root[name]; if (typeof value === 'string' && value) return value; } return ''; };
  const uploadId = pick('uploadId', 'upload_id', 'UploadId');
  const r2Key = pick('r2Key', 'key', 'objectKey', 'Key', 'r2_key');
  const partBytes = Number(root.partSize ?? root.partSizeBytes ?? root.chunkSize ?? root.part_size ?? MULTIPART_PART_BYTES) || MULTIPART_PART_BYTES;
  const list = [root.parts, root.partUrls, root.urls, root.presignedUrls, root.uploadUrls, root.part_urls].find(value => Array.isArray(value)) as any[] | undefined;
  const urls = (list || []).map((entry: any) => typeof entry === 'string' ? entry : clean(item(entry).url || item(entry).uploadUrl || item(entry).presignedUrl || item(entry).signedUrl)).filter(Boolean);
  const expected = Math.ceil(size / partBytes);
  if (!uploadId || !r2Key || urls.length < expected) {
    throw new Error(`BulkPublish بدأ الرفع المجزأ لكن رده غير مفهوم (الحقول: ${Object.keys(root).slice(0, 10).join(', ') || 'لا شيء'}؛ ${urls.length} رابط من ${expected})`);
  }
  return { uploadId, r2Key, partBytes, urls };
}

/** Large video (over 100 MB): BulkPublish refuses a single-request upload, so the file is pushed through its multipart upload
 * (10 MB parts, a few at a time, never more than ~30 MB in memory) straight from the storage download. Validates the MP4/MOV header first. */
async function multipartVideo(key: string, file: FinalMedia, response: Response, size: number): Promise<number> {
  if (size > MAX_STREAMED_VIDEO_BYTES) { await response.body?.cancel(); throw new Error(`حجم الفيديو أكبر من ${MAX_STREAMED_VIDEO_BYTES / 1024 / 1024} ميجابايت`); }
  if (!response.body) throw new Error('تعذر تنزيل الملف النهائي المعتمد من المخزن');
  const mime = /quicktime/i.test(file.mimeType) ? 'video/quicktime' : 'video/mp4';
  const reader = response.body.getReader();
  const deadline = Date.now() + STREAM_WINDOW_MS;
  const start = parseMultipartStart(await request('POST', '/api/media/multipart/create', key, JSON.stringify({ contentType: mime, sizeBytes: size }), true, 20_000), size);
  const abort = () => request('POST', '/api/media/multipart/abort', key, JSON.stringify({ r2Key: start.r2Key, uploadId: start.uploadId }), true, 15_000).catch(() => undefined);
  try {
    const etags: string[] = [];
    let pending: Promise<void>[] = [];
    let queue: Uint8Array[] = [], queued = 0, index = 0, received = 0, checked = false;
    const take = (bytes: number) => { // exactly `bytes` from the queue, copying each incoming chunk once
      const out = new Uint8Array(bytes); let filled = 0;
      while (filled < bytes) {
        const head = queue[0], need = bytes - filled;
        if (head.length <= need) { out.set(head, filled); filled += head.length; queue.shift(); }
        else { out.set(head.subarray(0, need), filled); queue[0] = head.subarray(need); filled += need; }
      }
      queued -= bytes; return out;
    };
    const sendPart = async (bytes: Uint8Array, number: number) => {
      const put = await fetch(start.urls[number - 1], { method: 'PUT', headers: { 'Content-Type': mime }, body: bytes as unknown as BodyInit, signal: AbortSignal.timeout(Math.max(10_000, deadline - Date.now())) });
      if (!put.ok) throw new Error(`فشل رفع جزء الفيديو رقم ${number} إلى BulkPublish (${put.status})`);
      const etag = put.headers.get('etag');
      if (!etag) throw new Error(`لم يرجع BulkPublish ETag للجزء ${number}`);
      etags[number - 1] = etag;
    };
    const flush = async (bytes: Uint8Array) => {
      index += 1;
      pending.push(sendPart(bytes, index));
      if (pending.length >= MULTIPART_PARALLEL) { await Promise.all(pending); pending = []; }
    };
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.length;
      if (received > size) throw new Error('حجم الفيديو أكبر مما أعلنه المخزن');
      if (!checked) { mediaMime(part.value.length >= 12 ? part.value : new Uint8Array(12), 'video'); checked = true; }
      queue.push(part.value); queued += part.value.length;
      while (queued >= start.partBytes) await flush(take(start.partBytes));
    }
    if (received !== size) throw new Error('انقطع تنزيل الفيديو قبل اكتماله');
    if (queued) await flush(take(queued));
    await Promise.all(pending);
    const shapes = [
      etags.map((etag, i) => ({ partNumber: i + 1, etag })),
      etags.map((etag, i) => ({ PartNumber: i + 1, ETag: etag })),
    ];
    let upload: Record<string, any> | null = null, failure: unknown = null;
    for (const parts of shapes) {
      try {
        upload = await request('POST', '/api/media/multipart/complete', key, JSON.stringify({ r2Key: start.r2Key, uploadId: start.uploadId, parts, fileName: file.fileName, mimeType: mime, sizeBytes: size }), true, 40_000);
        break;
      } catch (error) {
        failure = error;
        if (!/\(400\)/.test(error instanceof Error ? error.message : '')) break; // only a rejected shape is retried with the next spelling
      }
    }
    if (!upload) throw failure instanceof Error ? failure : new Error('تعذر إتمام رفع الفيديو في BulkPublish');
    const mediaId = uploadedMediaId(upload);
    if (!Number.isSafeInteger(mediaId) || mediaId < 1) throw new Error(`BulkPublish أتم الرفع لكنه لم يرجع Media ID (الحقول المرجعة: ${Object.keys(upload).slice(0, 8).join(', ') || 'لا شيء'})`);
    return mediaId;
  } catch (error) {
    await abort();
    throw error;
  }
}

async function uploadFinalMedia(key: string, file: FinalMedia, kind: Kind, spotlight = false): Promise<number> {
  let url: URL;
  try { url = new URL(file.fileUrl); }
  catch { throw new Error('رابط الملف المعتمد غير صالح'); }
  if (url.protocol !== 'https:') throw new Error('يجب جلب ملفات النشر من رابط HTTPS آمن');
  const response = await fetch(url, { signal: AbortSignal.timeout(kind === 'video' ? STREAM_WINDOW_MS : 90_000) });
  if (!response.ok) throw new Error('تعذر تنزيل الملف النهائي المعتمد من المخزن');
  const headerBytes = Number(response.headers.get('content-length')) || 0;
  // Snapchat Spotlight: the copy sent to BulkPublish is converted to 720×1280 / 30 fps (the stored file is never changed).
  // A file that cannot be converted in time is published as it is.
  const convertSpotlight = spotlight && kind === 'video' && headerBytes > 0 && headerBytes <= MAX_STREAMED_VIDEO_BYTES;
  if (kind === 'video' && headerBytes > MAX_MEDIA_BYTES && !convertSpotlight) return multipartVideo(key, file, response, headerBytes);
  if (headerBytes > MAX_MEDIA_BYTES && !convertSpotlight) { await response.body?.cancel(); throw new Error('حجم الملف أكبر من حد الرفع المباشر (100 ميجابايت)'); }
  let bytes: Uint8Array = new Uint8Array(await response.arrayBuffer());
  if (convertSpotlight && bytes.byteLength) {
    const converted = await (await import('./_spotlight-transcode.js')).transcodeSpotlightVideo(bytes);
    if ('bytes' in converted) bytes = converted.bytes;
    else if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error(`تعذر تحويل فيديو Spotlight إلى 720p و30 فريم (${converted.reason})، والملف الأصلي أكبر من حد الرفع المباشر (100 ميجابايت)`);
  }
  if (!bytes.byteLength || bytes.byteLength > MAX_MEDIA_BYTES) throw new Error('الملف فارغ أو حجمه أكبر من 100 ميجابايت');
  const detectedType = mediaMime(bytes, kind);
  // Node's Blob constructor owns its bytes. Do not retain media buffers across uploads.
  const owned = new Uint8Array(bytes.length);
  owned.set(bytes);
  const form = new FormData();
  form.append('file', new Blob([owned], { type: detectedType === 'video/mp4' && /quicktime/i.test(file.mimeType) ? 'video/quicktime' : detectedType }), file.fileName);
  const upload = await request('POST', '/api/media', key, form, false, 90_000);
  const mediaId = uploadedMediaId(upload);
  if (!Number.isSafeInteger(mediaId) || mediaId < 1) throw new Error(`BulkPublish استقبل الملف لكنه لم يرجع Media ID (الحقول المرجعة: ${Object.keys(upload).slice(0, 8).join(', ') || 'لا شيء'})؛ راجعه قبل إعادة المحاولة`);
  return mediaId;
}

function postData(result: Record<string, any>): Record<string, any> { return item(result.post || result.data || result); }

function channelList(reply: Record<string, any>): any[] {
  return Array.isArray(reply.channels) ? reply.channels : Array.isArray(reply.data) ? reply.data : [];
}

/** Finds the connected BulkPublish channel for a platform.
 * Channel IDs are never hard-coded: they are discovered from /api/channels for the key's own workspace.
 * An optional env override (BULKPUBLISH_<PLATFORM>_CHANNEL_ID) pins one channel when several are connected. */
export async function resolveBulkPublishChannel(platform: BulkPublishPlatform, key = apiKey()): Promise<{ channelId: number; platform: string }> {
  const spec = SPECS[platform];
  const channels = channelList(await request('GET', '/api/channels', key, undefined, false, 12_000));
  const mine = channels.filter((channel: any) => spec.channelNames.includes(clean(channel.platform).toLowerCase()));
  if (!mine.length) throw new Error(`لا توجد قناة ${spec.label} مربوطة في BulkPublish؛ اربط الحساب هناك أولًا`);
  const usable = mine.filter((channel: any) => channel.isActive !== false && channel.needsReconnect !== true && item(channel.capabilities).canPublishPosts !== false);
  const pinned = Number(process.env[spec.envChannel] || 0);
  if (pinned) {
    const match = usable.find((channel: any) => Number(channel.id) === pinned);
    if (!match) throw new Error(`قناة ${spec.label} المحددة في ${spec.envChannel} غير موجودة أو تحتاج إعادة ربط في BulkPublish`);
    return { channelId: pinned, platform: clean(match.platform).toLowerCase() };
  }
  if (!usable.length) throw new Error(`قناة ${spec.label} في BulkPublish تحتاج إعادة ربط أو لا تدعم النشر`);
  if (usable.length > 1) throw new Error(`يوجد أكثر من قناة ${spec.label} في BulkPublish؛ حدد القناة بالمتغير ${spec.envChannel}`);
  return { channelId: Number(usable[0].id), platform: clean(usable[0].platform).toLowerCase() };
}

/** One BulkPublish post that was scheduled: the unit every later step (verify, reschedule, link) works on. */
export type ScheduledBulkPost = { postId: number; mediaIds: number[]; scheduledAt: string };

/** Raised when some posts of a multi-post publication were already scheduled and a later one failed.
 *  The scheduled posts are named in the message so nobody republishes (and duplicates) them blindly. */
export class BulkPublishPartialError extends Error {
  readonly posts: ScheduledBulkPost[];
  constructor(message: string, posts: ScheduledBulkPost[]) { super(message); this.name = 'BulkPublishPartialError'; this.posts = posts; }
}

/** A Snapchat image carousel has no carousel format: every image is its own Story, all scheduled at the same time (no spacing). */
export const SNAPCHAT_STORY_SPACING_MS = 0;

/** Wall-clock Saudi date/time `index` minutes after the given one (Saudi Arabia has no DST, so plain UTC+3 arithmetic is exact). */
export function riyadhMinutesAfter(date: string, time: string, minutes: number): { date: string; time: string } {
  const shifted = new Date(new Date(`${date}T${time}:00+03:00`).getTime() + minutes * 60_000 + 3 * 3600_000).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}

/** Uploads `files` and creates ONE scheduled BulkPublish post. A success means scheduled, NOT posted. */
async function createScheduledPost(key: string, channel: { channelId: number; platform: string }, platform: BulkPublishPlatform, kind: Kind,
  postType: string | null, content: string, files: FinalMedia[], scheduledAt: string): Promise<ScheduledBulkPost> {
  const mediaIds: number[] = [];
  let result: Record<string, any>;
  try {
    for (const file of files) mediaIds.push(await uploadFinalMedia(key, file, kind, platform === 'snapchat' && postType === 'spotlight'));
    const specific = platformSpecific(platform);
    result = await request('POST', '/api/posts', key, JSON.stringify({
      ...(content ? { content } : {}),
      channels: [{ channelId: channel.channelId, platform: channel.platform }],
      mediaFiles: mediaIds,
      ...(postType ? { postTypeOverrides: { [channel.platform]: postType } } : {}),
      status: 'scheduled', scheduledAt, timezone: 'Asia/Riyadh',
      ...(specific ? { platformSpecific: specific } : {}),
      deleteMediaAfterPublish: true,
    }), true, 35_000);
  } catch (error) {
    // Only a definite rejection frees the media. A timeout may still have created the post, so its files must stay.
    if (error instanceof Error && /^BulkPublish رفض الطلب|^مساحة ملفات BulkPublish|Media ID/.test(error.message)) await discardMedia(key, mediaIds);
    throw error;
  }
  const post = postData(result);
  const postId = Number(post.id);
  if (!Number.isSafeInteger(postId) || postId < 1) throw new Error('BulkPublish ربما استقبل المنشور لكنه لم يرجع Post ID؛ تحقق قبل إعادة الإرسال');
  if (clean(post.status) !== 'scheduled') throw new Error(`BulkPublish استقبل المنشور ${postId} لكنه لم يؤكد الجدولة؛ تحقق منه قبل إعادة الإرسال`);
  return { postId, mediaIds, scheduledAt };
}

/** Scheduled post(s), never an immediate publish. One post per media set, except a Snapchat image carousel: one Story per image. */
export async function scheduleBulkPublish(input: {
  platform: unknown; date: string; time: string; caption: string; hashtags: string; files: FinalMedia[];
  format?: string; postTypeName?: string;
}) {
  const platform = bulkPublishPlatform(input.platform);
  const key = apiKey();
  const scheduledAt = riyadhPublishIso(input.date, input.time);
  const kind = bulkPublishMediaKind(platform, input.files);
  const postType = bulkPublishPostType(platform, kind, input.files.length, clean(input.format), clean(input.postTypeName));
  const { content, truncated } = bulkPublishContent(platform, input.caption, input.hashtags, postType);
  const channel = await resolveBulkPublishChannel(platform, key);
  const storyPerImage = platform === 'snapchat' && kind === 'images' && input.files.length > 1;
  const groups = storyPerImage ? input.files.map(file => [file]) : [input.files];
  const posts: ScheduledBulkPost[] = [];
  for (const [index, files] of groups.entries()) {
    try {
      posts.push(await createScheduledPost(key, channel, platform, kind, postType, content, files, new Date(Date.parse(scheduledAt) + index * SNAPCHAT_STORY_SPACING_MS).toISOString()));
    } catch (error) {
      if (!posts.length) throw error;
      const reason = error instanceof Error ? error.message : 'تعذر إكمال الجدولة';
      throw new BulkPublishPartialError(`تمت جدولة ${posts.length} من ${groups.length} Story على ${SPECS[platform].label} (المنشورات ${posts.map(post => post.postId).join('، ')} في BulkPublish) ثم توقف الباقي: ${reason}. راجع هذه المنشورات في BulkPublish قبل إعادة المحاولة حتى لا تتكرر`, posts);
    }
  }
  const [first] = posts;
  return { provider: 'bulkpublish', bulkPlatform: platform, postId: first.postId, postIds: posts.map(post => post.postId), posts,
    mediaIds: posts.flatMap(post => post.mediaIds), mediaId: first.mediaIds[0], channelId: channel.channelId, channelPlatform: channel.platform,
    status: 'scheduled' as const, scheduledAt, timezone: 'Asia/Riyadh', caption: content, kind: postType || kind, postType, captionTruncated: truncated };
}

/** The BulkPublish posts behind a stored publish result. Results saved before multi-post support hold a single `postId`. */
export function bulkPublishPostsOf(result: unknown): ScheduledBulkPost[] {
  const stored = item(result);
  const posts = (Array.isArray(stored.posts) ? stored.posts : [])
    .map((post: any) => ({ postId: Number(post?.postId), mediaIds: (Array.isArray(post?.mediaIds) ? post.mediaIds : []).map(Number), scheduledAt: clean(post?.scheduledAt) }))
    .filter((post: ScheduledBulkPost) => Number.isSafeInteger(post.postId) && post.postId > 0);
  if (posts.length) return posts;
  const postId = Number(stored.postId);
  if (!Number.isSafeInteger(postId) || postId < 1) return [];
  const mediaIds = (Array.isArray(stored.mediaIds) ? stored.mediaIds : [stored.mediaId]).map(Number);
  return [{ postId, mediaIds, scheduledAt: clean(stored.scheduledAt) }];
}

/** Read-only on demand; never call publish-immediately here. */
export async function bulkPublishStatus(platformCode: unknown, postId: number) {
  const platform = bulkPublishPlatform(platformCode);
  const key = apiKey();
  if (!Number.isSafeInteger(postId) || postId < 1) throw new Error('رقم المنشور في BulkPublish غير صالح');
  const post = postData(await request('GET', `/api/posts/${postId}`, key));
  const names = SPECS[platform].channelNames;
  const entry = Array.isArray(post.postPlatforms) ? post.postPlatforms.find((candidate: any) => names.includes(clean(candidate.platform).toLowerCase())) : undefined;
  const detail = item(entry);
  const status = clean(post.status).toLowerCase();
  const providerStatus = clean(detail.status).toLowerCase();
  return {
    status: status === 'published' || providerStatus === 'published' ? 'published' : status,
    providerStatus, publishedAt: clean(post.publishedAt),
    url: clean(detail.platformUrl || post.platformUrl || post.url), postId,
  };
}

/** Safe rescheduling: reuses the SAME provider Post and already uploaded media. */
export async function rescheduleBulkPublish(input: {
  platform: unknown; postId: number; channelId: number; channelPlatform?: string; mediaIds: number[]; date: string; time: string; caption: string;
}) {
  const platform = bulkPublishPlatform(input.platform);
  const key = apiKey();
  const channel = await resolveBulkPublishChannel(platform, key);
  if (input.channelId !== channel.channelId) throw new Error(`قناة ${SPECS[platform].label} المجدولة لا تطابق القناة الحالية؛ تحقق من الربط أولًا`);
  if (!Number.isSafeInteger(input.postId) || input.postId < 1 || !input.mediaIds.length || input.mediaIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('بيانات المنشور المجدول غير مكتملة؛ لا يمكن إعادة الجدولة بشكل آمن');
  }
  const scheduledAt = riyadhPublishIso(input.date, input.time);
  const current = postData(await request('GET', `/api/posts/${input.postId}`, key, undefined, false, 12_000));
  if (clean(current.status) !== 'scheduled') throw new Error('لم يعد المنشور مجدولًا لدى BulkPublish؛ تحقق من حالته قبل تغيير الموعد');
  const reply = postData(await request('PUT', `/api/posts/${input.postId}`, key, JSON.stringify({
    status: 'scheduled', scheduledAt, ...(clean(input.caption) ? { content: clean(input.caption) } : {}),
    channels: [{ channelId: channel.channelId, platform: channel.platform }], mediaFiles: input.mediaIds,
  }), true, 25_000));
  if (Number(reply.id) !== input.postId || clean(reply.status) !== 'scheduled') {
    throw new Error('BulkPublish لم يؤكد موعد الجدولة الجديد؛ تحقق من المنشور قبل تكرار العملية');
  }
  return { postId: input.postId, status: 'scheduled' as const, scheduledAt };
}

/** Backward-compatible TikTok wrappers. */
export const scheduleBulkPublishTikTok = (input: Omit<Parameters<typeof scheduleBulkPublish>[0], 'platform'>) => scheduleBulkPublish({ ...input, platform: 'tiktok' });
export const bulkPublishTikTokStatus = (postId: number) => bulkPublishStatus('tiktok', postId);
export const rescheduleBulkPublishTikTok = (input: Omit<Parameters<typeof rescheduleBulkPublish>[0], 'platform'>) => rescheduleBulkPublish({ ...input, platform: 'tiktok' });
