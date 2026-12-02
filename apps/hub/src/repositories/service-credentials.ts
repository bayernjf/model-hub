import type { DatabaseSync } from 'node:sqlite';
import { newId, nowIso } from '../ids.js';

interface ServiceCredentialRow {
  id: string;
  project_id: string;
  audience: string;
  scopes: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ServiceCredentialView {
  id: string;
  audience: string;
  scopes: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ServiceCredentialCreate {
  audience: string;
  scopes: string[];
}

export interface ServiceCredentialUpdate {
  audience?: string;
  scopes?: string[];
}

export class ServiceCredentialConflictError extends Error {
  constructor(audience: string) {
    super(`service credential for audience already exists: ${audience}`);
    this.name = 'ServiceCredentialConflictError';
  }
}

function parseScopes(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function toView(row: ServiceCredentialRow): ServiceCredentialView {
  return {
    id: row.id,
    audience: row.audience,
    scopes: parseScopes(row.scopes),
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class ServiceCredentialRepository {
  constructor(private readonly db: DatabaseSync) {}

  private row(id: string): ServiceCredentialRow | null {
    const row = this.db
      .prepare('SELECT * FROM service_credentials WHERE id = ?')
      .get(id) as ServiceCredentialRow | undefined;
    return row ?? null;
  }

  listByProject(projectId: string): ServiceCredentialView[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM service_credentials WHERE project_id = ? ORDER BY audience',
      )
      .all(projectId) as unknown as ServiceCredentialRow[];
    return rows.map(toView);
  }

  listEnabledByProject(projectId: string): ServiceCredentialView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM service_credentials
         WHERE project_id = ? AND enabled = 1 ORDER BY audience`,
      )
      .all(projectId) as unknown as ServiceCredentialRow[];
    return rows.map(toView);
  }

  get(id: string): ServiceCredentialView | null {
    const row = this.row(id);
    return row ? toView(row) : null;
  }

  create(
    projectId: string,
    input: ServiceCredentialCreate,
  ): ServiceCredentialView {
    const existing = this.db
      .prepare(
        'SELECT id FROM service_credentials WHERE project_id = ? AND audience = ?',
      )
      .get(projectId, input.audience) as { id: string } | undefined;
    if (existing) throw new ServiceCredentialConflictError(input.audience);

    const id = newId('svc');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO service_credentials
           (id, project_id, audience, scopes, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, projectId, input.audience, JSON.stringify(input.scopes), now, now);
    return toView(this.row(id) as ServiceCredentialRow);
  }

  update(
    id: string,
    patch: ServiceCredentialUpdate,
  ): ServiceCredentialView | null {
    const existing = this.row(id);
    if (!existing) return null;

    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.audience !== undefined) {
      sets.push('audience = ?');
      values.push(patch.audience);
    }
    if (patch.scopes !== undefined) {
      sets.push('scopes = ?');
      values.push(JSON.stringify(patch.scopes));
    }
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      values.push(nowIso());
      values.push(id);
      this.db
        .prepare(`UPDATE service_credentials SET ${sets.join(', ')} WHERE id = ?`)
        .run(...(values as never[]));
    }

    return this.get(id);
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const result = this.db
      .prepare(
        'UPDATE service_credentials SET enabled = ?, updated_at = ? WHERE id = ?',
      )
      .run(enabled ? 1 : 0, nowIso(), id);
    return Number(result.changes) > 0;
  }

  delete(id: string): boolean {
    const result = this.db
      .prepare('DELETE FROM service_credentials WHERE id = ?')
      .run(id);
    return Number(result.changes) > 0;
  }
}
