import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from './helpers.js';
import { isRedirectUriAllowed } from '../src/auth/redirect-uri.js';
import { verifyUserToken } from '../src/crypto/user-token.js';

const SIGNING_KEY = 'user-identity-signing-key-0123456789abcdef';
const DEFAULT_ORG = 'org_00000000000000000000000000000001';

function json(body: unknown, extra: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
  };
}

// Insert a project plus a known project token directly. The admin API can do
// this too, but identity tests do not need the admin session in the way.
function seedProject(
  t: TestApp,
  slug: string,
  redirectUris: string[] = [],
): { projectId: string; token: string } {
  const projectId = `prj_${slug}`;
  const now = new Date().toISOString();
  t.db
    .prepare(
      `INSERT INTO projects (id, slug, display_name, enabled, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .run(projectId, slug, slug, now, now);
  t.db
    .prepare('UPDATE projects SET allowed_redirect_uris = ? WHERE id = ?')
    .run(JSON.stringify(redirectUris), projectId);

  const token = `mh_${randomBytes(32).toString('hex')}`;
  t.db
    .prepare(
      `INSERT INTO tokens (id, project_id, token_hash, token_hint, enabled, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
    )
    .run(
      `tok_${slug}`,
      projectId,
      createHash('sha256').update(token, 'utf8').digest('hex'),
      'mh-****test',
      now,
    );
  return { projectId, token };
}

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function register(
  t: TestApp,
  body: Record<string, unknown> = {},
): Promise<{
  status: number;
  data: {
    access_token: string;
    refresh_token: string;
    user: { id: string; email: string };
    org: { id: string; slug: string };
  };
  cookie: string;
}> {
  const res = await t.app.request(
    '/pub/v1/auth/register',
    json({ email: 'michael@example.com', password: 'password-123', ...body }),
  );
  const data = (await res.json()) as never;
  return {
    status: res.status,
    data,
    cookie: res.headers.get('Set-Cookie')?.split(';')[0] ?? '',
  };
}

describe('redirect uri allow-list', () => {
  it('accepts an exact match', () => {
    expect(
      isRedirectUriAllowed(['https://zeus.local/auth/callback'], 'https://zeus.local/auth/callback'),
    ).toBe(true);
  });

  it('rejects a different host, path or scheme', () => {
    const allowed = ['https://zeus.local/auth/callback'];
    expect(isRedirectUriAllowed(allowed, 'https://evil.local/auth/callback')).toBe(false);
    expect(isRedirectUriAllowed(allowed, 'https://zeus.local/other')).toBe(false);
    expect(isRedirectUriAllowed(allowed, 'http://zeus.local/auth/callback')).toBe(false);
  });

  it('honours a loopback wildcard port for any port', () => {
    const allowed = ['http://127.0.0.1:*/callback'];
    expect(isRedirectUriAllowed(allowed, 'http://127.0.0.1:54321/callback')).toBe(true);
    expect(isRedirectUriAllowed(allowed, 'http://127.0.0.1:1/callback')).toBe(true);
    expect(isRedirectUriAllowed(allowed, 'http://127.0.0.1:54321/other')).toBe(false);
  });

  it('refuses to honour a wildcard port on a non-loopback host', () => {
    expect(
      isRedirectUriAllowed(['https://zeus.local:*/callback'], 'https://zeus.local:8443/callback'),
    ).toBe(false);
    expect(
      isRedirectUriAllowed(['http://127.0.0.1:*/callback'], 'https://evil.local:1234/callback'),
    ).toBe(false);
  });

  it('rejects plain http for a non-loopback host', () => {
    expect(isRedirectUriAllowed(['http://zeus.local/cb'], 'http://zeus.local/cb')).toBe(false);
  });
});

describe('register and login', () => {
  it('returns 503 when no signing key is configured', async () => {
    const t = makeTestApp();
    const res = await t.app.request('/pub/v1/auth/register', json({ email: 'a@b.co', password: 'password-123' }));
    expect(res.status).toBe(503);
  });

  it('registers a personal user with a personal org and a central cookie', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { status, data, cookie } = await register(t);

    expect(status).toBe(201);
    expect(data.user.email).toBe('michael@example.com');
    expect(data.org.slug.startsWith('personal-')).toBe(true);
    expect(cookie.startsWith('mh_session=')).toBe(true);

    const claims = verifyUserToken(SIGNING_KEY, data.access_token);
    expect(claims?.sub).toBe(data.user.id);
    expect(claims?.org_id).toBe(data.org.id);
    expect(claims?.org_kind).toBe('personal');
  });

  it('normalises the email so one address is one account', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    await register(t, { email: 'Michael@Example.com' });
    const res = await t.app.request(
      '/pub/v1/auth/register',
      json({ email: '  michael@example.com  ', password: 'password-123' }),
    );
    expect(res.status).toBe(409);
  });

  it('rejects a short password and a malformed email', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const short = await t.app.request(
      '/pub/v1/auth/register',
      json({ email: 'a@b.co', password: 'short' }),
    );
    expect(short.status).toBe(400);

    const bad = await t.app.request(
      '/pub/v1/auth/register',
      json({ email: 'not-an-email', password: 'password-123' }),
    );
    expect(bad.status).toBe(400);
  });

  it('requires org_name for enterprise registration', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const res = await t.app.request(
      '/pub/v1/auth/register',
      json({ email: 'a@b.co', password: 'password-123', kind: 'enterprise' }),
    );
    expect(res.status).toBe(400);
  });

  it('logs in with the right password and refuses a wrong one', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    await register(t);

    const ok = await t.app.request(
      '/pub/v1/auth/login',
      json({ email: 'michael@example.com', password: 'password-123' }),
    );
    expect(ok.status).toBe(200);

    const wrong = await t.app.request(
      '/pub/v1/auth/login',
      json({ email: 'michael@example.com', password: 'wrong-password' }),
    );
    expect(wrong.status).toBe(401);
  });

  it('throttles repeated login failures', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    await register(t);
    for (let i = 0; i < 5; i++) {
      const res = await t.app.request(
        '/pub/v1/auth/login',
        json({ email: 'michael@example.com', password: 'wrong-password' }),
      );
      expect(res.status).toBe(401);
    }
    const locked = await t.app.request(
      '/pub/v1/auth/login',
      json({ email: 'michael@example.com', password: 'password-123' }),
    );
    expect(locked.status).toBe(429);
  });
});

