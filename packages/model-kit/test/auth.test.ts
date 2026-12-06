import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPkcePair,
  createSsoClient,
  createUserAuthMiddleware,
  UserAuthError,
  verifyUserToken,
  type UserTokenClaims,
} from '../src/auth.js';

const KEY = 'user-identity-verify-key-0123456789abcdef';
const NOW = Date.now();

function b64(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function signToken(
  secret: string,
  overrides: Partial<UserTokenClaims> = {},
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const iat = Math.floor(NOW / 1000);
  const claims: UserTokenClaims = {
    iss: 'model-hub',
    sub: 'usr_1',
    org_id: 'org_1',
    org_kind: 'personal',
    aud: ['auriga'],
    scope: ['auriga:identity:use'],
    iat,
    exp: iat + 900,
    jti: 'jti-1',
    ...overrides,
  };
  const signingInput = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  const sig = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

function requestWith(token?: string): Request {
  return new Request('https://auriga.local/api/thing', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

describe('verifyUserToken', () => {
  it('accepts a well-formed token', () => {
    const claims = verifyUserToken(KEY, signToken(KEY), NOW);
    expect(claims?.sub).toBe('usr_1');
    expect(claims?.org_id).toBe('org_1');
    expect(claims?.aud).toEqual(['auriga']);
  });

  it('rejects a token signed with another key', () => {
    expect(verifyUserToken(KEY, signToken('a-different-key-0123456789abcdef'), NOW)).toBeNull();
  });

  it('rejects an expired token', () => {
    const expired = signToken(KEY, { exp: Math.floor(NOW / 1000) - 1 });
    expect(verifyUserToken(KEY, expired, NOW)).toBeNull();
  });

  it('rejects the alg=none downgrade', () => {
    const token = signToken(KEY, {}, { alg: 'none', typ: 'JWT' });
    expect(verifyUserToken(KEY, token, NOW)).toBeNull();
  });

  it('rejects a tampered payload', () => {
    const token = signToken(KEY);
    const parts = token.split('.');
    const forged = b64(JSON.stringify({ ...JSON.parse(Buffer.from(parts[1] as string, 'base64url').toString('utf8')), sub: 'usr_attacker' }));
    expect(verifyUserToken(KEY, `${parts[0]}.${forged}.${parts[2]}`, NOW)).toBeNull();
  });

  it('rejects a foreign issuer', () => {
    expect(
      verifyUserToken(KEY, signToken(KEY, { iss: 'someone-else' as never }), NOW),
    ).toBeNull();
  });

  it('rejects structural garbage', () => {
    expect(verifyUserToken(KEY, 'not.a.jwt', NOW)).toBeNull();
    expect(verifyUserToken(KEY, 'onlyonepart', NOW)).toBeNull();
  });
});

describe('createUserAuthMiddleware', () => {
  const guard = createUserAuthMiddleware({ verifyKey: KEY, selfSlug: 'auriga' });

  it('denies a request with no token', () => {
    const decision = guard(requestWith());
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.code).toBe('unauthorized');
    }
  });

  it('allows a token issued for this product', () => {
    const decision = guard(requestWith(signToken(KEY)));
    expect(decision.ok).toBe(true);
    if (decision.ok) expect(decision.claims.sub).toBe('usr_1');
  });

  it('refuses a valid token minted for another product', () => {
    const decision = guard(requestWith(signToken(KEY, { aud: ['zeus'] })));
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(403);
      expect(decision.code).toBe('wrong_audience');
    }
  });

  it('refuses an expired token', () => {
    const expired = signToken(KEY, { exp: Math.floor(NOW / 1000) - 1 });
    const decision = guard(requestWith(expired));
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.code).toBe('invalid_token');
  });

  it('enforces a required scope when asked', () => {
    const scoped = createUserAuthMiddleware({
      verifyKey: KEY,
      selfSlug: 'auriga',
      requiredScope: 'auriga:identity:use',
    });
    expect(scoped(requestWith(signToken(KEY))).ok).toBe(true);

    const missing = scoped(requestWith(signToken(KEY, { scope: ['other:identity:use'] })));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.status).toBe(403);
      expect(missing.code).toBe('insufficient_scope');
    }
  });

  it('tolerates clock skew when configured', () => {
    const skewed = createUserAuthMiddleware({
      verifyKey: KEY,
      selfSlug: 'auriga',
      clockSkewSeconds: 60,
    });
    const justExpired = signToken(KEY, { exp: Math.floor(NOW / 1000) - 30 });
    expect(skewed(requestWith(justExpired)).ok).toBe(true);
  });

  it('accepts a custom token extractor', () => {
    const cookieGuard = createUserAuthMiddleware({
      verifyKey: KEY,
      selfSlug: 'auriga',
      extractToken: (req) => req.headers.get('X-Session'),
    });
    const req = new Request('https://auriga.local/api', {
      headers: { 'X-Session': signToken(KEY) },
    });
    expect(cookieGuard(req).ok).toBe(true);
  });
});

