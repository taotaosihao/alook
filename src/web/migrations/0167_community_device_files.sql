CREATE TABLE community_device_file (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL,
  target_machine_id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_community_device_file_inbox
  ON community_device_file(owner_user_id, target_machine_id, ready, expires_at_ms, id);
CREATE INDEX idx_community_device_file_expiry
  ON community_device_file(expires_at_ms, id);
