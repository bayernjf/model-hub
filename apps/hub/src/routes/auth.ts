import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import {
  clearCentralCookie,
  createCentralCookieValue,
  parseCentralCookie,
  parseCentralCookieValue,
  setCentralCookie,
} from '../auth/central-session.js';
import { isRedirectUriAllowed } from '../auth/redirect-uri.js';
import { clientIp, isHttps } from '../auth/request.js';
import { writeAudit } from '../audit.js';
import type { HubConfig } from '../config.js';
import { hashPassword, verifyPassword } from '../crypto/password.js';
import {
  USER_TOKEN_TTL_SECONDS,
  signUserToken,
  verifyUserToken,
} from '../crypto/user-token.js';
import { PersistentLoginLimiter } from '../login-limiter.js';
import { SlidingWindowRateLimiter } from '../rate-limit.js';
import {
  EmailTakenError,
  OrgSlugTakenError,
  generateOpaqueToken,
  type IdentityRepository,
  type OrgView,
  type UserKind,
  type UserView,
} from '../repositories/identity.js';
import type { ProjectRepository } from '../repositories/projects.js';

// Unified identity endpoints. Contract: docs/20-unified-identity.md §5.
//
// Division of labour: this file issues and verifies *identity* only. What a
// user may do inside a product is the product's own authorization, so the
// scope minted here says nothing beyond "this token may act as this user
// against this product".

