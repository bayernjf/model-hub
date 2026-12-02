import { describe, expect, it } from 'vitest';
import { login, makeTestApp } from './helpers.js';
import { verifyServiceCredential } from '../src/crypto/jwt.js';

const signingKey = 'service-identity-signing-key-0123456789abcdef';

function jsonHeaders(cookie: string, extra: Record<string, string> = {}) {
  return { 'Content-Type': 'application/json', Cookie: cookie, ...extra };
}

async function createProject(
  app: ReturnType<typeof makeTestApp>['app'],
  cookie: string,
  slug = 'zeus',
): Promise<string> {
  const res = await app.request('/api/admin/projects', {
    method: 'POST',
    headers: jsonHeaders(cookie),
    body: JSON.stringify({ slug, display_name: slug }),
  });
  const body = (await res.json()) as { project: { id: string } };
  return body.project.id;
}

async function mintProjectToken(
  app: ReturnType<typeof makeTestApp>['app'],
  cookie: string,
  projectId: string,
): Promise<string> {
  const res = await app.request(`/api/admin/projects/${projectId}/rotate-token`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  const body = (await res.json()) as { token: string };
  return body.token;
}

function grant(
  app: ReturnType<typeof makeTestApp>['app'],
  cookie: string,
  projectId: string,
  body: { audience: string; scopes: string[] },
) {
  return app.request(`/api/admin/projects/${projectId}/service-credentials`, {
    method: 'POST',
    headers: jsonHeaders(cookie),
    body: JSON.stringify(body),
  });
}

describe('service credentials admin', () => {
  it('requires authentication', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const res = await app.request(
      '/api/admin/projects/p1/service-credentials',
    );
    expect(res.status).toBe(401);
  });

  it('creates a grant', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['zeus:decision:write'],
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      service_credential: {
        audience: string;
        scopes: string[];
        enabled: boolean;
      };
    };
    expect(body.service_credential.audience).toBe('zeus');
    expect(body.service_credential.scopes).toEqual(['zeus:decision:write']);
    expect(body.service_credential.enabled).toBe(true);
  });

  it('rejects a duplicate audience with 409', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['zeus:decision:write'],
    });

    const res = await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['zeus:decision:read'],
    });
    expect(res.status).toBe(409);
  });

  it('rejects a scope targeting a different audience', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['commerce-os:orders:read'],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { field: string } };
    expect(body.error.field).toBe('scopes');
  });

  it('rejects an invalid scope shape', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['not-a-scope'],
    });
    expect(res.status).toBe(400);
  });

  it('lets operator read but blocks writes', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const operatorCookie = await login(
      app,
      'operator',
      'operator-password-123',
    );

    const read = await app.request(
      `/api/admin/projects/${id}/service-credentials`,
      { headers: { Cookie: operatorCookie } },
    );
    expect(read.status).toBe(200);

    const write = await grant(app, operatorCookie, id, {
      audience: 'zeus',
      scopes: ['zeus:decision:write'],
    });
    expect(write.status).toBe(403);
  });

  it('updates scopes and toggles enabled', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const created = (await (
      await grant(app, cookie, id, {
        audience: 'zeus',
        scopes: ['zeus:decision:write'],
      })
    ).json()) as { service_credential: { id: string } };
    const credId = created.service_credential.id;

    const patchScopes = await app.request(
      `/api/admin/projects/${id}/service-credentials/${credId}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({
          scopes: ['zeus:decision:write', 'zeus:watch:write'],
        }),
      },
    );
    expect(patchScopes.status).toBe(200);
    const updated = (await patchScopes.json()) as {
      service_credential: { scopes: string[] };
    };
    expect(updated.service_credential.scopes).toHaveLength(2);

    const disable = await app.request(
      `/api/admin/projects/${id}/service-credentials/${credId}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(disable.status).toBe(200);
    const disabled = (await disable.json()) as {
      service_credential: { enabled: boolean };
    };
    expect(disabled.service_credential.enabled).toBe(false);
  });

  it('deletes a grant', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const created = (await (
      await grant(app, cookie, id, {
        audience: 'zeus',
        scopes: ['zeus:decision:write'],
      })
    ).json()) as { service_credential: { id: string } };

    const res = await app.request(
      `/api/admin/projects/${id}/service-credentials/${created.service_credential.id}`,
      { method: 'DELETE', headers: { Cookie: cookie } },
    );
    expect(res.status).toBe(200);
  });
});

describe('service credentials pull', () => {
  it('requires a valid project token', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const res = await app.request('/pub/v1/service-credentials');
    expect(res.status).toBe(401);
  });

  it('returns 503 when signing is not configured', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const token = await mintProjectToken(app, cookie, id);

    const res = await app.request('/pub/v1/service-credentials', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(503);
  });

  it('returns an empty credential when there are no grants', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const token = await mintProjectToken(app, cookie, id);

    const res = await app.request('/pub/v1/service-credentials', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { credential: string | null };
    expect(body.credential).toBeNull();
  });

  it('mints a verifiable JWT covering all enabled grants', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie, 'ops-console');
    const token = await mintProjectToken(app, cookie, id);

    await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['zeus:roster:read', 'zeus:decision:read'],
    });
    await grant(app, cookie, id, {
      audience: 'commerce-os',
      scopes: ['commerce-os:orders:read'],
    });

    const res = await app.request('/pub/v1/service-credentials', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      credential: string;
      expires_in: number;
    };

    const claims = verifyServiceCredential(signingKey, body.credential);
    expect(claims).not.toBeNull();
    if (!claims) throw new Error('expected verifiable claims');
    expect(claims.iss).toBe('model-hub');
    expect(claims.sub).toBe('ops-console');
    expect([...claims.aud].sort()).toEqual(['commerce-os', 'zeus']);
    expect(claims.scope).toContain('zeus:roster:read');
    expect(claims.scope).toContain('zeus:decision:read');
    expect(claims.scope).toContain('commerce-os:orders:read');
    expect(claims.exp - claims.iat).toBe(900);
    expect(body.expires_in).toBe(900);
  });

  it('omits disabled grants from the minted credential', async () => {
    const { app } = makeTestApp({ SERVICE_IDENTITY_SIGNING_KEY: signingKey });
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const token = await mintProjectToken(app, cookie, id);

    await grant(app, cookie, id, {
      audience: 'zeus',
      scopes: ['zeus:decision:write'],
    });
    const disabled = (await (
      await grant(app, cookie, id, {
        audience: 'commerce-os',
        scopes: ['commerce-os:orders:read'],
      })
    ).json()) as { service_credential: { id: string } };
    await app.request(
      `/api/admin/projects/${id}/service-credentials/${disabled.service_credential.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ enabled: false }),
      },
    );

    const res = await app.request('/pub/v1/service-credentials', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as { credential: string };
    const claims = verifyServiceCredential(signingKey, body.credential);
    expect(claims).not.toBeNull();
    if (!claims) throw new Error('expected verifiable claims');
    expect(claims.aud).toEqual(['zeus']);
    expect(claims.scope).toEqual(['zeus:decision:write']);
  });
});
