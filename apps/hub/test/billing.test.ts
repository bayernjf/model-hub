import { describe, it, expect } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { buildStatement, periodBounds } from '../src/billing.js';
import { freezeStatement, ReconciliationError } from '../src/billing-freeze.js';
import { BillingPeriodRepository } from '../src/repositories/billing-periods.js';
import { UsageRepository, type CostAggregateRow } from '../src/repositories/reporting.js';
import { ValidationError } from '../src/validation.js';
import { login, makeTestApp } from './helpers.js';

function row(overrides: Partial<CostAggregateRow> = {}): CostAggregateRow {
  return {
    project: 'zeus',
    day: '2026-11-15',
    billing_source: 'builtin',
    feature: 'chat',
    model: 'doubao-seed-1-6',
    calls: 1,
    input_tokens: 10,
    output_tokens: 20,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    quantity: 0,
    cost_micros: 100,
    ...overrides,
  };
}

describe('periodBounds', () => {
  it('resolves a month to a closed UTC interval', () => {
    expect(periodBounds('2026-11')).toEqual({
      period: '2026-11',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T23:59:59.999Z',
    });
  });

  it('handles February in a leap and a non-leap year', () => {
    expect(periodBounds('2024-02').to).toBe('2024-02-29T23:59:59.999Z');
    expect(periodBounds('2026-02').to).toBe('2026-02-28T23:59:59.999Z');
  });

  it('rejects months that cannot exist', () => {
    for (const bad of ['2026-13', '2026-00', '2026-1', '2026-11-01', 'abc', '']) {
      expect(() => periodBounds(bad)).toThrow(ValidationError);
    }
  });

  it('names the offending field so a 400 can point at it', () => {
    try {
      periodBounds('2026-13');
      throw new Error('expected a rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).field).toBe('period');
    }
  });
});

describe('buildStatement', () => {
  it('bills builtin and only meters org_own', () => {
    const rows = [
      row({ project: 'zeus', cost_micros: 300 }),
      row({ project: 'zeus', cost_micros: 200 }),
      row({
        project: 'zeus',
        billing_source: 'org_own',
        input_tokens: 500,
        output_tokens: 100,
        cost_micros: 4000,
      }),
    ];
    const statement = buildStatement(rows, '2026-11');

    expect(statement.billable.amount_micros).toBe(500);
    expect(statement.billable.calls).toBe(2);
    // org_own money never passes through us, even though the row carries a cost.
    expect(statement.metered_only.amount_micros).toBe(0);
    expect(statement.metered_only.calls).toBe(1);
    expect(statement.metered_only.input_tokens).toBe(500);

    expect(statement.by_project).toHaveLength(1);
    expect(statement.by_project[0]).toMatchObject({
      project: 'zeus',
      billable_micros: 500,
      metered_tokens: 600,
      calls: 3,
    });
  });

  it('excludes rows from another month instead of silently billing them', () => {
    const rows = [
      row({ day: '2026-11-30', cost_micros: 100 }),
      row({ day: '2026-12-01', cost_micros: 999 }),
    ];
    const statement = buildStatement(rows, '2026-11');

    expect(statement.billable.amount_micros).toBe(100);
    expect(statement.excluded_rows).toBe(1);
  });

  it('treats a missing price as zero rather than NaN', () => {
    const rows = [row({ cost_micros: null as unknown as number })];
    const statement = buildStatement(rows, '2026-11');

    expect(statement.billable.calls).toBe(1);
    expect(statement.billable.amount_micros).toBe(0);
    expect(Number.isNaN(statement.billable.amount_micros)).toBe(false);
  });

  it('sorts project and model lines by billable amount', () => {
    const rows = [
      row({ project: 'cheap', model: 'a', cost_micros: 10 }),
      row({ project: 'dear', model: 'b', cost_micros: 900 }),
    ];
    const statement = buildStatement(rows, '2026-11');

    expect(statement.by_project.map((line) => line.project)).toEqual(['dear', 'cheap']);
    expect(statement.by_model.map((line) => line.model)).toEqual(['b', 'a']);
  });

  it('states the org_own rule in the payload so a reader does not need the docs', () => {
    const statement = buildStatement([], '2026-11');
    expect(statement.note).toContain('org_own');
    expect(statement.metered_only.amount_micros).toBe(0);
    expect(statement.currency).toBe('USD');
    expect(statement.unattributed_rows).toBe(0);
  });

  it('carries the unattributed row count so a short total can be explained', () => {
    expect(buildStatement([], '2026-11', 3).unattributed_rows).toBe(3);
    // A negative or fractional count is a caller bug, not a reason to render
    // "-1 rows are unowned".
    expect(buildStatement([], '2026-11', -2).unattributed_rows).toBe(0);
    expect(buildStatement([], '2026-11', 2.7).unattributed_rows).toBe(2);
  });

  it('keeps a org_own model line distinguishable from a free one', () => {
    const rows = [
      row({ project: 'zeus', model: 'org_own-model', billing_source: 'org_own', cost_micros: 4000 }),
      row({ project: 'zeus', model: 'paid-model', cost_micros: 300 }),
    ];
    const statement = buildStatement(rows, '2026-11');
    const orgOwnLine = statement.by_model.find((line) => line.model === 'org_own-model');

    // The page can only print "仅计量" if the payload carries the distinction;
    // otherwise a org_own model renders as a zero amount and reads as free.
    expect(orgOwnLine).toMatchObject({ billable_micros: 0, metered_calls: 1 });
    expect(
      statement.by_model.find((line) => line.model === 'paid-model'),
    ).toMatchObject({ billable_micros: 300, metered_calls: 0 });
  });
});

describe('GET /api/admin/billing', () => {
  it('requires an admin session', async () => {
    const t = makeTestApp();
    const res = await t.app.request('/api/admin/billing?period=2026-11');
    expect(res.status).toBe(401);
  });

  it('answers an empty statement for a month with no usage', async () => {
    const t = makeTestApp();
    const cookie = await login(t.app);
    const res = await t.app.request('/api/admin/billing?period=2026-11', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      period: string;
      billable: { amount_micros: number; calls: number };
      by_project: unknown[];
    };
    expect(body.period).toBe('2026-11');
    expect(body.billable.amount_micros).toBe(0);
    expect(body.billable.calls).toBe(0);
    expect(body.by_project).toEqual([]);
  });

  it('rejects a malformed period with a field-addressed 400', async () => {
    const t = makeTestApp();
    const cookie = await login(t.app);
    const res = await t.app.request('/api/admin/billing?period=2026-13', { headers: { Cookie: cookie } });
    expect(res.status).toBe(400);

    const body = (await res.json()) as { error: { code: string; field: string } };
    expect(body.error.code).toBe('validation_error');
    expect(body.error.field).toBe('period');
  });

  it('defaults to the current UTC month', async () => {
    const t = makeTestApp();
    const cookie = await login(t.app);
    const res = await t.app.request('/api/admin/billing', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);

    const body = (await res.json()) as { period: string };
    expect(body.period).toBe(new Date().toISOString().slice(0, 7));
  });
});

function seedBillingData(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO projects (id, slug, display_name, enabled, created_at, updated_at)
     VALUES (?, ?, ?, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
  ).run('prj_zeus', 'zeus', 'Zeus');
  db.prepare(
    `INSERT INTO projects (id, slug, display_name, enabled, created_at, updated_at)
     VALUES (?, ?, ?, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
  ).run('prj_loom', 'loom', 'Loom');

  const insertUsage = db.prepare(
    `INSERT INTO usage_events
       (id, project_id, feature, billing_source, provider, model,
        input_tokens, output_tokens, cache_read_tokens, http_status,
        cached, cost_micros, ts, created_at)
     VALUES (?, ?, 'chat', ?, 'ark', 'doubao', 10, 20, 0, 200, 0, ?, ?, '2026-11-01T00:00:00Z')`,
  );
  // zeus: builtin 300 + 200, org_own 4000 (metered only); loom: builtin 100.
  insertUsage.run('use_z1', 'prj_zeus', 'builtin', 300, '2026-11-15T00:00:00Z');
  insertUsage.run('use_z2', 'prj_zeus', 'builtin', 200, '2026-11-16T00:00:00Z');
  insertUsage.run('use_z3', 'prj_zeus', 'org_own', 4000, '2026-11-17T00:00:00Z');
  insertUsage.run('use_l1', 'prj_loom', 'builtin', 100, '2026-11-18T00:00:00Z');
}

describe('freezeStatement (T-B1-04)', () => {
  it('snapshots per-project billable amounts matching the statement total', () => {
    const t = makeTestApp();
    seedBillingData(t.db);

    const result = freezeStatement(
      new UsageRepository(t.db),
      new BillingPeriodRepository(t.db),
      '2026-11',
    );

    expect(result.totalBillableMicros).toBe(600);
    expect(result.frozen).toHaveLength(2);

    const rows = new BillingPeriodRepository(t.db).listByPeriod('2026-11');
    const byProject = new Map(rows.map((r) => [r.project_id, r.amount_micros]));
    expect(byProject.get('prj_zeus')).toBe(500);
    expect(byProject.get('prj_loom')).toBe(100);
    // org_own money never enters the frozen statement.
    expect(byProject.get('prj_zeus')).not.toBe(4500);
  });

  it('is idempotent: re-freezing updates the row, never duplicates it', () => {
    const t = makeTestApp();
    seedBillingData(t.db);
    const repo = new BillingPeriodRepository(t.db);
    const usageRepo = new UsageRepository(t.db);

    freezeStatement(usageRepo, repo, '2026-11');
    freezeStatement(usageRepo, repo, '2026-11');

    expect(repo.listByPeriod('2026-11')).toHaveLength(2);
  });

  it('aborts with ReconciliationError when the two aggregation paths disagree', () => {
    const t = makeTestApp();
    seedBillingData(t.db);
    const usageRepo = new UsageRepository(t.db);

    // A fake period repository that under-counts (drops loom's 100 micros) —
    // the freeze must refuse to write rather than snapshot a drifted bill.
    const lyingRepo = {
      billableByProject: () => [{ project_id: 'prj_zeus', amount_micros: 500 }],
      freezePeriod: () => {
        throw new Error('freezePeriod must not run after reconciliation fails');
      },
      listByPeriod: () => [],
    };

    expect(() =>
      freezeStatement(
        usageRepo,
        lyingRepo as unknown as BillingPeriodRepository,
        '2026-11',
      ),
    ).toThrow(ReconciliationError);
  });

  it('exposes a freeze endpoint that requires admin and returns the snapshot', async () => {
    const t = makeTestApp();
    seedBillingData(t.db);

    const anon = await t.app.request('/api/admin/billing/freeze?period=2026-11', {
      method: 'POST',
    });
    expect(anon.status).toBe(401);

    const cookie = await login(t.app);
    const res = await t.app.request('/api/admin/billing/freeze?period=2026-11', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as { period: string; totalBillableMicros: number };
    expect(body.period).toBe('2026-11');
    expect(body.totalBillableMicros).toBe(600);
    expect(new BillingPeriodRepository(t.db).listByPeriod('2026-11')).toHaveLength(2);
  });
});
