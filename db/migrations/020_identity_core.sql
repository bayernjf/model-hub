-- Unified identity, part 1: users / organizations / memberships.
--
-- People are global, not per-product: users.email is unique across the whole
-- hub so one registration works in every product (T0-03 §2.1).
--
-- `organizations` carries the org isolation the owner asked to design up
-- front. Personal users get a personal org automatically at registration;
-- enterprise users get one org. Stage 1 keeps exactly one org ('default') —
-- see 023_org_backfill.sql — and the app refuses to open a second one until
-- the read-side filtering lands.
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,              -- usr_xxx
  email          TEXT NOT NULL UNIQUE,          -- lower-cased, trimmed
  password_hash  TEXT NOT NULL,                 -- scrypt$N$r$p$salt$hash
  kind           TEXT NOT NULL,                 -- personal | enterprise
  status         TEXT NOT NULL DEFAULT 'active',-- active | disabled
  display_name   TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK (kind IN ('personal', 'enterprise')),
  CHECK (status IN ('active', 'disabled'))
);

CREATE INDEX IF NOT EXISTS idx_users_status
  ON users (status);

CREATE TABLE IF NOT EXISTS organizations (
  id             TEXT PRIMARY KEY,              -- org_xxx
  slug           TEXT NOT NULL UNIQUE,          -- kebab-case
  kind           TEXT NOT NULL,                 -- personal | enterprise
  display_name   TEXT,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK (kind IN ('personal', 'enterprise'))
);

CREATE TABLE IF NOT EXISTS memberships (
  id             TEXT PRIMARY KEY,              -- mem_xxx
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'member',-- owner | admin | member
  created_at     TEXT NOT NULL,
  UNIQUE (user_id, org_id),
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (org_id)  REFERENCES organizations (id),
  CHECK (role IN ('owner', 'admin', 'member'))
);

CREATE INDEX IF NOT EXISTS idx_memberships_org
  ON memberships (org_id);
CREATE INDEX IF NOT EXISTS idx_memberships_user
  ON memberships (user_id);
