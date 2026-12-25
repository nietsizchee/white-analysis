CREATE TABLE white_futures_portfolio (
  workspace TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL CHECK (json_valid(state_json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace, portfolio_id)
);
--> statement-breakpoint
CREATE TABLE white_futures_ledger (
  workspace TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  trade_id TEXT NOT NULL,
  event_time INTEGER NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('open', 'close', 'funding', 'stop', 'liquidation')),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  PRIMARY KEY (workspace, portfolio_id, trade_id),
  FOREIGN KEY (workspace, portfolio_id)
    REFERENCES white_futures_portfolio (workspace, portfolio_id)
);
--> statement-breakpoint
CREATE INDEX white_futures_ledger_time
  ON white_futures_ledger (workspace, portfolio_id, event_time DESC);
--> statement-breakpoint
CREATE TRIGGER white_futures_ledger_no_update
  BEFORE UPDATE ON white_futures_ledger
  BEGIN
    SELECT RAISE(ABORT, 'Futures ledger is append-only');
  END;
--> statement-breakpoint
CREATE TRIGGER white_futures_ledger_no_delete
  BEFORE DELETE ON white_futures_ledger
  BEGIN
    SELECT RAISE(ABORT, 'Futures ledger is append-only');
  END;
