/** Accept only one valid HTTP byte range, not unbounded multipart requests. */
export function mediaByteRange(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  const first = match[1] ? Number(match[1]) : null;
  const last = match[2] ? Number(match[2]) : null;
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return undefined;
  if (first === null ? last === 0 : last !== null && last < first) return undefined;
  return `bytes=${first ?? ''}-${last ?? ''}`;
}

/** Preserve the upstream HTTP range contract. A 206 is never relabeled 200. */
export function mediaResponseRange(upstream: Pick<Response, 'status' | 'headers'>) {
  const contentRange = upstream.headers.get('content-range');
  const acceptRanges = upstream.headers.get('accept-ranges') || (upstream.status === 206 || upstream.status === 416 ? 'bytes' : null);
  return { status: upstream.status === 206 ? 206 : upstream.status === 416 ? 416 : 200,
    contentRange: upstream.status === 206 || upstream.status === 416 ? contentRange : null, acceptRanges };
}

/** Some older uploads were stored with application/octet-stream. Use the
 * known media extension only for inline previews, never for arbitrary HTML. */
export function inlineMediaMime(stored: string, upstream: string, filename: string): string {
  if (stored && stored !== 'application/octet-stream') return stored;
  if (/^(image|video)\//i.test(upstream)) return upstream;
  const types: Record<string,string> = {mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',heic:'image/heic',heif:'image/heif'};
  const extension = filename.split('.').pop()?.toLowerCase() || '';
  return (Object.hasOwn(types, extension) ? types[extension] : '') || stored || upstream || 'application/octet-stream';
}
