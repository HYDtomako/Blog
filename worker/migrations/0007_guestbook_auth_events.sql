CREATE TABLE guestbook_auth_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT REFERENCES guestbook_accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('register', 'login')),
  provider TEXT NOT NULL CHECK (provider IN ('password', 'github', 'qq')),
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed')),
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((outcome = 'success' AND reason IS NULL) OR (outcome = 'failed' AND reason IS NOT NULL))
);

CREATE INDEX idx_guestbook_auth_action ON guestbook_auth_events (action, id);
CREATE INDEX idx_guestbook_auth_outcome ON guestbook_auth_events (outcome, id);
CREATE INDEX idx_guestbook_auth_account ON guestbook_auth_events (account_id, id);

-- Keep each successful event in the same transaction as the account or session it records.
CREATE TRIGGER guestbook_auth_register
AFTER INSERT ON guestbook_accounts
BEGIN
  INSERT INTO guestbook_auth_events (account_id, action, provider, outcome)
  VALUES (NEW.id, 'register', NEW.provider, 'success');
END;

CREATE TRIGGER guestbook_auth_login
AFTER INSERT ON guestbook_sessions
BEGIN
  INSERT INTO guestbook_auth_events (account_id, action, provider, outcome)
  SELECT NEW.account_id, 'login', provider, 'success'
  FROM guestbook_accounts WHERE id = NEW.account_id;
END;
