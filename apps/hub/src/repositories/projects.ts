import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseRedirectUriList } from '../auth/redirect-uri.js';
import { maskSecret } from '../crypto/mask.js';
import { newId, nowIso } from '../ids.js';

interface ProjectRow {
  id: string;
  slug: string;
  display_name: string;
  enabled: number;
  org_id: string | null;
  /** Raw JSON array string as stored in SQLite; parsed by parseRedirectUriList. */
  allowed_redirect_uris: string | null;
  created_at: string;
  updated_at: string;
}

interface TokenRow {
  id: string;
  project_id: string;
  token_hash: string;
  token_hint: string | null;
  enabled: number;
  created_at: string;
  last_used_at: string | null;
}

export interface ProjectView {
  id: string;
  slug: string;
  display_name: string;
  enabled: boolean;
  /**
   * Owning organization (migration 022). Every project created today has one;
   * NULL only for a row that predates the column and missed the 023 backfill.
   * Usage writes copy it so a report is attributable to an org without a join.
   */
  org_id: string | null;
  /** SSO 回调白名单；null/空表示该产品还不能走授权码流程。 */
  allowed_redirect_uris: string[];
  created_at: string;
  updated_at: string;
}

export interface TokenView {
  id: string;
  token_hint: string | null;
  enabled: boolean;
  created_at: string;
  last_used_at: string | null;
}

export interface ProjectDetail extends ProjectView {
  tokens: TokenView[];
}

export interface ProjectCreate {
  slug: string;
  display_name: string;
  enabled?: boolean;
}

export interface ProjectUpdate {
  display_name?: string;
  enabled?: boolean;
  /** SSO 回调白名单；写库前已由 validateRedirectUriPattern 逐个校验。 */
  allowed_redirect_uris?: string[];
}

export class SlugConflictError extends Error {
  constructor(slug: string) {
    super(`project slug already exists: ${slug}`);
    this.name = 'SlugConflictError';
  }
}

function hashProjectToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// Generate a project token: mh_ prefix plus 64 hex chars. The plaintext is
// returned once; only its SHA-256 hash is persisted.
export function generateProjectToken(): string {
  return `mh_${randomBytes(32).toString('hex')}`;
}

