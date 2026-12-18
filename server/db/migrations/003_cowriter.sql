-- 003: per-note Co-writer mode. When on, the AI may draft, rewrite and expand text for that note.
ALTER TABLE notes ADD COLUMN cowriter INTEGER NOT NULL DEFAULT 0;
