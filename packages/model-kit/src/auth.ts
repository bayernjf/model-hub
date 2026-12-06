import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Project-side client for hub's unified identity (docs/20-unified-identity.md
// §7.1). Everything here runs inside the product: access tokens are verified
// locally against the shared key, so a hub outage never locks users out of a
// product that is otherwise healthy.
//
// Authorization is deliberately NOT here. These helpers establish *who* the
// caller is; what that user may do is the product's own RBAC.

export interface UserTokenClaims {
  iss: 'model-hub';
  sub: string;
  org_id: string;
  org_kind: 'personal' | 'enterprise';
  aud: string[];
  scope: string[];
  iat: number;
  exp: number;
  jti: string;
}

export interface IdentityUser {
  id: string;
  email: string;
  kind: 'personal' | 'enterprise';
  display_name: string | null;
}

export interface IdentityOrg {
  id: string;
  slug: string;
  kind: 'personal' | 'enterprise';
  display_name: string | null;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: IdentityUser;
  org: IdentityOrg;
}

export interface Whoami {
  user: IdentityUser;
  org: IdentityOrg;
  memberships: { org_id: string; org_slug: string | null; role: string }[];
  aud: string[];
  scope: string[];
  expires_at: string;
}

export class UserAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 401,
  ) {
    super(message);
    this.name = 'UserAuthError';
  }
}

function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

/**
 * Verify a hub-issued user access token (HS256).
 *
 * Checks signature, algorithm, issuer and expiry. Audience and scope are NOT
 * checked here because they depend on which product is asking — use
 * `createUserAuthMiddleware` for that, or check `claims.aud` yourself.
 *
 * Returns null rather than throwing: an unverifiable token is a routine
 * outcome, not an exceptional one.
 */
