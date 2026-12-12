import type { WorkFormat, WorkMediaKind } from '../../../shared/marketing-workflow';
import { assertFinalMediaDimensions, type MediaDimensions } from '../../../shared/marketing-media-dimensions';

/** Read the selected local file, without uploading any bytes. Browser decoding
 * gives display-oriented dimensions for both images and videos. */
export function inspectLocalMedia(file: File, kind: WorkMediaKind, signal?: AbortSignal): Promise<MediaDimensions> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const url = URL.createObjectURL(file);
    const media = kind === 'video' ? document.createElement('video') : new Image();
    let finished = false;
    const finish = (error?: Error, dimensions?: MediaDimensions) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      media.onerror = null;
      if (media instanceof HTMLVideoElement) {
        media.onloadedmetadata = null;
        media.removeAttribute('src');
        media.load();
      } else { media.onload = null; media.removeAttribute('src'); }
      URL.revokeObjectURL(url);
      if (error) reject(error); else resolve(dimensions!);
    };
    const abort = () => finish(new DOMException('Aborted', 'AbortError'));
    const unreadable = () => finish(new Error('\u062a\u0639\u0630\u0631 \u0642\u0631\u0627\u0621\u0629 \u0623\u0628\u0639\u0627\u062f \u0627\u0644\u0645\u0644\u0641. \u062a\u0623\u0643\u062f \u0645\u0646 \u0635\u0644\u0627\u062d\u064a\u062a\u0647 \u0648\u062f\u0639\u0645 \u0635\u064a\u063a\u062a\u0647 \u0641\u064a \u0627\u0644\u0645\u062a\u0635\u0641\u062d.'));
    const timer = setTimeout(unreadable, 20000);
    signal?.addEventListener('abort', abort, { once: true });
    media.onerror = unreadable;
    if (media instanceof HTMLVideoElement) {
      media.preload = 'metadata';
      media.onloadedmetadata = () => finish(undefined, { width: media.videoWidth, height: media.videoHeight });
    } else media.onload = () => finish(undefined, { width: media.naturalWidth, height: media.naturalHeight });
    media.src = url;
  });
}

/** Validate the entire selection before staging its first upload. */
export async function inspectFinalSelection(files: readonly File[], kind: WorkMediaKind, formats: readonly WorkFormat[], signal?: AbortSignal, onCheck?: (file: File) => void): Promise<MediaDimensions[]> {
  const result: MediaDimensions[] = [];
  for (const file of files) {
    onCheck?.(file);
    try { result.push(assertFinalMediaDimensions(await inspectLocalMedia(file, kind, signal), formats)); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** Final videos run 5–60 seconds (Snapchat Story 5–60, Spotlight 6–60, LinkedIn from 3): anything outside is refused BEFORE the upload starts,
 * not later when the platform rejects the scheduled post. A file whose length the browser cannot read is not blocked (the platform still checks it). */
export const FINAL_VIDEO_MIN_SECONDS = 6;
export const FINAL_VIDEO_MAX_SECONDS = 60;
export function finalVideoDurationError(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds > FINAL_VIDEO_MAX_SECONDS) return `مدة الفيديو ${Math.round(seconds)} ثانية؛ الحد الأقصى ${FINAL_VIDEO_MAX_SECONDS} ثانية`;
  if (seconds < FINAL_VIDEO_MIN_SECONDS) return `مدة الفيديو ${seconds.toFixed(1)} ثانية؛ الحد الأدنى ${FINAL_VIDEO_MIN_SECONDS} ثوانٍ`;
  return null;
}
export function readVideoDuration(file: File, signal?: AbortSignal): Promise<number> {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve(0); return; }
    const url = URL.createObjectURL(file), video = document.createElement('video');
    const done = (value: number) => { clearTimeout(timer); video.onloadedmetadata = null; video.onerror = null; video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); resolve(value); };
    const timer = setTimeout(() => done(0), 15000);
    video.preload = 'metadata';
    video.onloadedmetadata = () => done(video.duration);
    video.onerror = () => done(0);
    video.src = url;
  });
}
export async function assertFinalVideoDurations(files: readonly File[], signal?: AbortSignal) {
  for (const file of files) {
    const problem = finalVideoDurationError(await readVideoDuration(file, signal));
    if (problem) throw new Error(`${file.name}: ${problem}`);
  }
}
