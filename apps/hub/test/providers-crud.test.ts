import { describe, expect, it } from 'vitest';
import { buildKeyRing } from '../src/crypto/keyring.js';
import { ProviderKeyRepository } from '../src/repositories/provider-keys.js';
import { ProviderRepository } from '../src/repositories/providers.js';
import { login, makeTestApp } from './helpers.js';

const validProvider = {
  name: 'Ark Plan',
  preset_id: 'ark-plan',
  protocol: 'openai-compatible',
  base_url: 'https://ark.cn-beijing.volces.com/api/plan/v3',
  billing_type: 'subscription',
  api_key: 'PLACEHOLDER_KEY_ark_plan_0001',
};

function jsonRequest(cookie: string, init: RequestInit = {}) {
  return {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      ...(init.headers as Record<string, string> | undefined),
    },
  };
}

describe('providers CRUD', () => {
  it('requires authentication', async () => {
    const { app } = makeTestApp();
    const res = await app.request('/api/admin/providers');
    expect(res.status).toBe(401);
  });

  it('creates a provider with an encrypted key and a mask hint', async () => {
    const { app, db } = makeTestApp();
    const cookie = await login(app);

    const res = await app.request(
      '/api/admin/providers',
      jsonRequest(cookie, {
        method: 'POST',
        body: JSON.stringify(validProvider),
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      provider: {
        api_key_hint: string;
        has_api_key: boolean;
      } & Record<string, unknown>;
    };
    expect(body.provider.api_key_hint).toBe('****0001');
    expect(body.provider.has_api_key).toBe(true);
    expect(body.provider).not.toHaveProperty('api_key_cipher');

    const stored = db
      .prepare('SELECT api_key_cipher FROM providers')
      .get() as { api_key_cipher: string };
    expect(stored.api_key_cipher).toMatch(/^enc\$v1\$k1\$/);
    expect(stored.api_key_cipher).not.toContain('PLACEHOLDER');
  });

  it('lists and gets providers', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));

    const list = await app.request('/api/admin/providers', { headers: { Cookie: cookie } });
    const listBody = (await list.json()) as { providers: unknown[] };
    expect(listBody.providers).toHaveLength(1);

    const id = (listBody.providers[0] as { id: string }).id;
    const one = await app.request(`/api/admin/providers/${id}`, { headers: { Cookie: cookie } });
    expect(one.status).toBe(200);
  });

  it('keeps the stored key when a mask or empty value is submitted', async () => {
    const { app, db, config } = makeTestApp();
    const cookie = await login(app);
    const created = await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));
    const id = ((await created.json()) as { provider: { id: string } }).provider.id;
    const repo = new ProviderRepository(db, buildKeyRing(config.masterKey));

    for (const submitted of ['****0001', '']) {
      await app.request(`/api/admin/providers/${id}`,
        jsonRequest(cookie, {
          method: 'PATCH',
          body: JSON.stringify({ api_key: submitted }),
        }));
      expect(repo.revealKey(id)).toBe('PLACEHOLDER_KEY_ark_plan_0001');
    }
  });

  it('re-seals the key when a new non-masked value is submitted', async () => {
    const { app, db, config } = makeTestApp();
    const cookie = await login(app);
    const created = await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));
    const id = ((await created.json()) as { provider: { id: string } }).provider.id;

    const res = await app.request(`/api/admin/providers/${id}`,
      jsonRequest(cookie, {
        method: 'PATCH',
        body: JSON.stringify({ api_key: 'PLACEHOLDER_KEY_ark_rotated_9999' }),
      }));
    const body = (await res.json()) as { provider: { api_key_hint: string } };
    expect(body.provider.api_key_hint).toBe('****9999');

    const repo = new ProviderRepository(db, buildKeyRing(config.masterKey));
    expect(repo.revealKey(id)).toBe('PLACEHOLDER_KEY_ark_rotated_9999');

    // The pool row must carry the new credential too: the projection reads the
    // pool first, so a legacy-column-only update would not take effect.
    const keys = new ProviderKeyRepository(db, buildKeyRing(config.masterKey));
    const pool = keys.listForProvider(id);
    expect(pool).toHaveLength(1);
    expect(pool[0]!.seq).toBe(0);
    expect(pool[0]!.api_key_hint).toBe('****9999');
    expect(keys.revealKey(pool[0]!.id)).toBe('PLACEHOLDER_KEY_ark_rotated_9999');
  });

  it('refreshes the existing pool row and clears cooling on key rotation', async () => {
    const { app, db, config } = makeTestApp();
    const cookie = await login(app);
    const created = await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));
    const id = ((await created.json()) as { provider: { id: string } }).provider.id;

    const ring = buildKeyRing(config.masterKey);
    const keys = new ProviderKeyRepository(db, ring);
    // Seed the pool with exactly one row (the legacy key at seq=0).
    const seeded = keys.syncPrimaryKey(id, validProvider.api_key);
    const exhaustedUntil = '2026-11-03T00:00:00.000Z';
    db.prepare(
      "UPDATE provider_keys SET status='quota_exhausted', cooled_until=? WHERE id=?",
    ).run(exhaustedUntil, seeded.id);

    const res = await app.request(`/api/admin/providers/${id}`,
      jsonRequest(cookie, {
        method: 'PATCH',
        body: JSON.stringify({ api_key: 'PLACEHOLDER_KEY_ark_rotated_9999' }),
      }));
    expect(res.status).toBe(200);

    const pool = keys.listForProvider(id);
    expect(pool).toHaveLength(1);
    expect(pool[0]!.id).toBe(seeded.id);
    expect(pool[0]!.status).toBe('ok');
    expect(pool[0]!.cooled_until).toBeNull();
    expect(keys.revealKey(seeded.id)).toBe('PLACEHOLDER_KEY_ark_rotated_9999');
  });

  it('rejects invalid protocol or base_url with 400', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);

    const badProtocol = await app.request('/api/admin/providers',
      jsonRequest(cookie, {
        method: 'POST',
        body: JSON.stringify({ ...validProvider, protocol: 'bogus' }),
      }));
    expect(badProtocol.status).toBe(400);

    for (const protocol of ['anthropic', 'gemini']) {
      const unsupported = await app.request('/api/admin/providers',
        jsonRequest(cookie, {
          method: 'POST',
          body: JSON.stringify({ ...validProvider, protocol }),
        }));
      expect(unsupported.status).toBe(400);
      const body = (await unsupported.json()) as {
        error: { field: string; message: string };
      };
      expect(body.error.field).toBe('protocol');
      expect(body.error.message).toContain('no driver');
    }

    const badUrl = await app.request('/api/admin/providers',
      jsonRequest(cookie, {
        method: 'POST',
        body: JSON.stringify({ ...validProvider, base_url: 'not-a-url' }),
      }));
    expect(badUrl.status).toBe(400);
  });

  it('deletes a provider', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const created = await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));
    const id = ((await created.json()) as { provider: { id: string } }).provider.id;

    const res = await app.request(`/api/admin/providers/${id}`,
      jsonRequest(cookie, { method: 'DELETE' }));
    expect(res.status).toBe(200);

    const list = await app.request('/api/admin/providers', { headers: { Cookie: cookie } });
    expect((await list.json() as { providers: unknown[] }).providers).toHaveLength(0);
  });

  it('refuses to delete a provider that still owns models', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const created = await app.request('/api/admin/providers',
      jsonRequest(cookie, { method: 'POST', body: JSON.stringify(validProvider) }));
    const id = ((await created.json()) as { provider: { id: string } }).provider.id;
    const imported = await app.request(`/api/admin/providers/${id}/models/import`,
      jsonRequest(cookie, {
        method: 'POST',
        body: JSON.stringify({ preset_provider_id: 'ark-plan', model_ids: ['ark-code-latest'] }),
      }));
    expect(imported.status).toBe(201);

    const res = await app.request(`/api/admin/providers/${id}`,
      jsonRequest(cookie, { method: 'DELETE' }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toContain('model');
  });
});
