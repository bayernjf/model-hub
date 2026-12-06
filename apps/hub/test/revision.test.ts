import { describe, it, expect } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { RevisionService } from '../src/revision.js';
import { openDatabase } from '../src/db/open.js';

// The service only needs the meta table, so the fixture builds a bare one
// instead of paying for the whole migration chain.
function metaOnly(): DatabaseSync {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return db;
}

describe('projection schema version guard', () => {
  it('bumps once for a payload shape it has not seen', () => {
    const db = metaOnly();
    const revision = new RevisionService(db);
    const before = revision.current();
    revision.ensureSchemaVersion(2);
    expect(revision.current()).toBe(before + 1);
    db.close();
  });

  it('stays put on every later construction with the same shape', () => {
    const db = metaOnly();
    new RevisionService(db).ensureSchemaVersion(2);
    const settled = new RevisionService(db).current();
    new RevisionService(db).ensureSchemaVersion(2);
    new RevisionService(db).ensureSchemaVersion(2);
    expect(new RevisionService(db).current()).toBe(settled);
    db.close();
  });

  it('bumps again when the shape changes', () => {
    const db = metaOnly();
    new RevisionService(db).ensureSchemaVersion(2);
    const at2 = new RevisionService(db).current();
    new RevisionService(db).ensureSchemaVersion(3);
    expect(new RevisionService(db).current()).toBe(at2 + 1);
    db.close();
  });
});
