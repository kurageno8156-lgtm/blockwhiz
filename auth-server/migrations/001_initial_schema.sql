CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(320),                        -- 表示用。認証の根拠にしないため UNIQUE にしない（v2.2: メール一致での自動統合を行わない）
  display_name VARCHAR(100) NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  email_verified BOOLEAN NOT NULL DEFAULT false,
  password_hash VARCHAR(255),                  -- メール+パスワード認証用。OAuth専用ユーザーは NULL
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  deletion_scheduled_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS external_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  provider VARCHAR(20) NOT NULL,
  provider_user_id VARCHAR(255) NOT NULL,
  display_name VARCHAR(100) NOT NULL DEFAULT '',
  email VARCHAR(320) NOT NULL DEFAULT '',
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  token_family_id UUID NOT NULL,
  refresh_token_hash VARCHAR(64) NOT NULL,
  token_history JSONB NOT NULL DEFAULT '[]',
  device_info JSONB NOT NULL DEFAULT '{}',
  ip_address INET,
  provider VARCHAR(32) NOT NULL DEFAULT 'google',  -- 発行時の認証方式（google/password等）
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoke_reason VARCHAR(50)
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_family ON sessions(token_family_id);
CREATE INDEX IF NOT EXISTS idx_sessions_refresh ON sessions(refresh_token_hash);

CREATE TABLE IF NOT EXISTS oauth_flows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  state VARCHAR(64) NOT NULL UNIQUE,
  provider VARCHAR(20) NOT NULL,
  code_verifier TEXT NOT NULL,
  code_challenge VARCHAR(128) NOT NULL,
  nonce VARCHAR(64),
  token_code_challenge VARCHAR(128),          -- 第2PKCE（Desktop↔Auth Server）
  client_state VARCHAR(128),                  -- Desktop 側 state（コールバックでエコー）
  redirect_uri TEXT NOT NULL,
  device_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_oauth_flows_expires ON oauth_flows(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS oauth_codes (
  code VARCHAR(64) PRIMARY KEY,
  flow_id UUID NOT NULL REFERENCES oauth_flows(id),
  user_id UUID NOT NULL REFERENCES users(id),
  state VARCHAR(64) NOT NULL,
  client_state VARCHAR(128),
  redirect_uri TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_codes(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS email_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  purpose VARCHAR(30) NOT NULL,               -- verify_email | reset_password | change_email
  token_hash VARCHAR(64) NOT NULL,            -- SHA-256ハッシュのみ保存（平文は保存しない）
  new_email VARCHAR(320),                     -- change_email 用の新アドレス
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_email_tokens_hash ON email_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_email_tokens_expires ON email_tokens(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id),
  event VARCHAR(50) NOT NULL,
  ip_address INET,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event ON audit_logs(event, created_at DESC);

-- 既存DB向けマイグレーション（冪等）
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS provider VARCHAR(32) NOT NULL DEFAULT 'google';
-- メール認証ユーザー間でのみメールアドレスを一意にする。
-- OAuth専用ユーザー（password_hash IS NULL）は対象外のため、
-- 同一メールの OAuth アカウントと内部アカウントは自動統合されず共存できる。
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_credential_email
  ON users (lower(email)) WHERE password_hash IS NOT NULL AND deleted_at IS NULL;
