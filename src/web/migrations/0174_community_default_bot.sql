CREATE TABLE community_default_bots (
  owner_user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  bot_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_community_default_bots_bot ON community_default_bots(bot_user_id);

-- So far a bot could use this tag for anything. From now on only the owner puts it on the note that all bots and calls read.
UPDATE community_notes
SET tags = (SELECT json_group_array(value) FROM json_each(community_notes.tags) WHERE value <> '共享记忆')
WHERE instr(tags, '"共享记忆"') > 0;
