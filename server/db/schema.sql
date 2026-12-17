-- OWNER: S01 server-core. Canonical full schema (SQLite via node:sqlite).
-- Conventions: TEXT ids (crypto.randomUUID or client-generated), INTEGER epoch-ms timestamps,
-- INTEGER 0/1 booleans, *_json TEXT columns hold JSON. Every user-owned row carries user_id
-- (directly or through notes.user_id) and every query filters by it.
-- Changes after the first commit go in server/db/migrations/NNN_name.sql, never edit in place.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT,
  avatar_url    TEXT,
  google_sub    TEXT UNIQUE,
  prefs_json    TEXT NOT NULL DEFAULT '{}',
  onboarded     INTEGER NOT NULL DEFAULT 0,
  welcomed      INTEGER NOT NULL DEFAULT 0,       -- welcome note seeded once
  openai_key    TEXT,                             -- optional per-user key override (stored as given; self-hosted)
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash       TEXT PRIMARY KEY,                 -- sha256(token); raw token only in the cookie
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  user_agent    TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS magic_links (
  token_hash    TEXT PRIMARY KEY,
  email         TEXT NOT NULL COLLATE NOCASE,
  redirect_to   TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,                 -- 15 minutes
  used_at       INTEGER
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state         TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to   TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL                  -- 10 minutes
);

CREATE TABLE IF NOT EXISTS folders (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS notes (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id     TEXT REFERENCES folders(id) ON DELETE SET NULL,
  title         TEXT NOT NULL DEFAULT '',
  ydoc          BLOB,                             -- Y.encodeStateAsUpdate of the whole doc
  body_text     TEXT NOT NULL DEFAULT '',         -- derived plain text (blocks joined by \n\n)
  blocks_json   TEXT NOT NULL DEFAULT '[]',       -- derived Block[]
  revision      INTEGER NOT NULL DEFAULT 0,
  read_mode     TEXT NOT NULL DEFAULT 'auto' CHECK (read_mode IN ('auto','ask')),
  goal          TEXT NOT NULL DEFAULT '',
  persona_id    TEXT REFERENCES personas(id) ON DELETE SET NULL,
  web_enabled   INTEGER NOT NULL DEFAULT 0,
  voice_enabled INTEGER NOT NULL DEFAULT 0,
  is_welcome    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX IF NOT EXISTS notes_user_updated ON notes(user_id, deleted_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_user_folder ON notes(user_id, folder_id);

-- Full-text index over title + derived body. Maintained by S03 on every sync.
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  note_id UNINDEXED, user_id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS thoughts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id            TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('question','remark','answer','sketch')),
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  pinned             INTEGER NOT NULL DEFAULT 0,
  origin             TEXT NOT NULL CHECK (origin IN ('read','ask','answer','visualize','welcome')),
  quote              TEXT NOT NULL,
  block_id           TEXT,
  occurrence         INTEGER NOT NULL DEFAULT 0,
  persona_id         TEXT,
  persona_version_id TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS thoughts_note ON thoughts(note_id, status);

CREATE TABLE IF NOT EXISTS thought_messages (
  id            TEXT PRIMARY KEY,
  thought_id    TEXT NOT NULL REFERENCES thoughts(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author        TEXT NOT NULL CHECK (author IN ('user','ai')),
  text          TEXT NOT NULL DEFAULT '',
  svg           TEXT,
  sources_json  TEXT NOT NULL DEFAULT '[]',
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS thought_messages_thread ON thought_messages(thought_id, created_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id                 TEXT PRIMARY KEY,
  note_id            TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author             TEXT NOT NULL CHECK (author IN ('user','ai')),
  text               TEXT NOT NULL DEFAULT '',
  svg                TEXT,
  sources_json       TEXT NOT NULL DEFAULT '[]',
  tool_results_json  TEXT NOT NULL DEFAULT '[]',  -- ToolResult[]: replayed into later prompts
  created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_note ON chat_messages(note_id, created_at);

CREATE TABLE IF NOT EXISTS personas (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT REFERENCES users(id) ON DELETE CASCADE,  -- NULL = built-in
  builtin_key        TEXT UNIQUE,                                 -- stable key for seeded personas
  current_version_id TEXT,
  archived           INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS persona_versions (
  id            TEXT PRIMARY KEY,
  persona_id    TEXT NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  name          TEXT NOT NULL CHECK (length(name) <= 60),
  tagline       TEXT NOT NULL DEFAULT '' CHECK (length(tagline) <= 140),
  approach      TEXT NOT NULL DEFAULT '' CHECK (length(approach) <= 4000),
  eagerness     TEXT NOT NULL DEFAULT 'balanced' CHECK (eagerness IN ('reserved','balanced','eager')),
  default_voice TEXT,
  created_at    INTEGER NOT NULL,
  UNIQUE(persona_id, version)
);

CREATE TABLE IF NOT EXISTS memories (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text          TEXT NOT NULL CHECK (length(text) <= 1000),
  source        TEXT NOT NULL CHECK (source IN ('user','chat')),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_user ON memories(user_id);

CREATE TABLE IF NOT EXISTS shares (
  token         TEXT PRIMARY KEY,                 -- 32 url-safe random chars
  note_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  with_thoughts INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);
CREATE INDEX IF NOT EXISTS shares_note ON shares(note_id);

CREATE TABLE IF NOT EXISTS assets (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id       TEXT REFERENCES notes(id) ON DELETE SET NULL,
  mime          TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  storage_path  TEXT NOT NULL,                    -- relative to DATA_DIR/assets
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assets_user ON assets(user_id);

CREATE TABLE IF NOT EXISTS usage_events (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task          TEXT NOT NULL,
  counted       INTEGER NOT NULL,                 -- 0 for silence and failures
  web           INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_user_time ON usage_events(user_id, created_at);
