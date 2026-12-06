-- Org isolation, part 3: seed the default org and backfill.
--
-- Stage 1 keeps exactly one org. Its id is fixed rather than random so the
-- migration is deterministic and the row is easy to recognise when auditing
-- a database that has been through this migration.
--
-- providers.org_id is deliberately left NULL for every existing provider:
-- those keys are funded by the platform, so any org may be assigned their
-- models. Flipping them to the default org would silently turn platform-funded
-- models into org-owned ones and break the billing_source split.
-- admin_audit.org_id likewise stays NULL — those rows are platform-level.

INSERT OR IGNORE INTO organizations (
  id, slug, kind, display_name, enabled, created_at, updated_at
) VALUES (
  'org_00000000000000000000000000000001',
  'default',
  'enterprise',
  'Default organization',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

UPDATE projects
   SET org_id = (SELECT id FROM organizations WHERE slug = 'default')
 WHERE org_id IS NULL;

UPDATE usage_events
   SET org_id = (SELECT id FROM projects p WHERE p.id = usage_events.project_id)
 WHERE org_id IS NULL;

-- Grant the default org access to every existing product so nothing that works
-- today stops working. New personal users are granted all products at
-- registration; enterprise orgs are granted by the owner.
INSERT OR IGNORE INTO product_access (id, org_id, project_id, enabled, created_at)
SELECT 'pac_' || p.id,
       (SELECT id FROM organizations WHERE slug = 'default'),
       p.id,
       1,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM projects p
 WHERE p.org_id = (SELECT id FROM organizations WHERE slug = 'default');
