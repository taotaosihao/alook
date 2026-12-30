CREATE TABLE community_meetings (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  bot_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  project_path TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL,
  transcriber_id TEXT NOT NULL,
  state TEXT NOT NULL,
  speakers TEXT NOT NULL DEFAULT '{}',
  read_rev INTEGER NOT NULL DEFAULT 0,
  consent_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  ended_at_ms INTEGER
);
CREATE INDEX idx_community_meetings_owner ON community_meetings(owner_user_id,created_at_ms,id);
CREATE INDEX idx_community_meetings_bot ON community_meetings(bot_user_id);
CREATE TABLE community_meeting_lines (
  meeting_id TEXT NOT NULL REFERENCES community_meetings(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  kind TEXT NOT NULL,
  speaker TEXT,
  bot_user_id TEXT,
  to_seq INTEGER,
  start_ms INTEGER,
  end_ms INTEGER,
  text TEXT NOT NULL,
  source_id TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (meeting_id,seq)
);
CREATE UNIQUE INDEX idx_community_meeting_lines_rev ON community_meeting_lines(meeting_id,rev);
CREATE UNIQUE INDEX idx_community_meeting_lines_source ON community_meeting_lines(meeting_id,source_id);
CREATE TABLE community_meeting_notes (
  meeting_id TEXT NOT NULL REFERENCES community_meetings(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  basis TEXT NOT NULL DEFAULT '[]',
  author TEXT NOT NULL,
  confirmed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (meeting_id,key,version)
);
