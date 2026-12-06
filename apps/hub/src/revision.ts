import type { DatabaseSync } from 'node:sqlite';

const REVISION_KEY = 'catalog_revision';
const SCHEMA_VERSION_KEY = 'projection_schema_version';

// Monotonic catalog revision. Every write that changes providers, models,
// or assignments bumps it; the project-facing API uses it for ETag/304.
export class RevisionService {
  constructor(private readonly db: DatabaseSync) {}

  // Adding a field to the projected payload is not a data write, so the plain
  // data counter would leave it unchanged and every client that caches by
  // revision would keep the old shape forever. This bumps once per payload
  // shape, which is exactly enough to make them re-fetch.
  ensureSchemaVersion(version: number): void {
    // A caller may construct the app before the schema exists (the health
    // endpoint tests do exactly that). Nothing to invalidate in that case.
    const hasMeta = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
      )
      .get();
    if (!hasMeta) return;
    const row = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(SCHEMA_VERSION_KEY) as { value: string } | undefined;
    if (row && Number(row.value) === version) return;
    this.bump();
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(SCHEMA_VERSION_KEY, String(version));
  }

  current(): number {
    const row = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(REVISION_KEY) as { value: string } | undefined;
    return row ? Number(row.value) : 1;
  }

  bump(): number {
    const next = this.current() + 1;
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(REVISION_KEY, String(next));
    return next;
  }
}
