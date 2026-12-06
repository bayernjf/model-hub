import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { login, makeTestApp, type TestApp } from './helpers.js';

const SIGNING_KEY = 'user-identity-signing-key-0123456789abcdef';

function json(method: string, body: unknown, cookie?: string) {
  return {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  };
}

function seedProject(t: TestApp, slug: string): string {
  const projectId = `prj_${slug}`;
  const now = new Date().toISOString();
  t.db
    .prepare(
      `INSERT INTO projects (id, slug, display_name, enabled, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .run(projectId, slug, slug, now, now);
  return projectId;
}

interface Registered {
  userId: string;
  orgId: string;
  accessToken: string;
}

async function register(
  t: TestApp,
  email: string,
  kind: 'personal' | 'enterprise' = 'enterprise',
  orgName?: string,
): Promise<Registered> {
  // Enterprise registration requires an org name; derive one so a test that
  // only cares about the account does not have to invent it.
  const resolvedOrg =
    kind === 'enterprise' ? (orgName ?? `${email.split('@')[0]}-co`) : undefined;
  const res = await t.app.request(
    '/pub/v1/auth/register',
    json('POST', {
      email,
      password: 'password-1234',
      kind,
      ...(resolvedOrg ? { org_name: resolvedOrg } : {}),
    }),
  );
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    access_token: string;
    user: { id: string };
    org: { id: string };
  };
  return { userId: body.user.id, orgId: body.org.id, accessToken: body.access_token };
}

describe('admin identity surface', () => {
  it('rejects an unauthenticated caller', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const res = await t.app.request('/api/admin/users');
    expect(res.status).toBe(401);
  });

  it('lists users with the organizations they belong to', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const reg = await register(t, 'boss@example.com', 'enterprise', 'Acme');
    const cookie = await login(t.app);

    const res = await t.app.request('/api/admin/users', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      users: Array<{ id: string; email: string; orgs: Array<{ slug: string; role: string }> }>;
    };
    const user = body.users.find((u) => u.id === reg.userId);
    expect(user?.email).toBe('boss@example.com');
    expect(user?.orgs).toHaveLength(1);
    expect(user?.orgs[0]?.role).toBe('owner');
    expect(user?.orgs[0]?.slug).toMatch(/^acme/);
  });

  it('refuses a status write from the operator role', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const reg = await register(t, 'op-check@example.com');
    const operator = await login(t.app, 'operator', 'operator-password-123');

    const res = await t.app.request(
      `/api/admin/users/${reg.userId}`,
      json('PATCH', { status: 'disabled' }, operator),
    );
    expect(res.status).toBe(403);
  });

  it('disables a user and drops their sessions', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const reg = await register(t, 'sleep@example.com');
    const cookie = await login(t.app);

    // The registration issued a session; disabling has to revoke it, or the
    // refresh token would keep working for another 30 days.
    const before = t.db
      .prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND revoked_at IS NULL')
      .get(reg.userId) as { c: number };
    expect(before.c).toBeGreaterThan(0);

    const res = await t.app.request(
      `/api/admin/users/${reg.userId}`,
      json('PATCH', { status: 'disabled' }, cookie),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { status: string } };
    expect(body.user.status).toBe('disabled');

    const after = t.db
      .prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND revoked_at IS NULL')
      .get(reg.userId) as { c: number };
    expect(after.c).toBe(0);
  });

  it('rejects a status value it does not know', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const reg = await register(t, 'bad-status@example.com');
    const cookie = await login(t.app);

    const res = await t.app.request(
      `/api/admin/users/${reg.userId}`,
      json('PATCH', { status: 'deleted' }, cookie),
    );
    expect(res.status).toBe(400);
  });

  it('grants a product to an org and the grant reaches the token audience', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga');
    const reg = await register(t, 'grant@example.com', 'enterprise', 'Grant Co');
    const cookie = await login(t.app);

    // A fresh enterprise org can enter nothing: this is the gap the admin
    // surface exists to close.
    const before = decodeAud(reg.accessToken);
    expect(before).not.toContain('auriga');

    const put = await t.app.request(
      `/api/admin/orgs/${reg.orgId}/product-access`,
      json('PUT', { project_ids: ['prj_auriga'] }, cookie),
    );
    expect(put.status).toBe(200);
    const putBody = (await put.json()) as { allowed_products: string[] };
    expect(putBody.allowed_products).toEqual(['auriga']);

    // Signing in again mints a token that carries the new audience.
    const relogin = await t.app.request(
      '/pub/v1/auth/login',
      json('POST', { email: 'grant@example.com', password: 'password-1234' }),
    );
    expect(relogin.status).toBe(200);
    const reloginBody = (await relogin.json()) as { access_token: string };
    expect(decodeAud(reloginBody.access_token)).toContain('auriga');
  });

  it('replaces the grant set rather than merging into it', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga');
    seedProject(t, 'zeus');
    const reg = await register(t, 'replace@example.com', 'enterprise', 'Replace Co');
    const cookie = await login(t.app);

    await t.app.request(
      `/api/admin/orgs/${reg.orgId}/product-access`,
      json('PUT', { project_ids: ['prj_auriga', 'prj_zeus'] }, cookie),
    );
    const second = await t.app.request(
      `/api/admin/orgs/${reg.orgId}/product-access`,
      json('PUT', { project_ids: ['prj_zeus'] }, cookie),
    );
    const body = (await second.json()) as { allowed_products: string[] };
    expect(body.allowed_products).toEqual(['zeus']);
  });

  it('rejects an unknown project id without writing anything', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga');
    const reg = await register(t, 'unknown@example.com', 'enterprise', 'Unknown Co');
    const cookie = await login(t.app);

    const res = await t.app.request(
      `/api/admin/orgs/${reg.orgId}/product-access`,
      json('PUT', { project_ids: ['prj_auriga', 'prj_ghost'] }, cookie),
    );
    expect(res.status).toBe(400);
    const detail = await res.json();
    expect(JSON.stringify(detail)).toContain('prj_ghost');

    // Nothing was written: the valid id in the same body stays unset.
    const org = await t.app.request(`/api/admin/orgs/${reg.orgId}`, {
      headers: { Cookie: cookie },
    });
    const body = (await org.json()) as { product_access: Array<{ project_id: string; enabled: boolean }> };
    expect(body.product_access.find((p) => p.project_id === 'prj_auriga')?.enabled).toBe(false);
  });

  it('shows every project in the org detail, not only the granted ones', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga');
    seedProject(t, 'zeus');
    const reg = await register(t, 'shape@example.com', 'enterprise', 'Shape Co');
    const cookie = await login(t.app);

    const res = await t.app.request(`/api/admin/orgs/${reg.orgId}`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      product_access: Array<{ project_id: string; slug: string; enabled: boolean }>;
    };
    expect(body.product_access).toHaveLength(2);
    expect(body.product_access.every((p) => p.enabled === false)).toBe(true);
  });

  it('404s on an organization that does not exist', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const cookie = await login(t.app);
    const res = await t.app.request('/api/admin/orgs/org_missing', {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(404);
  });
});

/** Read the `aud` claim without verifying: the test only inspects its content. */
function decodeAud(token: string): string[] {
  const payload = token.split('.')[1] ?? '';
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    aud?: string | string[];
  };
  return Array.isArray(decoded.aud) ? decoded.aud : decoded.aud ? [decoded.aud] : [];
}
