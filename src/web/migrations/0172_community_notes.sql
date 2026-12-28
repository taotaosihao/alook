CREATE TABLE community_notes (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  bot_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES community_channel(id) ON DELETE SET NULL,
  message_seq INTEGER,
  kind TEXT NOT NULL DEFAULT 'note',
  state TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  source_title TEXT,
  source_url TEXT,
  original TEXT NOT NULL DEFAULT '',
  archived_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_community_notes_owner ON community_notes(owner_user_id,created_at_ms,id);
CREATE INDEX idx_community_notes_bot ON community_notes(bot_user_id);
CREATE INDEX idx_community_notes_channel ON community_notes(channel_id);
