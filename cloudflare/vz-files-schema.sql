-- Dedicated Cloudflare D1 Schema for VZ Files (files.vz.gay / file.vz.gay)
-- Safe to run standalone on a fresh D1 database without legacy portal tables.

CREATE TABLE IF NOT EXISTS user_vaults (
  sub TEXT PRIMARY KEY,
  legacy_auth0_sub TEXT DEFAULT NULL,
  user_email TEXT DEFAULT NULL COLLATE NOCASE,
  profiles_json TEXT NOT NULL DEFAULT '[]',
  active_profile_id TEXT DEFAULT NULL,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_user_vaults_updated_at
  ON user_vaults (updated_at);

CREATE INDEX IF NOT EXISTS idx_user_vaults_legacy_sub
  ON user_vaults (legacy_auth0_sub);

CREATE INDEX IF NOT EXISTS idx_user_vaults_user_email
  ON user_vaults (user_email);

CREATE TABLE IF NOT EXISTS user_transfer_history (
  sub TEXT NOT NULL,
  hash TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'file',
  is_anonymous INTEGER NOT NULL DEFAULT 1,
  profile_id TEXT DEFAULT NULL,
  profile_label TEXT NOT NULL DEFAULT '',
  path TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT DEFAULT NULL,
  PRIMARY KEY (sub, hash)
);

CREATE INDEX IF NOT EXISTS idx_user_transfer_history_sub_created
  ON user_transfer_history (sub, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_transfer_history_sub_deleted_created
  ON user_transfer_history (sub, deleted_at, created_at DESC);

CREATE TABLE IF NOT EXISTS user_vault_folders (
  sub TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (sub, profile_id, path)
);

CREATE INDEX IF NOT EXISTS idx_user_vault_folders_sub_profile
  ON user_vault_folders (sub, profile_id, path ASC);

