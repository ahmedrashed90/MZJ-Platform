/**
 * Fixed size mix for ONE assignment of nine ideas (the strategy «إنشاء التكليفات» flow):
 * 3 vertical 9:16 videos, 1 horizontal 16:9 video, 4 vertical images (4:5 and/or 9:16)
 * and 1 square 1:1 image. Videos carry exactly one size; images may carry several, but
 * an image idea is either vertical-only or square-only. Shared by the server and the UI.
 */
export type SizeMixKind = 'image' | 'video';
export type SizeMixFormat = { id: string; media_type?: SizeMixKind | null; aspect_ratio?: string | null };
export type SizeMixSlot = 'videoVertical' | 'videoHorizontal' | 'imageVertical' | 'imageSquare';

export const SIZE_MIX_TOTAL = 9;
export const SIZE_MIX_QUOTA: Record<SizeMixSlot, number> = { videoVertical: 3, videoHorizontal: 1, imageVertical: 4, imageSquare: 1 };
export const SIZE_MIX_LABEL: Record<SizeMixSlot, string> = {
  videoVertical: 'فيديو رأسي 9:16', videoHorizontal: 'فيديو أفقي 16:9', imageVertical: 'صورة رأسية (4:5 أو 9:16)', imageSquare: 'صورة مربعة 1:1',
};

/** The slot one idea occupies, or null when its sizes do not fit any slot. */
export function sizeMixSlot(kind: SizeMixKind, formatIds: string[], formats: SizeMixFormat[]): SizeMixSlot | null {
  if (!formatIds.length) return null;
  const ratios: string[] = [];
  for (const id of formatIds) {
    const f = formats.find(row => row.id === id);
    if (!f || f.media_type !== kind || !f.aspect_ratio) return null;
    ratios.push(f.aspect_ratio);
  }
  if (kind === 'video') {
    if (ratios.length !== 1) return null;
    return ratios[0] === '9:16' ? 'videoVertical' : ratios[0] === '16:9' ? 'videoHorizontal' : null;
  }
  if (ratios.every(r => r === '1:1')) return 'imageSquare';
  if (ratios.every(r => r === '4:5' || r === '9:16')) return 'imageVertical';
  return null;
}

/** Arabic problems for a whole assignment (empty = allowed). Quotas are a ceiling for any
 * count; with exactly nine ideas the mix must match the quota exactly. */
export function sizeMixProblems(slots: (SizeMixSlot | null)[]): string[] {
  const problems: string[] = [];
  if (slots.some(slot => !slot)) problems.push('فيه فكرة مقاسها لا يطابق أي خانة من التوزيع المعتمد');
  const count = (slot: SizeMixSlot) => slots.filter(value => value === slot).length;
  const slotsList = Object.keys(SIZE_MIX_QUOTA) as SizeMixSlot[];
  if (slots.length > SIZE_MIX_TOTAL) problems.push(`التاسك لا يزيد عن ${SIZE_MIX_TOTAL} أفكار`);
  for (const slot of slotsList) {
    const have = count(slot), need = SIZE_MIX_QUOTA[slot];
    if (have > need) problems.push(`${SIZE_MIX_LABEL[slot]}: ${have} من أصل ${need} المسموح`);
    else if (slots.length === SIZE_MIX_TOTAL && have < need) problems.push(`${SIZE_MIX_LABEL[slot]}: ${have} والمطلوب ${need}`);
  }
  return problems;
}