export interface AuthDeps {
  config: HubConfig;
  db: DatabaseSync;
  identityRepo: IdentityRepository;
  projectRepo: ProjectRepository;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const AUTH_CODE_TTL_MS = 60_000;

function bearerToken(c: Context): string | null {
  const auth = c.req.header('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim();
}

function scopeFor(slugs: readonly string[]): string[] {
  return slugs.map((slug) => `${slug}:identity:use`);
}

function publicUser(user: UserView) {
  return {
    id: user.id,
    email: user.email,
    kind: user.kind,
    display_name: user.display_name,
  };
}

function publicOrg(org: OrgView) {
  return {
    id: org.id,
    slug: org.slug,
    kind: org.kind,
    display_name: org.display_name,
  };
}

function verifyPkce(challenge: string, verifier: string): boolean {
  const computed = createHash('sha256').update(verifier).digest('base64url');
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

function slugify(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || `org-${randomBytes(4).toString('hex')}`;
}

export function authRoutes(deps: AuthDeps): Hono {
  const { config, db, identityRepo, projectRepo } = deps;
  const routes = new Hono();

  // §5.4 rate limits.
  const loginLimiter = new PersistentLoginLimiter(db, 5, 15 * 60_000);
  const registerLimiter = new SlidingWindowRateLimiter(10, 3_600_000);
  const authorizeLimiter = new SlidingWindowRateLimiter(120, 3_600_000);
  const refreshLimiter = new SlidingWindowRateLimiter(60, 3_600_000);

  const signingKey = config.userIdentitySigningKey;

  function unavailable(c: Context) {
    return c.json(
      {
        error: {
          code: 'service_unavailable',
          message: 'user identity signing is not configured',
        },
      },
      503,
    );
  }

  // Mint an access token plus a fresh session (refresh token). The caller
  // decides whether to also set the central cookie — /pub/v1/auth/token runs
  // on a product's server or CLI, where a browser cookie means nothing.
  function issueSession(input: {
    user: UserView;
    org: OrgView;
    clientId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
  }) {
    const aud = identityRepo.listAllowedProjectSlugs(input.org.id);
    const { token } = signUserToken(signingKey as string, {
      sub: input.user.id,
      org_id: input.org.id,
      org_kind: input.org.kind,
      aud,
      scope: scopeFor(aud),
    });
    const refreshToken = generateOpaqueToken();
    const session = identityRepo.createSession({
      user_id: input.user.id,
      org_id: input.org.id,
      refresh_token: refreshToken,
      client_id: input.clientId ?? null,
      ip: input.ip ?? null,
      user_agent: input.userAgent ?? null,
      ttl_ms: REFRESH_TTL_MS,
    });
    return {
      sessionId: session.id,
      body: {
        access_token: token,
        refresh_token: refreshToken,
        expires_in: USER_TOKEN_TTL_SECONDS,
        user: publicUser(input.user),
        org: publicOrg(input.org),
      },
    };
  }

  // Resolve the browser's central session, if any. Returns null for a missing,
  // forged, revoked or expired cookie — all of which mean "not logged in".
  function resolveCentralSession(c: Context): {
    user: UserView;
    org: OrgView;
    sessionId: string;
  } | null {
    const raw = parseCentralCookie(c.req.header('Cookie'));
    if (!raw) return null;
    const sessionId = parseCentralCookieValue(raw, config.sessionKey);
    if (!sessionId) return null;
    const session = identityRepo.findSessionById(sessionId);
    if (!session) return null;
    if (session.revoked_at !== null) return null;
    if (new Date(session.expires_at).getTime() <= Date.now()) return null;

    const user = identityRepo.findUserById(session.user_id);
    const org = identityRepo.findOrgById(session.org_id);
    if (!user || user.status !== 'active' || !org || !org.enabled) return null;
    return { user, org, sessionId };
  }

  /** True when the caller is a browser navigation rather than a script. */
  function prefersHtml(c: Context): boolean {
    return (c.req.header('Accept') ?? '').includes('text/html');
  }

  // ---- POST /pub/v1/auth/register ------------------------------------

  routes.post('/pub/v1/auth/register', async (c) => {
    if (!signingKey) return unavailable(c);
    const ip = clientIp(c);
    if (!registerLimiter.allow(ip)) {
      return c.json({ error: { code: 'rate_limited' } }, 429);
    }

    const body = (await c.req.json().catch(() => null)) as {
      email?: unknown;
      password?: unknown;
      kind?: unknown;
      display_name?: unknown;
      org_name?: unknown;
    } | null;

    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const kind: UserKind =
      body?.kind === 'enterprise' ? 'enterprise' : 'personal';
    const displayName =
      typeof body?.display_name === 'string' && body.display_name.trim() !== ''
        ? body.display_name.trim()
        : null;
    const orgName =
      typeof body?.org_name === 'string' && body.org_name.trim() !== ''
        ? body.org_name.trim()
        : null;

    if (!EMAIL_RE.test(email) || email.length > 254) {
      return c.json(
        { error: { code: 'validation_error', message: 'invalid email' } },
        400,
      );
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: `password must be at least ${MIN_PASSWORD_LENGTH} characters`,
          },
        },
        400,
      );
    }
    if (kind === 'enterprise' && !orgName) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: 'org_name is required for enterprise registration',
          },
        },
        400,
      );
    }

    const passwordHash = await hashPassword(password);
    const slugBase =
      kind === 'enterprise' ? slugify(orgName as string) : `personal-${randomBytes(4).toString('hex')}`;

    let user: UserView;
    let org: OrgView;
    db.exec('BEGIN');
    try {
      user = identityRepo.createUser({
        email,
        password_hash: passwordHash,
        kind,
        display_name: displayName,
      });
      org = identityRepo.createOrg({
        slug: slugBase,
        kind,
        display_name: orgName ?? displayName,
      });
      identityRepo.createMembership(user.id, org.id, 'owner');

      // §8 default: a personal user may use every product straight away; an
      // enterprise org waits for the owner to grant products explicitly.
      if (kind === 'personal') {
        for (const projectId of identityRepo.listEnabledProjectIds()) {
          identityRepo.setProductAccess(org.id, projectId, true);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      if (err instanceof EmailTakenError) {
        return c.json({ error: { code: 'email_taken' } }, 409);
      }
      if (err instanceof OrgSlugTakenError) {
        return c.json({ error: { code: 'org_slug_taken' } }, 409);
      }
      throw err;
    }

    const issued = issueSession({
      user,
      org,
      clientId: null,
      ip,
      userAgent: c.req.header('User-Agent') ?? null,
    });
    writeAudit(db, {
      actor: user.id,
      action: 'user.register',
      targetType: 'user',
      targetId: user.id,
      result: 'success',
      detail: `kind=${kind} org=${org.slug}`,
      ip,
    });

    c.header(
      'Set-Cookie',
      setCentralCookie(
        createCentralCookieValue(issued.sessionId, config.sessionKey),
        isHttps(c),
      ),
    );
    return c.json(issued.body, 201);
  });

  // ---- POST /pub/v1/auth/login ---------------------------------------

  routes.post('/pub/v1/auth/login', async (c) => {
    if (!signingKey) return unavailable(c);
    const ip = clientIp(c);
    const body = (await c.req.json().catch(() => null)) as {
      email?: unknown;
      password?: unknown;
    } | null;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    const limiterKey = `${ip}|${email.toLowerCase()}`;
    if (loginLimiter.remaining(limiterKey) <= 0) {
      writeAudit(db, {
        actor: email || 'unknown',
        action: 'user.login',
        targetType: 'session',
        result: 'denied',
        detail: 'rate_limited',
        ip,
      });
      return c.json({ error: { code: 'rate_limited' } }, 429);
    }

    const found = identityRepo.findUserByEmail(email);
    const ok = found ? await verifyPassword(password, found.password_hash) : false;
    if (!found || !ok) {
      loginLimiter.allow(limiterKey);
      writeAudit(db, {
        actor: email || 'unknown',
        action: 'user.login',
        targetType: 'session',
        result: 'failure',
        ip,
      });
      return c.json({ error: { code: 'invalid_credentials' } }, 401);
    }
    if (found.status !== 'active') {
      writeAudit(db, {
        actor: found.id,
        action: 'user.login',
        targetType: 'session',
        result: 'denied',
        detail: 'user_disabled',
        ip,
      });
      return c.json({ error: { code: 'account_disabled' } }, 403);
    }

    // Stage 1 keeps one org per user; the first membership is the active one.
    const memberships = identityRepo.listMembershipsByUser(found.id);
    const org = memberships
      .map((m) => identityRepo.findOrgById(m.org_id))
      .find((o): o is OrgView => o !== null && o.enabled);
    if (!org) {
      return c.json({ error: { code: 'no_active_org' } }, 403);
    }

    loginLimiter.clear(limiterKey);
    const user = identityRepo.findUserById(found.id) as UserView;
    const issued = issueSession({
      user,
      org,
      clientId: null,
      ip,
      userAgent: c.req.header('User-Agent') ?? null,
    });
    writeAudit(db, {
      actor: user.id,
      action: 'user.login',
      targetType: 'session',
      targetId: issued.sessionId,
      result: 'success',
      ip,
    });

    c.header(
      'Set-Cookie',
      setCentralCookie(
        createCentralCookieValue(issued.sessionId, config.sessionKey),
        isHttps(c),
      ),
    );
    return c.json(issued.body, 200);
  });

  // ---- GET /auth/authorize ------------------------------------------

  // Browser-facing leg of SSO. The product sends the user's browser here; if a
  // central session exists the hub redirects straight back with a code.
  //
  // When there is no central session the hub does NOT render a login page —
  // login UI belongs to each product (§7.3). It redirects back with
  // error=login_required and the product shows its own login screen, then
  // retries. The redirect target is already allow-listed, so this cannot be
  // used as an open redirect.
  routes.get('/auth/authorize', (c) => {
    if (!signingKey) return unavailable(c);
    const ip = clientIp(c);
    if (!authorizeLimiter.allow(ip)) {
      return c.json({ error: { code: 'rate_limited' } }, 429);
    }

    const clientId = c.req.query('client_id') ?? '';
    const redirectUri = c.req.query('redirect_uri') ?? '';
    const state = c.req.query('state') ?? '';
    const codeChallenge = c.req.query('code_challenge') ?? null;
    const challengeMethod = c.req.query('code_challenge_method') ?? null;

    if (clientId === '' || redirectUri === '' || state === '') {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: 'client_id, redirect_uri and state are required',
          },
        },
        400,
      );
    }

    const client = identityRepo.findOAuthClient(clientId);
    if (!client || !client.enabled) {
      return c.json({ error: { code: 'unknown_client' } }, 400);
    }
    if (!isRedirectUriAllowed(client.allowed_redirect_uris, redirectUri)) {
      return c.json({ error: { code: 'invalid_redirect_uri' } }, 400);
    }
    if (codeChallenge !== null && challengeMethod !== 'S256') {
      return c.json(
        {
          error: {
            code: 'invalid_request',
            message: 'code_challenge_method must be S256',
          },
        },
        400,
      );
    }

    const redirectWith = (params: Record<string, string>) => {
      const target = new URL(redirectUri);
      for (const [key, value] of Object.entries(params)) {
        target.searchParams.set(key, value);
      }
      return c.redirect(target.toString(), 302);
    };

    const central = resolveCentralSession(c);
    if (!central) {
      // A browser reaching this route is mid-SSO and has nowhere else to sign
      // in: the product may be a CLI with no login form of its own. Hand it to
      // the IdP sign-in page, remembering this exact request as the return
      // target so the flow resumes once a central session exists.
      //
      // Non-browser callers keep the machine-readable error rather than an
      // HTML detour — a fetch() has no page to render.
      if (prefersHtml(c)) {
        const url = new URL(c.req.url);
        const returnTo = `${url.pathname}${url.search}`;
        return c.redirect(`/signin?return_to=${encodeURIComponent(returnTo)}`, 302);
      }
      return redirectWith({ error: 'login_required', state });
    }
    if (!identityRepo.isProductAllowed(central.org.id, client.id)) {
      return redirectWith({ error: 'access_denied', state });
    }

    const code = generateOpaqueToken(32);
    identityRepo.createAuthCode({
      code,
      client_id: client.slug,
      user_id: central.user.id,
      org_id: central.org.id,
      redirect_uri: redirectUri,
      scope: scopeFor([client.slug]),
      code_challenge: codeChallenge,
      ttl_ms: AUTH_CODE_TTL_MS,
    });

    return redirectWith({ code, state });
  });

  // ---- POST /pub/v1/auth/token --------------------------------------

  // The product (or CLI) exchanges the code for tokens. The project token is
  // the client secret, so only the registered product can redeem its own code.
  routes.post('/pub/v1/auth/token', async (c) => {
    if (!signingKey) return unavailable(c);
    const token = bearerToken(c);
    if (!token) return c.json({ error: { code: 'unauthorized' } }, 401);
    const auth = projectRepo.authenticateToken(token);
    if (!auth) return c.json({ error: { code: 'unauthorized' } }, 401);

    const body = (await c.req.json().catch(() => null)) as {
      code?: unknown;
      redirect_uri?: unknown;
      code_verifier?: unknown;
    } | null;
    const code = typeof body?.code === 'string' ? body.code : '';
    const redirectUri =
      typeof body?.redirect_uri === 'string' ? body.redirect_uri : '';
    const codeVerifier =
      typeof body?.code_verifier === 'string' ? body.code_verifier : null;

    if (code === '' || redirectUri === '') {
      return c.json(
        {
          error: {
            code: 'invalid_request',
            message: 'code and redirect_uri are required',
          },
        },
        400,
      );
    }

    const consumed = identityRepo.consumeAuthCode(code);
    if (!consumed) {
      // The code is gone: expired, unknown, or already used. A replay means it
      // leaked, so drop every session of that user rather than only failing
      // this one request (§6.2).
      const owner = identityRepo.findAuthCodeOwner(code);
      if (owner) {
        const revoked = identityRepo.revokeAllSessionsForUser(owner);
        if (revoked > 0) {
          writeAudit(db, {
            actor: owner,
            action: 'auth_code.replay',
            targetType: 'user',
            targetId: owner,
            result: 'denied',
            detail: `revoked ${revoked} session(s)`,
            ip: clientIp(c),
          });
        }
      }
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }

    if (consumed.client_id !== auth.project.slug) {
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }
    if (consumed.redirect_uri !== redirectUri) {
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }
    if (consumed.code_challenge !== null) {
      if (!codeVerifier || !verifyPkce(consumed.code_challenge, codeVerifier)) {
        return c.json({ error: { code: 'invalid_grant' } }, 400);
      }
    }

    const user = identityRepo.findUserById(consumed.user_id);
    const org = identityRepo.findOrgById(consumed.org_id);
    if (!user || user.status !== 'active' || !org || !org.enabled) {
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }
    if (!identityRepo.isProductAllowed(org.id, auth.project.id)) {
      return c.json({ error: { code: 'access_denied' } }, 403);
    }

    const issued = issueSession({
      user,
      org,
      clientId: auth.project.slug,
      ip: clientIp(c),
      userAgent: c.req.header('User-Agent') ?? null,
    });
    writeAudit(db, {
      actor: user.id,
      action: 'user.login',
      targetType: 'session',
      targetId: issued.sessionId,
      result: 'success',
      detail: `client=${auth.project.slug}`,
      ip: clientIp(c),
    });
    return c.json(issued.body, 200);
  });

  // ---- POST /pub/v1/auth/refresh ------------------------------------

  routes.post('/pub/v1/auth/refresh', async (c) => {
    if (!signingKey) return unavailable(c);
    const body = (await c.req.json().catch(() => null)) as {
      refresh_token?: unknown;
    } | null;
    const refreshToken =
      typeof body?.refresh_token === 'string' ? body.refresh_token : '';
    if (refreshToken === '') {
      return c.json({ error: { code: 'invalid_request' } }, 400);
    }

    const session = identityRepo.findActiveSessionByRefresh(refreshToken);
    if (!session) {
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }
    if (!refreshLimiter.allow(session.id)) {
      return c.json({ error: { code: 'rate_limited' } }, 429);
    }

    const user = identityRepo.findUserById(session.user_id);
    const org = identityRepo.findOrgById(session.org_id);
    if (!user || user.status !== 'active' || !org || !org.enabled) {
      identityRepo.revokeSession(session.id);
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }

    // Rotate: the presented refresh token is replaced, so a captured token is
    // usable at most once before the legitimate client rotates past it.
    const nextRefresh = generateOpaqueToken();
    if (!identityRepo.rotateRefreshToken(session.id, nextRefresh)) {
      return c.json({ error: { code: 'invalid_grant' } }, 400);
    }

    const aud = identityRepo.listAllowedProjectSlugs(org.id);
    const { token } = signUserToken(signingKey, {
      sub: user.id,
      org_id: org.id,
      org_kind: org.kind,
      aud,
      scope: scopeFor(aud),
    });

    return c.json(
      {
        access_token: token,
        refresh_token: nextRefresh,
        expires_in: USER_TOKEN_TTL_SECONDS,
        user: publicUser(user),
        org: publicOrg(org),
      },
      200,
    );
  });

  // ---- POST /pub/v1/auth/logout -------------------------------------

  routes.post('/pub/v1/auth/logout', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      refresh_token?: unknown;
    } | null;
    const refreshToken =
      typeof body?.refresh_token === 'string' ? body.refresh_token : '';

    if (refreshToken !== '') {
      const session = identityRepo.findActiveSessionByRefresh(refreshToken);
      if (session) {
        identityRepo.revokeSession(session.id);
        writeAudit(db, {
          actor: session.user_id,
          action: 'user.logout',
          targetType: 'session',
          targetId: session.id,
          result: 'success',
          ip: clientIp(c),
        });
      }
    }

    // Always clear the browser cookie, even when the token was unknown — the
    // caller asked to be logged out and must not be left with a live cookie.
    c.header('Set-Cookie', clearCentralCookie(isHttps(c)));
    return c.body(null, 204);
  });

  // ---- GET /pub/v1/whoami -------------------------------------------

  routes.get('/pub/v1/whoami', (c) => {
    if (!signingKey) return unavailable(c);
    const token = bearerToken(c);
    if (!token) return c.json({ error: { code: 'unauthorized' } }, 401);
    const claims = verifyUserToken(signingKey, token);
    if (!claims) return c.json({ error: { code: 'unauthorized' } }, 401);

    const user = identityRepo.findUserById(claims.sub);
    const org = identityRepo.findOrgById(claims.org_id);
    if (!user || user.status !== 'active' || !org || !org.enabled) {
      return c.json({ error: { code: 'unauthorized' } }, 401);
    }

    const memberships = identityRepo.listMembershipsByUser(user.id).map((m) => {
      const memberOrg = identityRepo.findOrgById(m.org_id);
      return {
        org_id: m.org_id,
        org_slug: memberOrg?.slug ?? null,
        role: m.role,
      };
    });

    return c.json({
      user: publicUser(user),
      org: publicOrg(org),
      memberships,
      aud: claims.aud,
      scope: claims.scope,
      expires_at: new Date(claims.exp * 1000).toISOString(),
    });
  });

  // ---- PATCH /pub/v1/auth/password ----------------------------------

  routes.patch('/pub/v1/auth/password', async (c) => {
    if (!signingKey) return unavailable(c);
    const token = bearerToken(c);
    if (!token) return c.json({ error: { code: 'unauthorized' } }, 401);
    const claims = verifyUserToken(signingKey, token);
    if (!claims) return c.json({ error: { code: 'unauthorized' } }, 401);

    const body = (await c.req.json().catch(() => null)) as {
      old_password?: unknown;
      new_password?: unknown;
    } | null;
    const oldPassword =
      typeof body?.old_password === 'string' ? body.old_password : '';
    const newPassword =
      typeof body?.new_password === 'string' ? body.new_password : '';

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            message: `password must be at least ${MIN_PASSWORD_LENGTH} characters`,
          },
        },
        400,
      );
    }

    const found = identityRepo.findUserByEmail(
      (identityRepo.findUserById(claims.sub) as UserView).email,
    );
    if (!found || !(await verifyPassword(oldPassword, found.password_hash))) {
      return c.json({ error: { code: 'invalid_credentials' } }, 401);
    }

    identityRepo.setPasswordHash(found.id, await hashPassword(newPassword));
    // A password change must not leave old sessions alive: whoever held the
    // old password loses access immediately.
    const revoked = identityRepo.revokeAllSessionsForUser(found.id);
    writeAudit(db, {
      actor: found.id,
      action: 'user.password_change',
      targetType: 'user',
      targetId: found.id,
      result: 'success',
      detail: `revoked ${revoked} session(s)`,
      ip: clientIp(c),
    });

    c.header('Set-Cookie', clearCentralCookie(isHttps(c)));
    return c.body(null, 204);
  });

  return routes;
}
