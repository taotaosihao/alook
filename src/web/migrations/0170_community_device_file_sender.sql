ALTER TABLE community_device_file ADD COLUMN source_machine_id TEXT;
ALTER TABLE community_device_file ADD COLUMN downloaded_at_ms INTEGER;

CREATE INDEX idx_community_device_file_sent
  ON community_device_file(owner_user_id, source_machine_id, ready, expires_at_ms, id);
