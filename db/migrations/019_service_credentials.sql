-- Service-identity grants. A grant records that one caller service (a
-- project) may call one audience (target service) with the listed scopes.
-- The JWT credential itself is stateless (HS256 + short TTL) and is minted on
-- demand by the hub when a service pulls its credentials; only the durable
-- authorization is persisted here. No secret material is stored.
CREATE TABLE IF NOT EXISTS service_credentials (
  id            TEXT PRIMARY KEY,              -- svc_xxx
  project_id    TEXT NOT NULL,                 -- caller serviceId (projects.id)
  audience      TEXT NOT NULL,                 -- aud serviceId (target)
  scopes        TEXT NOT NULL,                 -- JSON array of "svc:domain:action"
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (project_id, audience),
  FOREIGN KEY (project_id) REFERENCES projects (id)
);

CREATE INDEX IF NOT EXISTS idx_service_credentials_project
  ON service_credentials (project_id);
