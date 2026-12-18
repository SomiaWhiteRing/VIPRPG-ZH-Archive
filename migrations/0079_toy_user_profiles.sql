-- Toy credentials continue to reference the original user IDs and match seats.
CREATE TABLE toy_user_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  toy_id TEXT NOT NULL,
  open_id_hash TEXT,
  nickname TEXT,
  avatar_sha256 TEXT,
  authorized_at TEXT,
  revoked_at TEXT,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (avatar_sha256 IS NULL OR length(avatar_sha256)=64),
  CHECK (authorized_at IS NOT NULL OR (avatar_sha256 IS NULL AND nickname IS NULL AND open_id_hash IS NULL))
);
CREATE INDEX toy_profile_avatar ON toy_user_profiles(avatar_sha256) WHERE avatar_sha256 IS NOT NULL;
CREATE INDEX toy_profile_open_id ON toy_user_profiles(toy_id,open_id_hash) WHERE open_id_hash IS NOT NULL;

-- Old shared blobs remain subject to the normal reference-aware garbage collector.
INSERT INTO toy_user_profiles(user_id,toy_id)
SELECT id,'gyokuro' FROM users WHERE external_auth_id GLOB 'toy-gyokuro:*';
UPDATE users SET avatar_blob_sha256=NULL,receive_private_messages=0,timeline_enabled=0
WHERE id IN (SELECT user_id FROM toy_user_profiles);
