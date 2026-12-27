-- ============================================================================
-- DRAFT ONLY — NOT APPLIED TO PRODUCTION D1
-- ============================================================================
-- This schema is a design draft for a potential future Cloudflare D1 shadow
-- store for White Analysis fast paper-exit monitoring.
--
-- DO NOT place this file in drizzle/ and DO NOT apply it to production D1
-- without first reconciling this GitHub repository with the private panel v31
-- codebase.
--
-- Isolation requirements:
--   - Separate tables from white_paper, white_testnet, and white_testnet_auto.
--   - Shadow records are SIMULATIONS (is_simulated = 1, is_real_execution = 0).
--   - Binance REST bookTicker does NOT return a server timestamp
--     (server_timestamp_available = 0).
--   - No position key may be synthesized from basis/ATR similarity.
-- ============================================================================

CREATE TABLE IF NOT EXISTS shadow_leases (
  lock_key TEXT PRIMARY KEY NOT NULL,
  owner_run_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_generation INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT NOT NULL DEFAULT '',
  prior_owner_run_id TEXT
);

CREATE TABLE IF NOT EXISTS shadow_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  quote_status TEXT,
  open_positions INTEGER NOT NULL DEFAULT 0,
  evaluated INTEGER NOT NULL DEFAULT 0,
  triggered INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  gaps INTEGER NOT NULL DEFAULT 0,
  error_reason TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shadow_runs_scope
  ON shadow_runs (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS shadow_positions (
  position_key TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  buy_order_id TEXT NOT NULL,
  identity_source TEXT NOT NULL,
  peak_bid REAL,
  protect_json TEXT,
  partial_closed_event_id TEXT,
  full_closed_event_id TEXT,
  last_quote_at INTEGER,
  last_bid REAL,
  last_ask REAL,
  last_bid_qty REAL,
  status TEXT NOT NULL DEFAULT 'open',
  first_seen_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_shadow_positions_scope
  ON shadow_positions (account_id, experiment_id, symbol, status);

CREATE TABLE IF NOT EXISTS shadow_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  position_key TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT,
  event_type TEXT NOT NULL,
  rule TEXT,
  triggered_at INTEGER NOT NULL,
  requested_at INTEGER,
  received_at INTEGER,
  quote_age_ms INTEGER,
  roundtrip_ms INTEGER,
  server_timestamp_available INTEGER NOT NULL DEFAULT 0,
  bid REAL,
  ask REAL,
  bid_qty REAL,
  estimated_fill_price REAL,
  estimated_fill_verified INTEGER,
  fill_verification_reason TEXT,
  fee REAL,
  amount REAL,
  basis REAL,
  estimated_net_profit REAL,
  partial INTEGER NOT NULL DEFAULT 0,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_events_scope
  ON shadow_events (account_id, experiment_id, triggered_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_events_position
  ON shadow_events (position_key, triggered_at DESC);

CREATE TABLE IF NOT EXISTS shadow_price_samples (
  sample_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  position_key TEXT NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  requested_at INTEGER,
  received_at INTEGER NOT NULL,
  quote_age_ms INTEGER,
  roundtrip_ms INTEGER,
  server_timestamp_available INTEGER NOT NULL DEFAULT 0,
  bid REAL NOT NULL,
  ask REAL,
  bid_qty REAL,
  peak_bid REAL,
  active_stop REAL,
  trailing INTEGER NOT NULL DEFAULT 0,
  net_profit_estimate REAL,
  execution_verified INTEGER,
  fill_verification_reason TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_samples_position
  ON shadow_price_samples (position_key, received_at DESC);

CREATE TABLE IF NOT EXISTS shadow_data_gaps (
  gap_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT,
  position_key TEXT,
  started_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  http_status INTEGER,
  retry_at INTEGER,
  details_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_gaps_scope
  ON shadow_data_gaps (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS shadow_hourly_exits (
  exit_id TEXT PRIMARY KEY NOT NULL,
  position_key TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  order_id TEXT NOT NULL,
  identity_status TEXT NOT NULL,
  side TEXT NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0,
  price REAL,
  amount REAL,
  fee REAL,
  realized REAL,
  reason TEXT,
  executed_at INTEGER,
  candle INTEGER,
  recorded_at INTEGER NOT NULL,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shadow_hourly_exits_position
  ON shadow_hourly_exits (position_key, executed_at DESC);
