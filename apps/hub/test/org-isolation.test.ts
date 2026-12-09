// Org isolation is enforced by SQLite triggers in 022_org_columns.sql, not by
// application code — which means nothing would fail if a later migration or a
// table rebuild dropped them. These tests pin the three invariants the decision
// doc leans on: an assignment cannot cross orgs, a project's org is fixed once
// set, and a provider's org is fixed outright.
import { describe, expect, it } from 'vitest';
import { makeTestApp } from './helpers.js';

interface Fixture {
  db: ReturnType<typeof makeTestApp>['db'];
  defaultOrgId: string;
  otherOrgId: string;
  projectId: string;
  ownedModelId: string;
  platformModelId: string;
  ownedProviderId: string;
}

let seq = 0;

function fixture(): Fixture {
  const { db } = makeTestApp();
  const now = '2026-12-07T00:00:00.000Z';
  const defaultOrgId = (
    db.prepare("SELECT id FROM organizations WHERE slug = 'default'").get() as {
      id: string;
    }
  ).id;
  const otherOrgId = `org_test_${++seq}`;
  db.prepare(
    'INSERT INTO organizations (id, slug, kind, display_name, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(otherOrgId, otherOrgId, 'enterprise', 'Other', now, now);

  const projectId = `prj_test_${seq}`;
  db.prepare(
    'INSERT INTO projects (id, slug, display_name, enabled, org_id, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)',
  ).run(projectId, projectId, 'Test', defaultOrgId, now, now);

  // An org-owned provider: only that org's projects may be assigned its models.
  const ownedProviderId = `prov_owned_${seq}`;
  db.prepare(
    'INSERT INTO providers (id, name, protocol, base_url, billing_type, enabled, org_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
  ).run(
    ownedProviderId,
    'Owned',
    'openai-compatible',
    'https://example.com',
    'payg',
    otherOrgId,
    now,
    now,
  );
  const ownedModelId = `mdl_owned_${seq}`;
  db.prepare(
    'INSERT INTO model_overlays (id, provider_id, model, modalities, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(ownedModelId, ownedProviderId, 'owned-model', '["text"]', now, now);

  // A platform-funded provider (org_id NULL): assignable to any org.
  const platformProviderId = `prov_platform_${seq}`;
  db.prepare(
    'INSERT INTO providers (id, name, protocol, base_url, billing_type, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
  ).run(
    platformProviderId,
    'Platform',
    'openai-compatible',
    'https://example.com',
    'payg',
    now,
    now,
  );
  const platformModelId = `mdl_platform_${seq}`;
  db.prepare(
    'INSERT INTO model_overlays (id, provider_id, model, modalities, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
  ).run(platformModelId, platformProviderId, 'platform-model', '["text"]', now, now);

  return {
    db,
    defaultOrgId,
    otherOrgId,
    projectId,
    ownedModelId,
    platformModelId,
    ownedProviderId,
  };
}

function insertAssignment(
  db: Fixture['db'],
  projectId: string,
  modelId: string,
): void {
  db.prepare(
    'INSERT INTO assignments (id, project_id, model_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`asn_${++seq}`, projectId, modelId, 'primary', '2026-12-07', '2026-12-07');
}

describe('org isolation', () => {
  it('refuses to assign an org-owned model to another org’s project', () => {
    const f = fixture();
    expect(() => insertAssignment(f.db, f.projectId, f.ownedModelId)).toThrow(
      /crosses org boundary/,
    );
  });

  it('allows a platform-funded model to any org', () => {
    const f = fixture();
    expect(() =>
      insertAssignment(f.db, f.projectId, f.platformModelId),
    ).not.toThrow();
  });

  it('allows the owning org to use its own model', () => {
    const f = fixture();
    const ownProject = `prj_own_${++seq}`;
    f.db
      .prepare(
        'INSERT INTO projects (id, slug, display_name, enabled, org_id, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)',
      )
      .run(ownProject, ownProject, 'Own', f.otherOrgId, '2026-12-07', '2026-12-07');
    expect(() =>
      insertAssignment(f.db, ownProject, f.ownedModelId),
    ).not.toThrow();
  });

  it('refuses to move a project to another org once set', () => {
    const f = fixture();
    expect(() =>
      f.db
        .prepare('UPDATE projects SET org_id = ? WHERE id = ?')
        .run(f.otherOrgId, f.projectId),
    ).toThrow(/projects\.org_id is immutable/);
  });

  it('refuses to move a provider to another org, including NULL → org', () => {
    const f = fixture();
    expect(() =>
      f.db
        .prepare('UPDATE providers SET org_id = ? WHERE id = ?')
        .run(f.defaultOrgId, f.ownedProviderId),
    ).toThrow(/providers\.org_id is immutable/);
    expect(() =>
      f.db
        .prepare(
          "UPDATE providers SET org_id = ? WHERE id LIKE 'prov_platform_%'",
        )
        .run(f.otherOrgId),
    ).toThrow(/providers\.org_id is immutable/);
  });

  it('enforces the guard on UPDATE of an assignment too', () => {
    const f = fixture();
    insertAssignment(f.db, f.projectId, f.platformModelId);
    expect(() =>
      f.db
        .prepare(
          "UPDATE assignments SET model_id = ? WHERE project_id = ? AND model_id LIKE 'mdl_platform_%'",
        )
        .run(f.ownedModelId, f.projectId),
    ).toThrow(/crosses org boundary/);
  });
});
