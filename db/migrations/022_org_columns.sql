-- Org isolation, part 1: hang org_id off the existing tables.
--
-- SQLite cannot add a NOT NULL column to an existing table, and rebuilding
-- `usage_events` (the largest table) to add the constraint is not worth the
-- risk for stage 1. Every org_id added here is therefore nullable in the
-- schema; 023_org_backfill.sql fills them, and the repositories refuse to
-- write NULL from that point on. The invariant is enforced in application
-- code, not by the schema — that is a deliberate trade for this stage.
--
-- providers.org_id stays nullable on purpose: NULL means "platform pays for
-- this key" and such a model may be assigned to any org. Non-NULL means the
-- org owns the key and only that org's projects may be assigned it.

ALTER TABLE projects ADD COLUMN org_id TEXT;
ALTER TABLE projects ADD COLUMN allowed_redirect_uris TEXT;  -- JSON array; OAuth client allow-list

ALTER TABLE providers ADD COLUMN org_id TEXT;

ALTER TABLE usage_events ADD COLUMN org_id TEXT;

ALTER TABLE admin_audit ADD COLUMN org_id TEXT;  -- NULL = platform-level action

CREATE INDEX IF NOT EXISTS idx_projects_org
  ON projects (org_id);
CREATE INDEX IF NOT EXISTS idx_providers_org
  ON providers (org_id);
CREATE INDEX IF NOT EXISTS idx_usage_org_ts
  ON usage_events (org_id, ts);

-- Org isolation, part 2: assignment cross-org guard.
--
-- An assignment must not cross orgs: the project's org has to match the
-- model's provider org. A provider with org_id NULL is platform-funded and
-- may be assigned to any org, so the guard only fires when the provider
-- actually belongs to some org. Declared as a trigger rather than a CHECK
-- because the two ids live in different tables.
--
-- projects.org_id stays mutable while NULL so 023_org_backfill.sql can fill
-- it, then becomes immutable. providers.org_id is immutable outright,
-- including NULL -> value: turning a platform-funded key into an org-owned
-- one would silently move it from billing_source=builtin to org_own and
-- rewrite what the historical cost rows mean.
CREATE TRIGGER IF NOT EXISTS trg_assignments_org_insert
BEFORE INSERT ON assignments
FOR EACH ROW
WHEN (
  SELECT pr.org_id FROM model_overlays m
    JOIN providers pr ON pr.id = m.provider_id
   WHERE m.id = NEW.model_id
) IS NOT NULL
AND (
  SELECT p.org_id FROM projects p WHERE p.id = NEW.project_id
) IS NOT (
  SELECT pr.org_id FROM model_overlays m
    JOIN providers pr ON pr.id = m.provider_id
   WHERE m.id = NEW.model_id
)
BEGIN
  SELECT RAISE(ABORT, 'assignment crosses org boundary: project org must match provider org');
END;

CREATE TRIGGER IF NOT EXISTS trg_assignments_org_update
BEFORE UPDATE ON assignments
FOR EACH ROW
WHEN (
  SELECT pr.org_id FROM model_overlays m
    JOIN providers pr ON pr.id = m.provider_id
   WHERE m.id = NEW.model_id
) IS NOT NULL
AND (
  SELECT p.org_id FROM projects p WHERE p.id = NEW.project_id
) IS NOT (
  SELECT pr.org_id FROM model_overlays m
    JOIN providers pr ON pr.id = m.provider_id
   WHERE m.id = NEW.model_id
)
BEGIN
  SELECT RAISE(ABORT, 'assignment crosses org boundary: project org must match provider org');
END;

CREATE TRIGGER IF NOT EXISTS trg_projects_org_immutable
BEFORE UPDATE OF org_id ON projects
FOR EACH ROW
WHEN OLD.org_id IS NOT NULL AND OLD.org_id IS NOT NEW.org_id
BEGIN
  SELECT RAISE(ABORT, 'projects.org_id is immutable once set');
END;

CREATE TRIGGER IF NOT EXISTS trg_providers_org_immutable
BEFORE UPDATE OF org_id ON providers
FOR EACH ROW
WHEN OLD.org_id IS NOT NEW.org_id
BEGIN
  SELECT RAISE(ABORT, 'providers.org_id is immutable');
END;