describe('whoami', () => {
  it('returns the identity behind an access token', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { data } = await register(t);

    const res = await t.app.request('/pub/v1/whoami', {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      user: { id: string };
      org: { id: string };
      memberships: { role: string }[];
    };
    expect(body.user.id).toBe(data.user.id);
    expect(body.org.id).toBe(data.org.id);
    expect(body.memberships[0]?.role).toBe('owner');
  });

  it('refuses a token signed with another key', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { data } = await register(t);
    const res = await t.app.request('/pub/v1/whoami', {
      headers: { Authorization: `Bearer ${data.access_token}x` },
    });
    expect(res.status).toBe(401);
  });
});

describe('authorize and token exchange', () => {
  it('redirects back with login_required when there is no central session', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);

    const res = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location') as string);
    expect(location.searchParams.get('error')).toBe('login_required');
    expect(location.searchParams.get('state')).toBe('abc');
  });

  it('redirects a browser to the sign-in page when there is no central session', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);

    const authorizePath =
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc';
    const res = await t.app.request(authorizePath, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    expect(res.status).toBe(302);
    const location = res.headers.get('Location') as string;
    expect(location.startsWith('/signin?return_to=')).toBe(true);
    // The return target must be the original authorize request, otherwise the
    // user logs in and lands somewhere that cannot issue a code.
    const returnTo = new URL(location, 'http://hub.local').searchParams.get('return_to');
    expect(returnTo).toBe(authorizePath);
  });

  it('keeps the machine-readable error for non-browser callers', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);

    const res = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
      { headers: { Accept: 'application/json' } },
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location') as string);
    expect(location.searchParams.get('error')).toBe('login_required');
  });

  it('rejects a redirect_uri that is not registered', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { cookie } = await register(t);

    const res = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=https://evil.local/callback&state=abc',
      { headers: { Cookie: cookie } },
    );
    expect(res.status).toBe(400);
  });

  it('completes the PKCE code exchange', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { token } = seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { cookie, data } = await register(t);
    const { verifier, challenge } = pkcePair();

    const authRes = await t.app.request(
      `/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback` +
        `&state=abc&code_challenge=${challenge}&code_challenge_method=S256`,
      { headers: { Cookie: cookie } },
    );
    expect(authRes.status).toBe(302);
    const code = new URL(authRes.headers.get('Location') as string).searchParams.get('code');
    expect(code).toBeTruthy();

    const tokenRes = await t.app.request(
      '/pub/v1/auth/token',
      json(
        { code, redirect_uri: 'http://127.0.0.1:5000/callback', code_verifier: verifier },
        { Authorization: `Bearer ${token}` },
      ),
    );
    expect(tokenRes.status).toBe(200);
    const body = (await tokenRes.json()) as { user: { id: string }; access_token: string };
    expect(body.user.id).toBe(data.user.id);
    expect(verifyUserToken(SIGNING_KEY, body.access_token)?.sub).toBe(data.user.id);
  });

  it('refuses a wrong PKCE verifier', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { token } = seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { cookie } = await register(t);
    const { challenge } = pkcePair();

    const authRes = await t.app.request(
      `/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback` +
        `&state=abc&code_challenge=${challenge}&code_challenge_method=S256`,
      { headers: { Cookie: cookie } },
    );
    const code = new URL(authRes.headers.get('Location') as string).searchParams.get('code');

    const tokenRes = await t.app.request(
      '/pub/v1/auth/token',
      json(
        { code, redirect_uri: 'http://127.0.0.1:5000/callback', code_verifier: 'not-the-verifier' },
        { Authorization: `Bearer ${token}` },
      ),
    );
    expect(tokenRes.status).toBe(400);
  });

  it('refuses a code redeemed by a different project', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { token: otherToken } = seedProject(t, 'zeus', ['http://127.0.0.1:*/callback']);
    const { cookie } = await register(t);

    const authRes = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
      { headers: { Cookie: cookie } },
    );
    const code = new URL(authRes.headers.get('Location') as string).searchParams.get('code');

    const tokenRes = await t.app.request(
      '/pub/v1/auth/token',
      json(
        { code, redirect_uri: 'http://127.0.0.1:5000/callback' },
        { Authorization: `Bearer ${otherToken}` },
      ),
    );
    expect(tokenRes.status).toBe(400);
  });

  it('treats a replayed code as a leak and drops every session of that user', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { token } = seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { cookie, data } = await register(t);

    const authRes = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
      { headers: { Cookie: cookie } },
    );
    const code = new URL(authRes.headers.get('Location') as string).searchParams.get('code');

    const first = await t.app.request(
      '/pub/v1/auth/token',
      json({ code, redirect_uri: 'http://127.0.0.1:5000/callback' }, { Authorization: `Bearer ${token}` }),
    );
    expect(first.status).toBe(200);

    const replay = await t.app.request(
      '/pub/v1/auth/token',
      json({ code, redirect_uri: 'http://127.0.0.1:5000/callback' }, { Authorization: `Bearer ${token}` }),
    );
    expect(replay.status).toBe(400);

    // The registration refresh token is now dead too.
    const refresh = await t.app.request(
      '/pub/v1/auth/refresh',
      json({ refresh_token: data.refresh_token }),
    );
    expect(refresh.status).toBe(400);
  });

  it('denies a product the org was never granted', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    // Enterprise orgs are not auto-granted products (§8).
    const { cookie } = await register(t, {
      email: 'corp@example.com',
      kind: 'enterprise',
      org_name: 'Acme',
    });

    const res = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
      { headers: { Cookie: cookie } },
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location') as string);
    expect(location.searchParams.get('error')).toBe('access_denied');
  });

  it('lets an enterprise org in once the product is granted', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { projectId } = seedProject(t, 'auriga', ['http://127.0.0.1:*/callback']);
    const { cookie, data } = await register(t, {
      email: 'corp@example.com',
      kind: 'enterprise',
      org_name: 'Acme',
    });

    t.db
      .prepare(
        `INSERT INTO product_access (id, org_id, project_id, enabled, created_at)
         VALUES (?, ?, ?, 1, ?)`,
      )
      .run('pac_test', data.org.id, projectId, new Date().toISOString());

    const res = await t.app.request(
      '/auth/authorize?client_id=auriga&redirect_uri=http://127.0.0.1:5000/callback&state=abc',
      { headers: { Cookie: cookie } },
    );
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('Location') as string).searchParams.get('code')).toBeTruthy();
  });
});

