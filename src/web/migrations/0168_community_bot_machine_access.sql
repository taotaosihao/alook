CREATE TABLE IF NOT EXISTS community_bot_machine_access (
  bot_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL REFERENCES community_machine(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (bot_user_id, machine_id)
);

CREATE INDEX IF NOT EXISTS idx_community_bot_machine_access_owner_bot
  ON community_bot_machine_access (owner_user_id, bot_user_id);

CREATE INDEX IF NOT EXISTS idx_community_bot_machine_access_owner_machine
  ON community_bot_machine_access (owner_user_id, machine_id);

CREATE INDEX IF NOT EXISTS idx_community_bot_machine_access_machine
  ON community_bot_machine_access (machine_id);
