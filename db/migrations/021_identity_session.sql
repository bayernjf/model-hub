-- Unified identity, part 2: sessions / auth_codes / product_access.
--
-- sessions backs the central SSO cookie and the refresh token. Refresh tokens
-- are stored as SHA-256 hashes so a database read cannot mint a session, and
-- `revoked_at` makes logout real — an access token is stateless (HS256, 900s)
-- but the refresh chain is not.
CREATE TABLE IF NOT EXISTS sessions (
  id             TEXT PRIMARY KEY,              -- ses_xxx
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  refresh_hash   TEXT NOT NULL,                 -- SHA-256 hex of the refresh token
  client_id      TEXT,                          -- project slug that started the login
  ip             TEXT,
  user_agent     TEXT,
  created_at     TEXT NOT NULL,
  last_used_at   TEXT,
  expires_at     TEXT NOT NULL,
  revoked_at     TEXT,
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (org_id)  REFERENCES organizations (id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user
  ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_active
  ON sessions (user_id, revoked_at, expires_at);

-- auth_codes backs the OAuth2 authorization-code leg of SSO. Codes are
-- single-use and live 60 seconds; `used_at` is what makes a replay detectable.
-- `code_challenge` / `code_verifier` implement PKCE S256.
CREATE TABLE IF NOT EXISTS auth_codes (
  id             TEXT PRIMARY KEY,              -- cod_xxx
  code_hash      TEXT NOT NULL UNIQUE,          -- SHA-256 hex
  client_id      TEXT NOT NULL,                 -- project slug
  user_id        TEXT NOT NULL,
  org_id         TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  scope          TEXT,                          -- JSON array of "svc:domain:action"
  code_challenge TEXT,                          -- PKCE S256 challenge
  expires_at     TEXT NOT NULL,
  used_at        TEXT,
  created_at     TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id),
  FOREIGN KEY (org_id)  REFERENCES organizations (id)
);

CREATE INDEX IF NOT EXISTS idx_auth_codes_expiry
  ON auth_codes (expires_at);

-- product_access gates which org may use which product. Personal users are
-- granted every product at registration; enterprise orgs are granted by the
-- owner (T0-03 §5 item 5).
CREATE TABLE IF NOT EXISTS product_access (
  id             TEXT PRIMARY KEY,              -- pac_xxx
  org_id         TEXT NOT NULL,
  project_id     TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  UNIQUE (org_id, project_id),
  FOREIGN KEY (org_id)     REFERENCES organizations (id),
  FOREIGN KEY (project_id) REFERENCES projects (id)
);

CREATE INDEX IF NOT EXISTS idx_product_access_project
  ON product_access (project_id);
