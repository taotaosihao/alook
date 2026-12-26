CREATE TABLE community_machine_cloud_env (
  machine_id TEXT PRIMARY KEY NOT NULL REFERENCES community_machine(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_name TEXT NOT NULL DEFAULT '',
  api_base_url TEXT NOT NULL DEFAULT 'https://api.instabox.sh',
  on_demand_wake INTEGER NOT NULL DEFAULT 1,
  last_wake_requested_at_ms INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_community_machine_cloud_env_owner
  ON community_machine_cloud_env(owner_user_id, machine_id);
