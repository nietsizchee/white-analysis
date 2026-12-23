CREATE TABLE white_paper (
  workspace TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  portfolio TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE white_testnet (
  request_id TEXT PRIMARY KEY NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  quote_amount REAL NOT NULL,
  response TEXT
);
