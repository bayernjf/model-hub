import type { ModelView } from './types';

export type SortKey = 'name' | 'provider' | 'price';
export type SortState = { key: SortKey; dir: 'asc' | 'desc' } | null;

/**
 * Numeric price using the unit that matches the model's primary modality.
 * Models without a comparable price return null and always sort last.
 */
export function priceValue(model: ModelView): number | null {
  const p = model.pricing;
  if (model.modalities.includes('text') || model.modalities.includes('embedding')) {
    return typeof p.input_usd_per_million === 'number' ? p.input_usd_per_million : null;
  }
  if (model.modalities.includes('image')) {
    return typeof p.per_image === 'number' ? p.per_image : null;
  }
  if (model.modalities.includes('video')) {
    return typeof p.per_second === 'number' ? p.per_second : null;
  }
  if (model.modalities.includes('audio')) {
    return typeof p.per_kilo_char === 'number' ? p.per_kilo_char : null;
  }
  return null;
}

/**
 * Stable sort for the Models table. With no sort state the API order is kept,
 * so the console never reorders rows the operator did not ask to reorder.
 */
export function sortModels(
  models: ModelView[],
  sort: SortState,
  providerName: (providerId: string) => string,
): ModelView[] {
  if (!sort) return models;
  const dir = sort.dir === 'asc' ? 1 : -1;
  return [...models].sort((a, b) => {
    if (sort.key === 'name') {
      return dir * (a.display_name ?? a.model).localeCompare(b.display_name ?? b.model, 'zh-Hans-CN');
    }
    if (sort.key === 'provider') {
      return dir * providerName(a.provider_id).localeCompare(providerName(b.provider_id), 'zh-Hans-CN');
    }
    const av = priceValue(a);
    const bv = priceValue(b);
    // Missing prices stay last regardless of direction.
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return dir * (av - bv);
  });
}

export function nextSort(current: SortState, key: SortKey): SortState {
  if (current?.key !== key) return { key, dir: 'asc' };
  if (current.dir === 'asc') return { key, dir: 'desc' };
  return null;
}
