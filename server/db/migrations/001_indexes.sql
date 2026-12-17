-- OWNER: S01 server-core. Indexes for per-user deletes (account deletion) and expiry pruning.
CREATE INDEX IF NOT EXISTS thoughts_user ON thoughts(user_id);
CREATE INDEX IF NOT EXISTS thought_messages_user ON thought_messages(user_id);
CREATE INDEX IF NOT EXISTS chat_messages_user ON chat_messages(user_id);
CREATE INDEX IF NOT EXISTS shares_user ON shares(user_id);
CREATE INDEX IF NOT EXISTS personas_owner ON personas(owner_id);
CREATE INDEX IF NOT EXISTS persona_versions_persona ON persona_versions(persona_id, version);
CREATE INDEX IF NOT EXISTS assets_note ON assets(note_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS magic_links_expires ON magic_links(expires_at);
CREATE INDEX IF NOT EXISTS oauth_states_expires ON oauth_states(expires_at);
