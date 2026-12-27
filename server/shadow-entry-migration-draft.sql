-- ============================================================================
-- DRAFT ONLY — NOT APPLIED TO PRODUCTION D1
-- ============================================================================
-- Additive migration draft for the White Analysis fast paper ENTRY shadow
-- experiment on a private Cloudflare Worker/D1 panel (v34+).
--
-- DO NOT apply to production D1. DO NOT place in drizzle/ without reconciling
-- with the private panel codebase first.
--
-- Isolation requirements:
--   - Separate tables from white_paper, white_testnet, white_testnet_auto,
--     white_cloud, and all existing entry/exit shadow tables.
--   - All shadow records are SIMULATIONS (is_simulated = 1, is_real_execution = 0).
--   - Browser-sourced quotes/candles are labeled server_quote_verified = 0
--     and browser_simulation = 1. The server must NOT claim real price
--     verification for browser-submitted data.
--   - No position key may be synthesized from basis/ATR similarity.
--   - TTL: shadow runs and signals expire after 7 days (604800 seconds).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Shadow entry runtime state (atomic CAS persistence — single row per scope)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_runtime (
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  last_5m_boundary INTEGER NOT NULL,
  last_scan_hash TEXT NOT NULL,
  state_json TEXT NOT NULL,
  report_json TEXT,
  updated_at INTEGER NOT NULL,
  ttl_expires_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, experiment_id)
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_runtime_ttl
  ON shadow_entry_runtime (ttl_expires_at);

-- ---------------------------------------------------------------------------
-- Shadow entry experiment state (per account + experiment scope)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_state (
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  cash REAL NOT NULL DEFAULT 1000,
  realized REAL NOT NULL DEFAULT 0,
  fees REAL NOT NULL DEFAULT 0,
  profile_json TEXT,
  session_json TEXT,
  marks_json TEXT,
  evaluations INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  last_success_at INTEGER,
  last_failure_json TEXT,
  updated_at INTEGER NOT NULL,
  ttl_expires_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, experiment_id)
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_state_ttl
  ON shadow_entry_state (ttl_expires_at);

-- ---------------------------------------------------------------------------
-- Shadow entry runs (one row per evaluation cycle)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  quote_status TEXT,
  evaluated INTEGER NOT NULL DEFAULT 0,
  signals INTEGER NOT NULL DEFAULT 0,
  buys INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  gaps INTEGER NOT NULL DEFAULT 0,
  error_reason TEXT,
  source TEXT NOT NULL DEFAULT 'browser',  -- 'browser' | 'worker' | 'local'
  server_quote_verified INTEGER NOT NULL DEFAULT 0,
  browser_simulation INTEGER NOT NULL DEFAULT 1,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT,
  ttl_expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_runs_scope
  ON shadow_entry_runs (account_id, experiment_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_runs_ttl
  ON shadow_entry_runs (ttl_expires_at);

-- ---------------------------------------------------------------------------
-- Shadow entry signals (buy/reject decisions per symbol per 5m close)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_signals (
  signal_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  signal_at INTEGER NOT NULL,
  candle_closed_at INTEGER,
  fast_closed_at INTEGER,
  status TEXT NOT NULL,  -- 'shadow_buy' | 'rejected' | 'skipped'
  reason TEXT,
  detail TEXT,
  reference_price REAL,
  live_bid REAL,
  live_ask REAL,
  live_ask_qty REAL,
  server_quote_verified INTEGER NOT NULL DEFAULT 0,
  browser_simulation INTEGER NOT NULL DEFAULT 1,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  ttl_expires_at INTEGER NOT NULL,
  UNIQUE (account_id, experiment_id, symbol, candle_closed_at)
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_signals_scope
  ON shadow_entry_signals (account_id, experiment_id, signal_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_signals_ttl
  ON shadow_entry_signals (ttl_expires_at);

-- ---------------------------------------------------------------------------
-- Shadow entry positions (open/closed shadow positions)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_positions (
  position_key TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  candle_closed_at INTEGER,
  opened_at INTEGER NOT NULL,
  amount REAL NOT NULL,
  basis REAL NOT NULL,
  atr REAL NOT NULL,
  entry_price REAL,
  fill_price REAL,
  fee REAL,
  budget REAL,
  peak_bid REAL,
  strategies_json TEXT,
  protect_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',  -- 'open' | 'closed'
  exit_json TEXT,
  closed_at INTEGER,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  ttl_expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_positions_scope
  ON shadow_entry_positions (account_id, experiment_id, status);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_positions_ttl
  ON shadow_entry_positions (ttl_expires_at);

-- ---------------------------------------------------------------------------
-- Shadow entry leases (distributed lock for overlapping scan prevention)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_leases (
  lock_key TEXT PRIMARY KEY NOT NULL,
  owner_run_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_generation INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT NOT NULL DEFAULT '',
  prior_owner_run_id TEXT
);

-- ---------------------------------------------------------------------------
-- Shadow entry scan submissions (browser -> worker ingest log)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shadow_entry_scan_ingest (
  ingest_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'browser',
  server_quote_verified INTEGER NOT NULL DEFAULT 0,
  browser_simulation INTEGER NOT NULL DEFAULT 1,
  scan_hash TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  symbol_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,  -- 'accepted' | 'rejected' | 'duplicate'
  reject_reason TEXT,
  ttl_expires_at INTEGER NOT NULL,
  UNIQUE (account_id, experiment_id, scan_hash)
);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_ingest_scope
  ON shadow_entry_scan_ingest (account_id, experiment_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_entry_ingest_ttl
  ON shadow_entry_scan_ingest (ttl_expires_at);
