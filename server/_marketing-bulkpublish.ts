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
/** A video whose size the storage reports is streamed straight to BulkPublish (never held in memory), so it can be much larger. */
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
  snapchat: { label: 'Snapchat', channelNames: ['snapchat'], charLimit: 160, maxImages: 1, allowsVideo: true, allowsImages: true, envChannel: 'BULKPUBLISH_PUBLISH_SNAPCHAT_CHANNEL_ID' },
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

async function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, key: string, body?: BodyInit, json = false, timeout = 40_000, stream?: { headers: Record<string, string> }): Promise<Record<string, any>> {
  const response = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {}), ...(stream?.headers || {}) },
    ...(body ? { body } : {}),
    ...(stream ? { duplex: 'half' } : {}),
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
    if (!chars.length) throw new Error('الكابشن مطلوب لـ Snapchat Spotlight');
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

/** The multipart envelope around a streamed video, shaped exactly like the one fetch's own FormData writes:
 * one plain quoted filename (UTF-8 bytes, quote/CR/LF percent-escaped). An extra RFC 5987 `filename*=` parameter made
 * BulkPublish answer 400 "Failed to parse form data", so it must never be added. */
export function multipartVideoEnvelope(fileName: string, mime: string): { boundary: string; head: Uint8Array; tail: Uint8Array } {
  const boundary = `----mzj${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
  const safeName = (fileName || 'video.mp4').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
  const encoder = new TextEncoder();
  return {
    boundary,
    head: encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mime}\r\n\r\n`),
    tail: encoder.encode(`\r\n--${boundary}--\r\n`),
  };
}

/** Large video: pipe the storage download straight into BulkPublish's multipart upload with a known Content-Length,
 * so the file is never held in memory (the buffered path copies it three times). Validates the MP4/MOV header on the first bytes. */
async function streamVideo(key: string, file: FinalMedia, response: Response, size: number): Promise<number> {
  if (size > MAX_STREAMED_VIDEO_BYTES) { await response.body?.cancel(); throw new Error(`حجم الفيديو أكبر من ${MAX_STREAMED_VIDEO_BYTES / 1024 / 1024} ميجابايت`); }
  if (!response.body) throw new Error('تعذر تنزيل الملف النهائي المعتمد من المخزن');
  const reader = response.body.getReader();
  let first: Uint8Array = new Uint8Array(0);
  while (first.length < 12) {
    const part = await reader.read();
    if (part.done) break;
    const merged = new Uint8Array(first.length + part.value.length); merged.set(first); merged.set(part.value, first.length); first = merged;
  }
  mediaMime(first, 'video');
  const mime = /quicktime/i.test(file.mimeType) ? 'video/quicktime' : 'video/mp4';
  const { head, tail, boundary } = multipartVideoEnvelope(file.fileName, mime);
  let sent = first.length;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(head); controller.enqueue(first); },
    async pull(controller) {
      const part = await reader.read();
      if (part.done) {
        if (sent !== size) { controller.error(new Error('انقطع تنزيل الفيديو قبل اكتماله')); return; }
        controller.enqueue(tail); controller.close(); return;
      }
      sent += part.value.length;
      if (sent > size) { controller.error(new Error('حجم الفيديو أكبر مما أعلنه المخزن')); return; }
      controller.enqueue(part.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  const upload = await request('POST', '/api/media', key, body as unknown as BodyInit, false, STREAM_WINDOW_MS, {
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(head.length + size + tail.length) },
  });
  const mediaId = uploadedMediaId(upload);
  if (!Number.isSafeInteger(mediaId) || mediaId < 1) throw new Error(`BulkPublish استقبل الملف لكنه لم يرجع Media ID (الحقول المرجعة: ${Object.keys(upload).slice(0, 8).join(', ') || 'لا شيء'})`);
  return mediaId;
}

async function uploadFinalMedia(key: string, file: FinalMedia, kind: Kind): Promise<number> {
  let url: URL;
  try { url = new URL(file.fileUrl); }
  catch { throw new Error('رابط الملف المعتمد غير صالح'); }
  if (url.protocol !== 'https:') throw new Error('يجب جلب ملفات النشر من رابط HTTPS آمن');
  const response = await fetch(url, { signal: AbortSignal.timeout(kind === 'video' ? STREAM_WINDOW_MS : 90_000) });
  if (!response.ok) throw new Error('تعذر تنزيل الملف النهائي المعتمد من المخزن');
  const headerBytes = Number(response.headers.get('content-length')) || 0;
  if (kind === 'video' && headerBytes > MAX_MEDIA_BYTES) return streamVideo(key, file, response, headerBytes);
  if (headerBytes > MAX_MEDIA_BYTES) { await response.body?.cancel(); throw new Error('حجم الملف أكبر من حد الرفع المباشر (100 ميجابايت)'); }
  const bytes = new Uint8Array(await response.arrayBuffer());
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

/** One scheduled POST, never an immediate publish. A success means scheduled, NOT posted. */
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
  const mediaIds: number[] = [];
  let result: Record<string, any>;
  try {
    for (const file of input.files) mediaIds.push(await uploadFinalMedia(key, file, kind));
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
  return { provider: 'bulkpublish', bulkPlatform: platform, postId, mediaIds, mediaId: mediaIds[0], channelId: channel.channelId, channelPlatform: channel.platform,
    status: 'scheduled' as const, scheduledAt, timezone: 'Asia/Riyadh', caption: content, kind: postType || kind, postType, captionTruncated: truncated };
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
