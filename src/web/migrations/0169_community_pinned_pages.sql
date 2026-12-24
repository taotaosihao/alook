CREATE TABLE community_pinned_page (
  id TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_community_pinned_page_owner_url
  ON community_pinned_page(owner_user_id, url);
CREATE INDEX idx_community_pinned_page_owner_created
  ON community_pinned_page(owner_user_id, created_at_ms, id);