describe('refresh, logout and password change', () => {
  it('rotates the refresh token and invalidates the old one', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { data } = await register(t);

    const first = await t.app.request(
      '/pub/v1/auth/refresh',
      json({ refresh_token: data.refresh_token }),
    );
    expect(first.status).toBe(200);
    const rotated = (await first.json()) as { refresh_token: string };
    expect(rotated.refresh_token).not.toBe(data.refresh_token);

    const reused = await t.app.request(
      '/pub/v1/auth/refresh',
      json({ refresh_token: data.refresh_token }),
    );
    expect(reused.status).toBe(400);
  });

  it('revokes the session on logout', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { data } = await register(t);

    const out = await t.app.request(
      '/pub/v1/auth/logout',
      json({ refresh_token: data.refresh_token }),
    );
    expect(out.status).toBe(204);
    expect(out.headers.get('Set-Cookie')).toContain('Max-Age=0');

    const after = await t.app.request(
      '/pub/v1/auth/refresh',
      json({ refresh_token: data.refresh_token }),
    );
    expect(after.status).toBe(400);
  });

  it('changes the password and drops every existing session', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const { data } = await register(t);

    const wrongOld = await t.app.request('/pub/v1/auth/password', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.access_token}`,
      },
      body: JSON.stringify({ old_password: 'nope', new_password: 'new-password-456' }),
    });
    expect(wrongOld.status).toBe(401);

    const ok = await t.app.request('/pub/v1/auth/password', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.access_token}`,
      },
      body: JSON.stringify({ old_password: 'password-123', new_password: 'new-password-456' }),
    });
    expect(ok.status).toBe(204);

    const oldRefresh = await t.app.request(
      '/pub/v1/auth/refresh',
      json({ refresh_token: data.refresh_token }),
    );
    expect(oldRefresh.status).toBe(400);

    const relogin = await t.app.request(
      '/pub/v1/auth/login',
      json({ email: 'michael@example.com', password: 'new-password-456' }),
    );
    expect(relogin.status).toBe(200);
  });
});

describe('org isolation of the central session', () => {
  it('keeps the backfilled default org intact', async () => {
    const t = makeTestApp({ USER_IDENTITY_SIGNING_KEY: SIGNING_KEY });
    const row = t.db
      .prepare('SELECT id, slug, kind FROM organizations WHERE id = ?')
      .get(DEFAULT_ORG) as { id: string; slug: string; kind: string } | undefined;
    expect(row?.slug).toBe('default');
    expect(row?.kind).toBe('enterprise');
  });
});
