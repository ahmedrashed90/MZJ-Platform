import type { WorkFormat } from './marketing-workflow.js';

/** Shared client/server rollout switch. Re-enable only after production sizes are agreed. */
export const ENFORCE_FINAL_MEDIA_DIMENSIONS: boolean = false;

export type MediaDimensions = { width: number; height: number };

export function mediaDimensions(value: unknown): MediaDimensions | null {
  if (!value || typeof value !== 'object') return null;
  const { width, height } = value as { width?: unknown; height?: unknown };
  const w = Number(width), h = Number(height);
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0
    ? { width: w, height: h } : null;
}

/** Require exact pixels, including orientation; matching aspect ratio is not enough. */
export function assertFinalMediaDimensions(actual: unknown, formats: readonly WorkFormat[]): MediaDimensions {
  const measured = mediaDimensions(actual);
  if (!measured) throw new Error('\u062a\u0639\u0630\u0631 \u0627\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0623\u0628\u0639\u0627\u062f \u0627\u0644\u0645\u0644\u0641');
  if (!formats.length) throw new Error('\u064a\u062c\u0628 \u062a\u062d\u062f\u064a\u062f \u0645\u0642\u0627\u0633 \u0627\u0644\u062a\u0646\u0641\u064a\u0630');
  for (const format of formats) {
    const expected = mediaDimensions(format);
    if (!expected) throw new Error('\u0645\u0642\u0627\u0633 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 \u063a\u064a\u0631 \u0645\u062d\u062f\u062f \u0628\u0627\u0644\u0628\u0643\u0633\u0644: ' + format.name);
    if (measured.width !== expected.width || measured.height !== expected.height) {
      throw new Error(`\u0627\u0644\u0645\u0642\u0627\u0633 \u063a\u064a\u0631 \u0645\u0637\u0627\u0628\u0642: \u0627\u0644\u0645\u0644\u0641 ${measured.width} x ${measured.height} \u2014 \u0627\u0644\u0645\u0637\u0644\u0648\u0628 ${expected.width} x ${expected.height}`);
    }
  }
  return measured;
}
