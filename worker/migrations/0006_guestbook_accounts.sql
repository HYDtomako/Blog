CREATE TABLE guestbook_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  UNIQUE (provider, subject)
);

CREATE TABLE guestbook_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES guestbook_accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX idx_guestbook_sessions_expiry ON guestbook_sessions (expires);

CREATE TABLE guestbook_oauth_flows (
  state TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  verifier TEXT NOT NULL,
  return_path TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX idx_guestbook_oauth_flows_expiry ON guestbook_oauth_flows (expires);

ALTER TABLE guestbook_messages ADD COLUMN display_name TEXT;
