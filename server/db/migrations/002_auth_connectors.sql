-- 002: accounts (owner, passwords), devices, invites, pairing, instance settings, connectors, tool approvals.

-- Users: role + password
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member'));
ALTER TABLE users ADD COLUMN password_hash TEXT;            -- scrypt$N$r$p$salt$hash (base64url parts)
ALTER TABLE users ADD COLUMN password_updated_at INTEGER;
UPDATE users SET role = 'owner' WHERE id = (SELECT id FROM users ORDER BY created_at, id LIMIT 1);
CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner ON users(role) WHERE role = 'owner';
-- The first account, made by ANY method (setup, magic link, Google, dev login), becomes the owner.
CREATE TRIGGER IF NOT EXISTS users_first_is_owner AFTER INSERT ON users
WHEN NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner' AND id <> NEW.id)
BEGIN
  UPDATE users SET role = 'owner' WHERE id = NEW.id;
END;

-- Sessions become devices
ALTER TABLE sessions ADD COLUMN device_id TEXT;              -- public id (the token hash never leaves the server)
ALTER TABLE sessions ADD COLUMN device_name TEXT;
ALTER TABLE sessions ADD COLUMN method TEXT;
UPDATE sessions SET device_id = lower(hex(randomblob(12))) WHERE device_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_device ON sessions(device_id);

-- Invites ride through magic links and Google sign-in
ALTER TABLE magic_links ADD COLUMN invite_hash TEXT;
ALTER TABLE oauth_states ADD COLUMN invite_hash TEXT;

-- Instance-wide settings (no per-user data). Keys: signups, google_client_id, google_client_secret (sealed).
CREATE TABLE IF NOT EXISTS instance_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
-- Existing installs keep today's behavior (anyone can sign up).
INSERT OR IGNORE INTO instance_settings (key, value, updated_at)
  SELECT 'signups', 'open', 0 WHERE EXISTS (SELECT 1 FROM users);

CREATE TABLE IF NOT EXISTS invites (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- inviter (owner)
  token_hash  TEXT NOT NULL UNIQUE,
  email       TEXT COLLATE NOCASE,                                    -- optional binding
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER,
  used_by     TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash   TEXT PRIMARY KEY,                                       -- HMAC(sessionSecret, code)
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS pairing_codes_user ON pairing_codes(user_id);

-- Connectors
CREATE TABLE IF NOT EXISTS connector_clients (                        -- owner-entered OAuth clients (manual registration)
  connector_id          TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- owner who saved it
  client_id             TEXT NOT NULL,
  client_secret_sealed  TEXT,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS connector_servers (                        -- owner-added custom MCP servers (unreviewed)
  id          TEXT PRIMARY KEY,                                       -- 'custom-<uuid>'
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  url         TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS connector_connections (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector_id        TEXT NOT NULL,                                  -- catalog id or 'custom-<uuid>'
  status              TEXT NOT NULL DEFAULT 'needs_auth' CHECK (status IN ('connected','needs_auth','error')),
  auth_kind           TEXT NOT NULL CHECK (auth_kind IN ('oauth','token','none')),
  account_label       TEXT,
  credentials_sealed  TEXT,                                           -- sealed JSON; NULL for 'none'
  access              TEXT NOT NULL DEFAULT 'read' CHECK (access IN ('off','read','write')),
  tools_json          TEXT NOT NULL DEFAULT '[]',                     -- cached tools/list (name,title,description,inputSchema,annotations)
  tools_fetched_at    INTEGER,
  last_error          TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  UNIQUE (user_id, connector_id)
);

CREATE TABLE IF NOT EXISTS connector_oauth_flows (
  state          TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id  TEXT NOT NULL REFERENCES connector_connections(id) ON DELETE CASCADE,
  flow_sealed    TEXT NOT NULL,                                       -- {codeVerifier, clientInformation, discoveryState}
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL                                     -- 10 minutes, single use
);

-- Chat tool calls and approvals
ALTER TABLE chat_messages ADD COLUMN approvals_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS chat_tool_calls (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  message_id     TEXT NOT NULL,                                       -- the AI chat message
  connection_id  TEXT NOT NULL REFERENCES connector_connections(id) ON DELETE CASCADE,
  connector_id   TEXT NOT NULL,
  tool_name      TEXT NOT NULL,
  exposed_name   TEXT NOT NULL,
  args_json      TEXT NOT NULL,                                       -- canonical JSON
  args_hash      TEXT NOT NULL,
  effect         TEXT NOT NULL CHECK (effect IN ('read','write','destructive')),
  reviewed       INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('auto','pending','approved','denied','expired','done','error')),
  result_text    TEXT,
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  expires_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_tool_calls_message ON chat_tool_calls(message_id);
CREATE INDEX IF NOT EXISTS chat_tool_calls_note ON chat_tool_calls(note_id, status);

CREATE TABLE IF NOT EXISTS chat_pending_turns (
  message_id  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id     TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  state_json  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