function toProjectView(row: ProjectRow): ProjectView {
  return {
    id: row.id,
    slug: row.slug,
    display_name: row.display_name,
    enabled: row.enabled === 1,
    org_id: row.org_id ?? null,
    allowed_redirect_uris: parseRedirectUriList(row.allowed_redirect_uris),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toTokenView(row: TokenRow): TokenView {
  return {
    id: row.id,
    token_hint: row.token_hint,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
  };
}

export class ProjectRepository {
  constructor(private readonly db: DatabaseSync) {}

  private projectRow(id: string): ProjectRow | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as ProjectRow | undefined;
    return row ?? null;
  }

  private projectRowBySlug(slug: string): ProjectRow | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE slug = ?')
      .get(slug) as ProjectRow | undefined;
    return row ?? null;
  }

  private tokenRow(id: string): TokenRow | null {
    const row = this.db
      .prepare('SELECT * FROM tokens WHERE id = ?')
      .get(id) as TokenRow | undefined;
    return row ?? null;
  }

  list(): ProjectView[] {
    const rows = this.db
      .prepare('SELECT * FROM projects ORDER BY slug')
      .all() as unknown as ProjectRow[];
    return rows.map(toProjectView);
  }

  get(id: string): ProjectDetail | null {
    const row = this.projectRow(id);
    if (!row) return null;
    return { ...toProjectView(row), tokens: this.listTokens(id) };
  }

  getBySlug(slug: string): ProjectDetail | null {
    const row = this.projectRowBySlug(slug);
    if (!row) return null;
    return this.get(row.id);
  }

  // Stage 1 keeps one organization. A project must carry an org from birth:
  // usage attribution and product access both key off projects.org_id, so a
  // NULL here would silently detach a new project from its tenant.
  private defaultOrgId(): string {
    const preferred = this.db
      .prepare(
        `SELECT id FROM organizations
          WHERE slug = 'default'
          ORDER BY created_at, id
          LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    const first =
      preferred ??
      (this.db
        .prepare('SELECT id FROM organizations ORDER BY created_at, id LIMIT 1')
        .get() as { id: string } | undefined);
    if (!first) throw new Error('no organization exists; run migrations');
    return first.id;
  }

  create(input: ProjectCreate): ProjectDetail {
    if (this.projectRowBySlug(input.slug)) {
      throw new SlugConflictError(input.slug);
    }

    const now = nowIso();
    const id = newId('prj');
    this.db
      .prepare(
        `INSERT INTO projects
           (id, slug, display_name, enabled, org_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.slug,
        input.display_name,
        input.enabled === false ? 0 : 1,
        this.defaultOrgId(),
        now,
        now,
      );

    return this.get(id) as ProjectDetail;
  }

  update(id: string, patch: ProjectUpdate): ProjectDetail | null {
    const existing = this.projectRow(id);
    if (!existing) return null;

    const sets: string[] = [];
    const values: unknown[] = [];
    const assign = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    if (patch.display_name !== undefined)
      assign('display_name', patch.display_name);
    if (patch.enabled !== undefined) assign('enabled', patch.enabled ? 1 : 0);
    if (patch.allowed_redirect_uris !== undefined) {
      // Stored as the same JSON array string the identity repository reads.
      assign('allowed_redirect_uris', JSON.stringify(patch.allowed_redirect_uris));
    }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      values.push(nowIso());
      values.push(id);
      this.db
        .prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`)
        .run(...(values as never[]));
    }

    return this.get(id);
  }

  delete(id: string): boolean {
    // product_access and service_credentials are project-scoped grants that
    // reference projects with a foreign key; they cannot outlive the project.
    // Remove them in the same transaction, otherwise a leftover row turns a
    // project delete into a raw FOREIGN KEY constraint failure.
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('DELETE FROM product_access WHERE project_id = ?')
        .run(id);
      this.db
        .prepare('DELETE FROM service_credentials WHERE project_id = ?')
        .run(id);
      const result = this.db
        .prepare('DELETE FROM projects WHERE id = ?')
        .run(id);
      this.db.exec('COMMIT');
      return Number(result.changes) > 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // Dependent rows that would be orphaned or violate a foreign key when the
  // project disappears. The route refuses deletion while any exist so the
  // owner removes tokens / assignments / billing periods explicitly, and
  // purges the append-only usage history with DELETE /:id/usage.
  dependentCounts(projectId: string): {
    tokens: number;
    assignments: number;
    billing_periods: number;
    usage_events: number;
  } {
    const count = (table: string): number => {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE project_id = ?`)
        .get(projectId) as { c: number };
      return row.c;
    };
    return {
      tokens: count('tokens'),
      assignments: count('assignments'),
      billing_periods: count('billing_periods'),
      usage_events: count('usage_events'),
    };
  }

  // The usage ledger is append-only for reporting; a project delete must not
  // leave its rows pointing at a project that no longer exists. The owner
  // purges them explicitly and the route audits how many disappeared.
  deleteUsage(projectId: string): number {
    const result = this.db
      .prepare('DELETE FROM usage_events WHERE project_id = ?')
      .run(projectId);
    return Number(result.changes);
  }

  listTokens(projectId: string): TokenView[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM tokens WHERE project_id = ? ORDER BY created_at DESC',
      )
      .all(projectId) as unknown as TokenRow[];
    return rows.map(toTokenView);
  }

  // Mint a new token for a project. The plaintext is shown once.
  createToken(projectId: string): { token: string; view: TokenView } | null {
    if (!this.projectRow(projectId)) return null;

    const token = generateProjectToken();
    const id = newId('tok');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO tokens
           (id, project_id, token_hash, token_hint, enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .run(
        id,
        projectId,
        hashProjectToken(token),
        maskSecret(token),
        now,
      );

    return { token, view: toTokenView(this.tokenRow(id) as TokenRow) };
  }

  // Rotation mints a new token; existing enabled tokens are retained so the
  // project can switch over without downtime.
  rotateToken = this.createToken;

  setTokenEnabled(tokenId: string, enabled: boolean): boolean {
    const result = this.db
      .prepare('UPDATE tokens SET enabled = ? WHERE id = ?')
      .run(enabled ? 1 : 0, tokenId);
    return Number(result.changes) > 0;
  }

  // Owner-initiated token deletion. The owning project and hint are returned
  // so the route can audit what disappeared; the plaintext token is never
  // recoverable from the stored hash.
  deleteToken(tokenId: string): { projectId: string; view: TokenView } | null {
    const row = this.tokenRow(tokenId);
    if (!row) return null;
    this.db.prepare('DELETE FROM tokens WHERE id = ?').run(tokenId);
    return { projectId: row.project_id, view: toTokenView(row) };
  }

  // Authenticate a plaintext project token. Succeeds only when the token and
  // its project are both enabled. Records the token's last use.
  authenticateToken(
    token: string,
  ): { project: ProjectView; tokenId: string } | null {
    const hash = hashProjectToken(token);
    const tokenRow = this.db
      .prepare(
        `SELECT * FROM tokens WHERE token_hash = ? AND enabled = 1`,
      )
      .get(hash) as TokenRow | undefined;
    if (!tokenRow) return null;

    const project = this.projectRow(tokenRow.project_id);
    if (!project || project.enabled !== 1) return null;

    this.db
      .prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?')
      .run(nowIso(), tokenRow.id);

    return { project: toProjectView(project), tokenId: tokenRow.id };
  }
}
