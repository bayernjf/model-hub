import { describe, expect, it } from 'vitest';
import { nextSort, priceValue, sortModels } from '../src/islands/modelSort';
import type { ModelView } from '../src/islands/types';

function model(over: Partial<ModelView> & { id: string }): ModelView {
  return {
    provider_id: 'p1',
    preset_model_id: null,
    model: over.id,
    display_name: null,
    modalities: ['text'],
    litellm_id: null,
    context_window: null,
    supports_json: false,
    supports_stream: false,
    pricing: {},
    endpoints_override: null,
    adapter: null,
    is_default: false,
    sort_order: 0,
    enabled: true,
    reasoning: false,
    created_at: '',
    updated_at: '',
    ...over,
  };
}

const providerName = (id: string) => ({ p1: '甲厂', p2: '乙厂' })[id] ?? id;

describe('priceValue', () => {
  it('picks the unit matching the primary modality', () => {
    expect(priceValue(model({ id: 't', pricing: { input_usd_per_million: 3 } }))).toBe(3);
    expect(priceValue(model({ id: 'i', modalities: ['image'], pricing: { per_image: 0.04 } }))).toBe(0.04);
    expect(priceValue(model({ id: 'v', modalities: ['video'], pricing: { per_second: 0.1 } }))).toBe(0.1);
    expect(priceValue(model({ id: 'a', modalities: ['audio'], pricing: { per_kilo_char: 2 } }))).toBe(2);
  });

  it('returns null when the unit is missing', () => {
    expect(priceValue(model({ id: 'x', pricing: {} }))).toBeNull();
  });
});

describe('sortModels', () => {
  const rows = [
    model({ id: 'b', display_name: 'Beta', provider_id: 'p2', pricing: { input_usd_per_million: 2 } }),
    model({ id: 'a', display_name: 'Alpha', provider_id: 'p1', pricing: { input_usd_per_million: 5 } }),
    model({ id: 'c', display_name: 'Gamma', provider_id: 'p1', pricing: {} }),
  ];

  it('keeps the API order without a sort state', () => {
    expect(sortModels(rows, null, providerName)).toBe(rows);
  });

  it('sorts by name in both directions', () => {
    const asc = sortModels(rows, { key: 'name', dir: 'asc' }, providerName).map((m) => m.id);
    const desc = sortModels(rows, { key: 'name', dir: 'desc' }, providerName).map((m) => m.id);
    expect(asc).toEqual(['a', 'b', 'c']);
    expect(desc).toEqual(['c', 'b', 'a']);
  });

  it('sorts by provider display name, not id', () => {
    const asc = sortModels(rows, { key: 'provider', dir: 'asc' }, providerName).map((m) => m.display_name);
    expect(asc).toEqual(['Alpha', 'Gamma', 'Beta']);
  });

  it('sorts prices numerically and keeps unpriced rows last in both directions', () => {
    const asc = sortModels(rows, { key: 'price', dir: 'asc' }, providerName).map((m) => m.id);
    const desc = sortModels(rows, { key: 'price', dir: 'desc' }, providerName).map((m) => m.id);
    expect(asc).toEqual(['b', 'a', 'c']);
    expect(desc).toEqual(['a', 'b', 'c']);
  });
});

describe('nextSort', () => {
  it('cycles asc → desc → unsorted and resets on a new column', () => {
    expect(nextSort(null, 'name')).toEqual({ key: 'name', dir: 'asc' });
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' });
    expect(nextSort({ key: 'name', dir: 'desc' }, 'name')).toBeNull();
    expect(nextSort({ key: 'name', dir: 'desc' }, 'price')).toEqual({ key: 'price', dir: 'asc' });
  });
});
