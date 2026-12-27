-- ============================================================================
-- DRAFT ONLY — NOT APPLIED TO PRODUCTION D1
-- ============================================================================
-- Worker-compatible Cloudflare D1 schema draft for the immutable analysis
-- journal, scan coverage/metadata, and 1h/4h/24h follow-ups.
--
-- DO NOT place in drizzle/ and DO NOT apply to production D1 without an
-- explicit migration and reconciliation with private panel v31.
--
-- Only separate analysis_* tables are defined here. No statement in this
-- schema touches white_paper, white_testnet, or white_testnet_auto.
-- Missing metrics remain SQL NULL (never fabricated as 0).
-- Old rows keep their original source_code_version/collection_period because
-- all journal writes are insert-once conflicts; follow-up updates never touch
-- provenance columns.
-- ============================================================================

CREATE TABLE IF NOT EXISTS analysis_scans (
  scan_key TEXT PRIMARY KEY NOT NULL, -- experiment_id:scan_time
  experiment_id TEXT NOT NULL,
  scan_time INTEGER NOT NULL,
  quoted_at INTEGER,
  decision_time INTEGER,
  source_code_version TEXT NOT NULL,
  collection_period TEXT NOT NULL,
  coverage_json TEXT,                 -- exact adapter coverage object or NULL
  metrics_json TEXT,                  -- per-symbol metrics snapshot or NULL
  report_json TEXT,                   -- conflicts/executions/gaps payload or NULL
  UNIQUE (experiment_id, scan_time)
);

CREATE INDEX IF NOT EXISTS idx_analysis_scans_scope
  ON analysis_scans (experiment_id, scan_time DESC);

CREATE TABLE IF NOT EXISTS analysis_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL, -- experiment_id:scan_time:symbol:strategy
  experiment_id TEXT NOT NULL,
  scan_time INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  strategy TEXT NOT NULL,
  decision TEXT,
  reject_reason TEXT,
  score REAL,
  entry_price REAL,
  fee_rate REAL,
  slippage_rate REAL,
  volume_24h REAL,
  btc_15m_change_pct REAL,
  eth_15m_change_pct REAL,
  rvol_5m REAL,
  rvol_15m REAL,
  ema21_distance_pct REAL,
  ema21_reference_json TEXT,
  vwap_distance_pct REAL,
  vwap_reference_json TEXT,
  market_breadth REAL,
  data_time INTEGER,
  decision_time INTEGER,
  missing_data_json TEXT NOT NULL,
  journal_snapshot_json TEXT,
  source_code_version TEXT NOT NULL,
  collection_period TEXT NOT NULL,
  UNIQUE (experiment_id, scan_time, symbol, strategy)
);

CREATE INDEX IF NOT EXISTS idx_analysis_candidates_scope
  ON analysis_candidates (experiment_id, scan_time DESC, symbol);

CREATE INDEX IF NOT EXISTS idx_analysis_candidates_period
  ON analysis_candidates (experiment_id, collection_period, scan_time DESC);

CREATE TABLE IF NOT EXISTS analysis_followups (
  followup_id TEXT PRIMARY KEY NOT NULL, -- candidate_id:<horizon>h
  candidate_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  scan_time INTEGER NOT NULL,
  decision_time INTEGER,
  symbol TEXT NOT NULL,
  strategy TEXT NOT NULL,
  horizon_hours INTEGER NOT NULL CHECK (horizon_hours IN (1, 4, 24)),
  target_time INTEGER NOT NULL,
  target_candle_open_time INTEGER,
  target_candle_close_time INTEGER,
  entry_price REAL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'recorded', 'missing')),
  close_price REAL,
  candle_open_time INTEGER,
  candle_close_time INTEGER,
  observed_at INTEGER,
  return_pct REAL,
  missing_reason TEXT,
  source_code_version TEXT NOT NULL,
  collection_period TEXT NOT NULL,
  UNIQUE (candidate_id, horizon_hours),
  FOREIGN KEY (candidate_id) REFERENCES analysis_candidates (candidate_id)
);

CREATE INDEX IF NOT EXISTS idx_analysis_followups_due
  ON analysis_followups (experiment_id, status, target_candle_close_time ASC);

CREATE INDEX IF NOT EXISTS idx_analysis_followups_candidate_due
  ON analysis_followups (status, target_time ASC, followup_id ASC);