export function verifyUserToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): UserTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const headerPart = parts[0];
  const payloadPart = parts[1];
  const signaturePart = parts[2];
  if (!headerPart || !payloadPart || !signaturePart) return null;

  const signingInput = `${headerPart}.${payloadPart}`;
  const expected = createHmac('sha256', secret).update(signingInput).digest();
  let actual: Buffer;
  try {
    actual = fromBase64url(signaturePart);
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const header = JSON.parse(fromBase64url(headerPart).toString('utf8')) as {
      alg?: unknown;
    };
    // Reject anything but HS256 explicitly: accepting the header's own `alg`
    // is how "alg": "none" downgrades happen.
    if (header.alg !== 'HS256') return null;

    const claims = JSON.parse(
      fromBase64url(payloadPart).toString('utf8'),
    ) as UserTokenClaims;
    if (claims.iss !== 'model-hub') return null;
    if (typeof claims.sub !== 'string' || claims.sub === '') return null;
    if (typeof claims.org_id !== 'string' || claims.org_id === '') return null;
    if (claims.org_kind !== 'personal' && claims.org_kind !== 'enterprise') {
      return null;
    }
    if (!Array.isArray(claims.aud) || !Array.isArray(claims.scope)) return null;
    if (typeof claims.exp !== 'number') return null;
    if (claims.exp <= Math.floor(now / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export type AuthDecision =
  | { ok: true; claims: UserTokenClaims }
  | { ok: false; status: number; code: string; message: string };

export interface UserAuthMiddlewareOptions {
  /** USER_IDENTITY_VERIFY_KEY — same value the hub signs with. */
  verifyKey: string;
  /** This product's project slug; must appear in the token's `aud`. */
  selfSlug: string;
  /** Optional scope guard, e.g. `auriga:identity:use`. */
  requiredScope?: string;
  /** Clock skew tolerated on `exp`, in seconds. Default 0. */
  clockSkewSeconds?: number;  /** Extract the token from a request. Default: `Authorization: Bearer <token>`. */
  extractToken?: (request: Request) => string | null;
}

function bearerFromRequest(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  const token = auth.slice('Bearer '.length).trim();
  return token === '' ? null : token;
}

/**
 * Framework-agnostic guard: maps a Request to an allow/deny decision.
 *
 * The kit depends on no web framework, so this is a plain function over the
 * web-standard Request. Wire it into Hono, Express or a CLI however you like —
 * a Hono adapter is a three-line wrapper:
 *
 *   const guard = createUserAuthMiddleware({ verifyKey, selfSlug: 'auriga' });
 *   app.use('*', async (c, next) => {
 *     const decision = await guard(c.req.raw);
 *     if (!decision.ok) return c.json({ error: decision.code }, decision.status);
 *     c.set('user', decision.claims);
 *     await next();
 *   });
 */
export function createUserAuthMiddleware(
  opts: UserAuthMiddlewareOptions,
): (request: Request) => AuthDecision {
  const extract = opts.extractToken ?? bearerFromRequest;
  const skewMs = (opts.clockSkewSeconds ?? 0) * 1000;

  return (request: Request): AuthDecision => {
    const token = extract(request);
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: 'unauthorized',
        message: 'missing bearer token',
      };
    }

    // Evaluate expiry against an earlier "now" so a product clock running ahead
    // of the hub's does not reject tokens that are still valid there.
    const claims = verifyUserToken(opts.verifyKey, token, Date.now() - skewMs);
    if (!claims) {
      return {
        ok: false,
        status: 401,
        code: 'invalid_token',
        message: 'token failed verification or has expired',
      };
    }
    // A token minted for another product must not authenticate here, even
    // though its signature is perfectly valid.
    if (!claims.aud.includes(opts.selfSlug)) {
      return {
        ok: false,
        status: 403,
        code: 'wrong_audience',
        message: `token was not issued for '${opts.selfSlug}'`,
      };
    }
    if (opts.requiredScope && !claims.scope.includes(opts.requiredScope)) {
      return {
        ok: false,
        status: 403,
        code: 'insufficient_scope',
        message: `token lacks scope '${opts.requiredScope}'`,
      };
    }

    return { ok: true, claims };
  };
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

/** S256 PKCE pair. Use one per login attempt; never reuse a verifier. */
export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

export interface SsoClientOptions {
  hubUrl: string;
  /** This product's project token — doubles as the OAuth client secret. */
  projectToken: string;
  selfSlug: string;
  redirectUri: string;
  fetch?: typeof fetch;
}

export interface AuthorizeUrlOptions {
  scope?: string[];
  /** PKCE S256 challenge. Strongly recommended; required for native/CLI. */
  codeChallenge?: string;
}

export interface SsoClient {
  authorizeUrl(state: string, opts?: AuthorizeUrlOptions): string;
  exchangeCode(code: string, verifier?: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  logout(refreshToken: string): Promise<void>;
  whoami(accessToken: string): Promise<Whoami>;
}

/**
 * Server-side / CLI-side wrapper around hub's auth endpoints.
 *
 * How the user actually logs in — a web form, a loopback redirect, a device
 * code — is the product's decision. This only covers the protocol.
 */
export function createSsoClient(opts: SsoClientOptions): SsoClient {
  const fetchImpl = opts.fetch ?? fetch;
  const base = opts.hubUrl.replace(/\/+$/, '');

  async function call(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; json: unknown }> {
    const res = await fetchImpl(`${base}${path}`, init);
    const json = res.status === 204 ? null : await res.json().catch(() => null);
    return { status: res.status, json };
  }

  function fail(status: number, json: unknown, fallback: string): never {
    const code =
      json && typeof json === 'object' && 'error' in json
        ? ((json as { error?: { code?: string } }).error?.code ?? fallback)
        : fallback;
    throw new UserAuthError(code, `${fallback} (${status})`, status);
  }

  function toTokenSet(json: unknown): TokenSet {
    const raw = json as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
      user: IdentityUser;
      org: IdentityOrg;
    };
    return {
      accessToken: raw.access_token,
      refreshToken: raw.refresh_token,
      expiresIn: raw.expires_in,
      user: raw.user,
      org: raw.org,
    };
  }

  return {
    authorizeUrl(state: string, urlOpts?: AuthorizeUrlOptions): string {
      const url = new URL(`${base}/auth/authorize`);
      url.searchParams.set('client_id', opts.selfSlug);
      url.searchParams.set('redirect_uri', opts.redirectUri);
      url.searchParams.set('state', state);
      if (urlOpts?.codeChallenge) {
        url.searchParams.set('code_challenge', urlOpts.codeChallenge);
        url.searchParams.set('code_challenge_method', 'S256');
      }
      // The hub mints scope from the product grant; a requested scope is only
      // carried for products that want to see it echoed back.
      if (urlOpts?.scope?.length) {
        url.searchParams.set('scope', urlOpts.scope.join(' '));
      }
      return url.toString();
    },

    async exchangeCode(code: string, verifier?: string): Promise<TokenSet> {
      const { status, json } = await call('/pub/v1/auth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.projectToken}`,
        },
        body: JSON.stringify({
          code,
          redirect_uri: opts.redirectUri,
          ...(verifier ? { code_verifier: verifier } : {}),
        }),
      });
      if (status !== 200) fail(status, json, 'code_exchange_failed');
      return toTokenSet(json);
    },

    async refresh(refreshToken: string): Promise<TokenSet> {
      const { status, json } = await call('/pub/v1/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (status !== 200) fail(status, json, 'refresh_failed');
      return toTokenSet(json);
    },

    async logout(refreshToken: string): Promise<void> {
      const { status, json } = await call('/pub/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (status !== 204) fail(status, json, 'logout_failed');
    },

    async whoami(accessToken: string): Promise<Whoami> {
      const { status, json } = await call('/pub/v1/whoami', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (status !== 200) fail(status, json, 'whoami_failed');
      return json as Whoami;
    },
  };
}
