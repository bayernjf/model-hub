import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseRedirectUriList } from '../auth/redirect-uri.js';
import { newId, nowIso } from '../ids.js';

// Repository for the unified-identity tables created by migrations
// 020_identity_core.sql / 021_identity_session.sql / 022_org_columns.sql.
// See docs/20-unified-identity.md §3.

export type UserKind = 'personal' | 'enterprise';
export type UserStatus = 'active' | 'disabled';
export type OrgKind = 'personal' | 'enterprise';
export type MembershipRole = 'owner' | 'admin' | 'member';

export interface UserView {
  id: string;
  email: string;
  kind: UserKind;
  status: UserStatus;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserWithSecret extends UserView {
  password_hash: string;
}

export interface OrgView {
  id: string;
  slug: string;
  kind: OrgKind;
  display_name: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface MembershipView {
  id: string;
  user_id: string;
  org_id: string;
  role: MembershipRole;
  created_at: string;
}

export interface SessionView {
  id: string;
  user_id: string;
  org_id: string;
  client_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}

export interface AuthCodeRow {
  id: string;
  client_id: string;
  user_id: string;
  org_id: string;
  redirect_uri: string;
  scope: string[];
  code_challenge: string | null;
  expires_at: string;
}

export interface OAuthClient {
  id: string;
  slug: string;
  enabled: boolean;
  org_id: string | null;
  allowed_redirect_uris: string[];
}

export class EmailTakenError extends Error {
  constructor(email: string) {
    super(`email already registered: ${email}`);
    this.name = 'EmailTakenError';
  }
}

export class OrgSlugTakenError extends Error {
  constructor(slug: string) {
    super(`org slug already taken: ${slug}`);
    this.name = 'OrgSlugTakenError';
  }
}

// Emails are the global identity key (§2.1: one registration works in every
// product), so normalise before every read and write — otherwise
// `Michael@x.com` and `michael@x.com` would be two accounts that each believe
// they own the address.
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

interface RawUser {
  id: string;
  email: string;
  password_hash: string;
  kind: string;
  status: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

interface RawOrg {
  id: string;
  slug: string;
  kind: string;
  display_name: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface RawMembership {
  id: string;
  user_id: string;
  org_id: string;
  role: string;
  created_at: string;
}

interface RawSession {
  id: string;
  user_id: string;
  org_id: string;
  client_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}

interface RawAuthCode {
  id: string;
  code_hash: string;
  client_id: string;
  user_id: string;
  org_id: string;
  redirect_uri: string;
  scope: string | null;
  code_challenge: string | null;
  expires_at: string;
  used_at: string | null;
}

function toUserView(row: RawUser): UserView {
  return {
    id: row.id,
    email: row.email,
    kind: row.kind as UserKind,
    status: row.status as UserStatus,
    display_name: row.display_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toOrgView(row: RawOrg): OrgView {
  return {
    id: row.id,
    slug: row.slug,
    kind: row.kind as OrgKind,
    display_name: row.display_name,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toMembershipView(row: RawMembership): MembershipView {
  return {
    id: row.id,
    user_id: row.user_id,
    org_id: row.org_id,
    role: row.role as MembershipRole,
    created_at: row.created_at,
  };
}

function toSessionView(row: RawSession): SessionView {
  return { ...row };
}

function parseScope(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export class IdentityRepository {
  constructor(private readonly db: DatabaseSync) {}

  // ---- users ----------------------------------------------------------

  createUser(input: {
    email: string;
    password_hash: string;
    kind: UserKind;
    display_name?: string | null;
  }): UserView {
    const email = normalizeEmail(input.email);
    const existing = this.db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(email) as { id: string } | undefined;
    if (existing) throw new EmailTakenError(email);

    const id = newId('usr');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO users
           (id, email, password_hash, kind, status, display_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        id,
        email,
        input.password_hash,
        input.kind,
        input.display_name ?? null,
        now,
        now,
      );
    return this.findUserById(id) as UserView;
  }

  findUserById(id: string): UserView | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUser | undefined;
    return row ? toUserView(row) : null;
  }

  findUserByEmail(email: string): UserWithSecret | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(normalizeEmail(email)) as RawUser | undefined;
    return row ? { ...toUserView(row), password_hash: row.password_hash } : null;
  }

  listUsers(): UserView[] {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY created_at DESC')
      .all() as unknown as RawUser[];
    return rows.map(toUserView);
  }

  setPasswordHash(id: string, passwordHash: string): boolean {
    const result = this.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(passwordHash, nowIso(), id);
    return Number(result.changes) > 0;
  }

  setUserStatus(id: string, status: UserStatus): boolean {
    const result = this.db
      .prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, nowIso(), id);
    return Number(result.changes) > 0;
  }

  // ---- organizations --------------------------------------------------

  createOrg(input: {
    slug: string;
    kind: OrgKind;
    display_name?: string | null;
  }): OrgView {
    const existing = this.db
      .prepare('SELECT id FROM organizations WHERE slug = ?')
      .get(input.slug) as { id: string } | undefined;
    if (existing) throw new OrgSlugTakenError(input.slug);

    const id = newId('org');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO organizations
           (id, slug, kind, display_name, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, input.slug, input.kind, input.display_name ?? null, now, now);
    return this.findOrgById(id) as OrgView;
  }

  findOrgById(id: string): OrgView | null {
    const row = this.db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .get(id) as RawOrg | undefined;
    return row ? toOrgView(row) : null;
  }

  findOrgBySlug(slug: string): OrgView | null {
    const row = this.db
      .prepare('SELECT * FROM organizations WHERE slug = ?')
      .get(slug) as RawOrg | undefined;
    return row ? toOrgView(row) : null;
  }

  listOrgs(): OrgView[] {
    const rows = this.db
      .prepare('SELECT * FROM organizations ORDER BY created_at DESC')
      .all() as unknown as RawOrg[];
    return rows.map(toOrgView);
  }

  // ---- memberships ----------------------------------------------------

  createMembership(
    userId: string,
    orgId: string,
    role: MembershipRole = 'member',
  ): MembershipView {
    const id = newId('mem');
    this.db
      .prepare(
        `INSERT INTO memberships (id, user_id, org_id, role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, userId, orgId, role, nowIso());
    const row = this.db
      .prepare('SELECT * FROM memberships WHERE id = ?')
      .get(id) as unknown as RawMembership;
    return toMembershipView(row);
  }

  listMembershipsByUser(userId: string): MembershipView[] {
    const rows = this.db
      .prepare('SELECT * FROM memberships WHERE user_id = ? ORDER BY created_at')
      .all(userId) as unknown as RawMembership[];
    return rows.map(toMembershipView);
  }

  listMembersByOrg(orgId: string): MembershipView[] {
    const rows = this.db
      .prepare('SELECT * FROM memberships WHERE org_id = ? ORDER BY created_at')
      .all(orgId) as unknown as RawMembership[];
    return rows.map(toMembershipView);
  }

  findMembership(userId: string, orgId: string): MembershipView | null {
    const row = this.db
      .prepare('SELECT * FROM memberships WHERE user_id = ? AND org_id = ?')
      .get(userId, orgId) as RawMembership | undefined;
    return row ? toMembershipView(row) : null;
  }

  // ---- sessions -------------------------------------------------------

  createSession(input: {
    user_id: string;
    org_id: string;
    refresh_token: string;
    client_id?: string | null;
    ip?: string | null;
    user_agent?: string | null;
    ttl_ms?: number;
  }): SessionView {
    const id = newId('ses');
    const now = Date.now();
    const expiresAt = new Date(now + (input.ttl_ms ?? 30 * 24 * 3600_000)).toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions
           (id, user_id, org_id, refresh_hash, client_id, ip, user_agent,
            created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.user_id,
        input.org_id,
        hashToken(input.refresh_token),
        input.client_id ?? null,
        input.ip ?? null,
        input.user_agent ?? null,
        new Date(now).toISOString(),
        new Date(now).toISOString(),
        expiresAt,
      );
    return this.findSessionById(id) as SessionView;
  }

  findSessionById(id: string): SessionView | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as RawSession | undefined;
    return row ? toSessionView(row) : null;
  }

  // Returns the session only when it is usable: not revoked and not expired.
  // Revocation has to be checked here rather than at logout time, otherwise a
  // stolen refresh token outlives the logout that was meant to kill it.
  findActiveSessionByRefresh(refreshToken: string): SessionView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .get(hashToken(refreshToken), nowIso()) as RawSession | undefined;
    return row ? toSessionView(row) : null;
  }

  rotateRefreshToken(id: string, newRefreshToken: string): boolean {
    const result = this.db
      .prepare(
        'UPDATE sessions SET refresh_hash = ?, last_used_at = ? WHERE id = ? AND revoked_at IS NULL',
      )
      .run(hashToken(newRefreshToken), nowIso(), id);
    return Number(result.changes) > 0;
  }

  revokeSession(id: string): boolean {
    const result = this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(nowIso(), id);
    return Number(result.changes) > 0;
  }

  revokeAllSessionsForUser(userId: string): number {
    const result = this.db
      .prepare(
        'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      )
      .run(nowIso(), userId);
    return Number(result.changes);
  }

  listActiveSessions(): SessionView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions
         WHERE revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .all(nowIso()) as unknown as RawSession[];
    return rows.map(toSessionView);
  }

  // ---- authorization codes -------------------------------------------

  createAuthCode(input: {
    code: string;
    client_id: string;
    user_id: string;
    org_id: string;
    redirect_uri: string;
    scope: string[];
    code_challenge?: string | null;
    ttl_ms?: number;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO auth_codes
           (id, code_hash, client_id, user_id, org_id, redirect_uri, scope,
            code_challenge, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('cod'),
        hashToken(input.code),
        input.client_id,
        input.user_id,
        input.org_id,
        input.redirect_uri,
        JSON.stringify(input.scope),
        input.code_challenge ?? null,
        new Date(now + (input.ttl_ms ?? 60_000)).toISOString(),
        new Date(now).toISOString(),
      );
  }

  // Single-use consumption, atomic: the UPDATE only matches an unused, unexpired
  // row, so two concurrent redemptions of the same code cannot both win. A
  // caller that gets null cannot tell replay from expiry, which is intentional.
  consumeAuthCode(code: string): AuthCodeRow | null {
    const codeHash = hashToken(code);
    const now = nowIso();
    const result = this.db
      .prepare(
        `UPDATE auth_codes SET used_at = ?
         WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .run(now, codeHash, now);
    if (Number(result.changes) === 0) return null;

    const row = this.db
      .prepare('SELECT * FROM auth_codes WHERE code_hash = ?')
      .get(codeHash) as RawAuthCode | undefined;
    if (!row) return null;
    return {
      id: row.id,
      client_id: row.client_id,
      user_id: row.user_id,
      org_id: row.org_id,
      redirect_uri: row.redirect_uri,
      scope: parseScope(row.scope),
      code_challenge: row.code_challenge,
      expires_at: row.expires_at,
    };
  }

  // A replayed code means the code leaked; drop every session of that user
  // rather than only failing this request (§6.2).
  findAuthCodeOwner(code: string): string | null {
    const row = this.db
      .prepare('SELECT user_id FROM auth_codes WHERE code_hash = ?')
      .get(hashToken(code)) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  deleteExpiredAuthCodes(): number {
    const result = this.db
      .prepare('DELETE FROM auth_codes WHERE expires_at < ?')
      .run(nowIso());
    return Number(result.changes);
  }

  // ---- product access -------------------------------------------------

  setProductAccess(orgId: string, projectId: string, enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO product_access (id, org_id, project_id, enabled, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (org_id, project_id) DO UPDATE SET enabled = excluded.enabled`,
      )
      .run(newId('pac'), orgId, projectId, enabled ? 1 : 0, nowIso());
  }

  isProductAllowed(orgId: string, projectId: string): boolean {
    const row = this.db
      .prepare(
        'SELECT enabled FROM product_access WHERE org_id = ? AND project_id = ?',
      )
      .get(orgId, projectId) as { enabled: number } | undefined;
    return row?.enabled === 1;
  }

  listProductAccessByOrg(orgId: string): { project_id: string; enabled: boolean }[] {
    const rows = this.db
      .prepare('SELECT project_id, enabled FROM product_access WHERE org_id = ?')
      .all(orgId) as unknown as { project_id: string; enabled: number }[];
    return rows.map((row) => ({
      project_id: row.project_id,
      enabled: row.enabled === 1,
    }));
  }

  // Slugs of the enabled products this org may use — the `aud` claim of a user
  // access token, and the list a product checks its own slug against.
  listAllowedProjectSlugs(orgId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT p.slug AS slug FROM product_access pa
           JOIN projects p ON p.id = pa.project_id
          WHERE pa.org_id = ? AND pa.enabled = 1 AND p.enabled = 1
          ORDER BY p.slug`,
      )
      .all(orgId) as unknown as { slug: string }[];
    return rows.map((row) => row.slug);
  }

  // ---- OAuth client (projects double as OAuth clients, §5.3) ----------

  // Read the OAuth-client columns of `projects` directly rather than widening
  // ProjectRepository: these columns exist for the identity flow, and keeping
  // them here leaves the project/token code that six products already depend on
  // untouched.
  findOAuthClient(slug: string): OAuthClient | null {
    const row = this.db
      .prepare(
        `SELECT id, slug, enabled, org_id, allowed_redirect_uris
           FROM projects WHERE slug = ?`,
      )
      .get(slug) as
      | {
          id: string;
          slug: string;
          enabled: number;
          org_id: string | null;
          allowed_redirect_uris: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      slug: row.slug,
      enabled: row.enabled === 1,
      org_id: row.org_id,
      allowed_redirect_uris: parseRedirectUriList(row.allowed_redirect_uris),
    };
  }

  setAllowedRedirectUris(projectId: string, uris: string[]): boolean {
    const result = this.db
      .prepare(
        'UPDATE projects SET allowed_redirect_uris = ?, updated_at = ? WHERE id = ?',
      )
      .run(JSON.stringify(uris), nowIso(), projectId);
    return Number(result.changes) > 0;
  }

  // Every enabled project, used at registration to grant a personal user
  // access to all products (§8 default: personal users are granted every
  // product, enterprise orgs are granted by the owner).
  listEnabledProjectIds(): string[] {
    const rows = this.db
      .prepare('SELECT id FROM projects WHERE enabled = 1 ORDER BY slug')
      .all() as unknown as { id: string }[];
    return rows.map((row) => row.id);
  }
}
