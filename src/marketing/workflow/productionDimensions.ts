import type { WorkFormat } from '../../../shared/marketing-workflow';
import type { ProductionDimension } from '../types';

const TYPE_LABEL = { image: 'صورة', video: 'فيديو' } as const;
export function productionDimensionLabel(dimension: ProductionDimension) {
  const hasSize = Number(dimension.width) > 0 && Number(dimension.height) > 0;
  if (!dimension.media_type) return hasSize ? `${dimension.width} × ${dimension.height}` : '';
  return [TYPE_LABEL[dimension.media_type], dimension.aspect_ratio, hasSize ? `${dimension.width} × ${dimension.height}` : ''].filter(Boolean).join(' · ');
}
/** Legacy sizes (no declared type) are de-duplicated by pixels; typed profiles are kept separately. */
export function productionWorkFormats(dimensions: readonly ProductionDimension[]): WorkFormat[] {
  const seen = new Set<string>();
  return dimensions.filter(dimension => {
    const width = Number(dimension.width), height = Number(dimension.height);
    const hasSize = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0;
    if (dimension.media_type) { if (!dimension.aspect_ratio) return false; }
    else if (!hasSize) return false;
    const key = dimension.media_type ? `id:${dimension.id}` : `${width}x${height}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(dimension => ({
    id: dimension.id,
    name: productionDimensionLabel(dimension),
    width: dimension.width ?? null,
    height: dimension.height ?? null,
    platform_id: '', platform_name: '', platform_code: '',
  })).sort((left, right) => Number(left.width || 0) * Number(left.height || 0) - Number(right.width || 0) * Number(right.height || 0)
    || Number(left.width || 0) - Number(right.width || 0) || left.name.localeCompare(right.name));
}
