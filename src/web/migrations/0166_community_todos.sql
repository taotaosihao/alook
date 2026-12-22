CREATE TABLE community_todos (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  bot_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES community_channel(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_at_ms INTEGER,
  done_at_ms INTEGER,
  alarm_sent_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_community_todos_open ON community_todos(owner_user_id,done_at_ms,created_at_ms,id);
CREATE INDEX idx_community_todos_due ON community_todos(owner_user_id,done_at_ms,due_at_ms);
CREATE INDEX idx_community_todos_bot ON community_todos(bot_user_id);
CREATE INDEX idx_community_todos_channel ON community_todos(channel_id);