describe('createPkcePair', () => {
  it('derives an S256 challenge from the verifier', () => {
    const pair = createPkcePair();
    const expected = createHash('sha256').update(pair.verifier).digest('base64url');
    expect(pair.challenge).toBe(expected);
  });

  it('never reuses a verifier', () => {
    expect(createPkcePair().verifier).not.toBe(createPkcePair().verifier);
  });
});

describe('createSsoClient', () => {
  function clientWith(impl: (url: string, init?: RequestInit) => Response) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      return impl(String(url), init);
    }) as unknown as typeof fetch;
    const client = createSsoClient({
      hubUrl: 'http://127.0.0.1:8791/',
      projectToken: 'mh_project_token',
      selfSlug: 'auriga',
      redirectUri: 'http://127.0.0.1:5000/callback',
      fetch: fetchImpl,
    });
    return { client, calls };
  }

  it('builds an authorize url with PKCE', () => {
    const { client } = clientWith(() => new Response('', { status: 302 }));
    const pair = createPkcePair();
    const url = new URL(client.authorizeUrl('state-123', { codeChallenge: pair.challenge }));
    expect(url.pathname).toBe('/auth/authorize');
    expect(url.searchParams.get('client_id')).toBe('auriga');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5000/callback');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('code_challenge')).toBe(pair.challenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('exchanges a code with the project token as client secret', async () => {
    const { client, calls } = clientWith(
      () =>
        new Response(
          JSON.stringify({
            access_token: 'at',
            refresh_token: 'rt',
            expires_in: 900,
            user: { id: 'usr_1', email: 'a@b.co', kind: 'personal', display_name: null },
            org: { id: 'org_1', slug: 'personal-1', kind: 'personal', display_name: null },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const tokens = await client.exchangeCode('the-code', 'the-verifier');
    expect(tokens.accessToken).toBe('at');
    expect(tokens.refreshToken).toBe('rt');
    expect(tokens.expiresIn).toBe(900);

    const call = calls[0];
    expect(call?.url).toBe('http://127.0.0.1:8791/pub/v1/auth/token');
    expect((call?.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer mh_project_token',
    );
    expect(JSON.parse(String(call?.init?.body))).toEqual({
      code: 'the-code',
      redirect_uri: 'http://127.0.0.1:5000/callback',
      code_verifier: 'the-verifier',
    });
  });

  it('surfaces the hub error code on a failed exchange', async () => {
    const { client } = clientWith(
      () =>
        new Response(JSON.stringify({ error: { code: 'invalid_grant' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    await expect(client.exchangeCode('bad')).rejects.toMatchObject({
      name: 'UserAuthError',
      code: 'invalid_grant',
      status: 400,
    });
  });

  it('refreshes and rotates the refresh token', async () => {
    const { client, calls } = clientWith(
      () =>
        new Response(
          JSON.stringify({
            access_token: 'at2',
            refresh_token: 'rt2',
            expires_in: 900,
            user: { id: 'usr_1', email: 'a@b.co', kind: 'personal', display_name: null },
            org: { id: 'org_1', slug: 'personal-1', kind: 'personal', display_name: null },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const tokens = await client.refresh('rt');
    expect(tokens.refreshToken).toBe('rt2');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ refresh_token: 'rt' });
  });

  it('logs out and accepts a 204 with no body', async () => {
    const { client } = clientWith(() => new Response(null, { status: 204 }));
    await expect(client.logout('rt')).resolves.toBeUndefined();
  });

  it('reads whoami with the access token', async () => {
    const { client, calls } = clientWith(
      () =>
        new Response(
          JSON.stringify({
            user: { id: 'usr_1', email: 'a@b.co', kind: 'personal', display_name: null },
            org: { id: 'org_1', slug: 'personal-1', kind: 'personal', display_name: null },
            memberships: [{ org_id: 'org_1', org_slug: 'personal-1', role: 'owner' }],
            aud: ['auriga'],
            scope: ['auriga:identity:use'],
            expires_at: new Date(NOW + 900_000).toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const who = await client.whoami('at');
    expect(who.user.id).toBe('usr_1');
    expect(who.memberships[0]?.role).toBe('owner');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer at');
  });

  it('throws UserAuthError on an unexpected logout status', async () => {
    const { client } = clientWith(() => new Response('{}', { status: 500 }));
    await expect(client.logout('rt')).rejects.toBeInstanceOf(UserAuthError);
  });
});
