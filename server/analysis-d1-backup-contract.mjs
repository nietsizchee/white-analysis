// AKELMA D1 — güvenli D1 yedekleme ve geri yükleme sözleşmesi.
//
// Saf, senkron ve bağımlılıksızdır: Node built-in'i, dosya sistemi, SQLite,
// ağ veya canlı D1 bağlantısı kullanmaz. Worker tarafına endpoint eklenmez.
// Bu modül yalnız sentetik/indirilmiş bir D1 anlık görüntüsünün sözleşmesini,
// manifest bütünlüğünü, batch planının teorik uygunluğunu ve yerel portföy
// mutabakatını doğrular. Gerçek sağlayıcı dışa aktarımı olmadan canlı yedek
// doğrulanmış sayılmaz; canlı durum daima BLOCKED kalır.

export const ANALYSIS_D1_BACKUP_VERSION = "analysis-d1-backup-v1";
export const ANALYSIS_D1_BACKUP_SNAPSHOT_FORMAT = "analysis-d1-backup-snapshot-v1";
export const ANALYSIS_D1_BACKUP_MANIFEST_FORMAT = "analysis-d1-backup-manifest-v1";
export const ANALYSIS_D1_BACKUP_RECONCILIATION_VERSION = "analysis-d1-reconciliation-v1";

export const D1_BACKUP_STATUS = Object.freeze({
  OK: "OK",
  BLOCKED: "BLOCKED",
});

export const D1_BACKUP_SAFETY = Object.freeze({
  readOnly: true,
  liveD1Access: false,
  providerExportCalled: false,
  liveWorkerEndpointAdded: false,
  workerNodeSqliteDependency: false,
  canTrade: false,
  canPromote: false,
  liveLearning: false,
  automaticDecision: false,
  realOrder: false,
  darkAnalysis: false,
  extraBudgetUsdtExact: "0",
  realBackupEncryptedInProviderOnly: true,
  syntheticOnlyInThisRepository: true,
  liveProviderExportVerified: false,
  liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
  releaseStatus: D1_BACKUP_STATUS.BLOCKED,
});

export const D1_BACKUP_POLICY = Object.freeze({
  overwriteOriginal: false,
  overwriteExistingTarget: false,
  defaultDryRun: true,
  separateRestoreTarget: true,
  fullFileChecksum: true,
  paginationMergeAllowed: false,
  providerConsistencyRequired: true,
  liveProviderExportVerifiedInThisPrototype: false,
  liveReleaseStatusWithoutRealExport: D1_BACKUP_STATUS.BLOCKED,
});

// ---------------------------------------------------------------------------
// Canonical JSON + SHA-256 (pure, Worker-compatible)
// ---------------------------------------------------------------------------
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonicalValue(value[key])]));
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(canonicalValue(value));
}

const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value, bits) {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

export function sha256BytesHex(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input));
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = BigInt(bytes.length) * 8n;
  view.setUint32(paddedLength - 8, Number((bitLength >> 32n) & 0xffffffffn));
  view.setUint32(paddedLength - 4, Number(bitLength & 0xffffffffn));

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) schedule[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const w15 = schedule[index - 15];
      const w2 = schedule[index - 2];
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0;
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[index] + schedule[index]) >>> 0;
      const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(value => value.toString(16).padStart(8, "0"))
    .join("");
}

export function sha256Hex(text) {
  return sha256BytesHex(new TextEncoder().encode(String(text)));
}

export function sha256Stable(value) {
  return sha256Hex(stableStringify(value));
}

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function nonNegativeInteger(value) {
  const number = safeInteger(value);
  return number !== null && number >= 0 ? number : null;
}

function validIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function validSnapshotTime(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0;
  if (typeof value !== "string" || !value.trim()) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

function validSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function addIssue(issues, code, table = null) {
  const item = table === null ? { code } : { code, table };
  if (!issues.some(existing => existing.code === item.code && existing.table === item.table)) issues.push(item);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Reference synthetic schema (NOT private v36 production schema)
// ---------------------------------------------------------------------------
const REFERENCE_TABLES = [
  {
    name: "portfolios",
    sql: `CREATE TABLE IF NOT EXISTS portfolios (
  portfolio_id TEXT PRIMARY KEY NOT NULL,
  identity_key TEXT NOT NULL UNIQUE,
  base_currency TEXT NOT NULL CHECK (base_currency IN ('USDT', 'BTC')),
  starting_cash TEXT NOT NULL,
  risk_factor REAL NOT NULL CHECK (risk_factor > 0),
  ledger_sequence INTEGER NOT NULL CHECK (ledger_sequence >= 0),
  current_revision INTEGER NOT NULL CHECK (current_revision >= 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (archived = 0 OR archived_at IS NOT NULL)
)`,
    columns: [
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "identity_key", type: "TEXT", notNull: true, defaultValue: null },
      { name: "base_currency", type: "TEXT", notNull: true, defaultValue: null },
      { name: "starting_cash", type: "TEXT", notNull: true, defaultValue: null },
      { name: "risk_factor", type: "REAL", notNull: true, defaultValue: null },
      { name: "ledger_sequence", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "current_revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "archived", type: "INTEGER", notNull: true, defaultValue: "0" },
      { name: "archived_at", type: "INTEGER", notNull: false, defaultValue: null },
      { name: "created_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["portfolio_id"],
    foreignKeys: [],
    uniqueConstraints: [{ columns: ["identity_key"] }],
    checkConstraints: [
      { expression: "base_currency IN ('USDT', 'BTC')" },
      { expression: "risk_factor > 0" },
      { expression: "ledger_sequence >= 0" },
      { expression: "current_revision >= 0" },
      { expression: "archived IN (0, 1)" },
      { expression: "archived = 0 OR archived_at IS NOT NULL" },
    ],
  },
  {
    name: "portfolio_cash",
    sql: `CREATE TABLE IF NOT EXISTS portfolio_cash (
  portfolio_id TEXT PRIMARY KEY NOT NULL,
  free_cash TEXT NOT NULL,
  reserved_cash TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "free_cash", type: "TEXT", notNull: true, defaultValue: null },
      { name: "reserved_cash", type: "TEXT", notNull: true, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "updated_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["portfolio_id"],
    foreignKeys: [{ columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" }],
    uniqueConstraints: [],
    checkConstraints: [{ expression: "revision >= 0" }],
  },
  {
    name: "trades",
    sql: `CREATE TABLE IF NOT EXISTS trades (
  trade_id TEXT PRIMARY KEY NOT NULL,
  portfolio_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  symbol TEXT NOT NULL,
  qty TEXT NOT NULL,
  limit_price TEXT NOT NULL,
  note TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  recorded_at INTEGER NOT NULL,
  UNIQUE (portfolio_id, order_id),
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "trade_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "order_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "side", type: "TEXT", notNull: true, defaultValue: null },
      { name: "symbol", type: "TEXT", notNull: true, defaultValue: null },
      { name: "qty", type: "TEXT", notNull: true, defaultValue: null },
      { name: "limit_price", type: "TEXT", notNull: true, defaultValue: null },
      { name: "note", type: "TEXT", notNull: false, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "recorded_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["trade_id"],
    foreignKeys: [{ columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" }],
    uniqueConstraints: [{ columns: ["portfolio_id", "order_id"] }],
    checkConstraints: [{ expression: "side IN ('buy', 'sell')" }, { expression: "revision >= 0" }],
  },
  {
    name: "fills",
    sql: `CREATE TABLE IF NOT EXISTS fills (
  fill_id TEXT PRIMARY KEY NOT NULL,
  trade_id TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  fill_index INTEGER NOT NULL CHECK (fill_index >= 1),
  qty TEXT NOT NULL,
  price TEXT NOT NULL,
  commission_usdt TEXT NOT NULL,
  fee_asset TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  executed_at INTEGER NOT NULL,
  UNIQUE (trade_id, fill_index),
  FOREIGN KEY (trade_id) REFERENCES trades (trade_id) ON DELETE RESTRICT,
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "fill_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "trade_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "fill_index", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "qty", type: "TEXT", notNull: true, defaultValue: null },
      { name: "price", type: "TEXT", notNull: true, defaultValue: null },
      { name: "commission_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "fee_asset", type: "TEXT", notNull: false, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "executed_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["fill_id"],
    foreignKeys: [
      { columns: ["trade_id"], referencedTable: "trades", referencedColumns: ["trade_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
      { columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
    ],
    uniqueConstraints: [{ columns: ["trade_id", "fill_index"] }],
    checkConstraints: [{ expression: "fill_index >= 1" }, { expression: "revision >= 0" }],
  },
  {
    name: "lots",
    sql: `CREATE TABLE IF NOT EXISTS lots (
  lot_id TEXT PRIMARY KEY NOT NULL,
  portfolio_id TEXT NOT NULL,
  buy_trade_id TEXT NOT NULL UNIQUE,
  symbol TEXT NOT NULL,
  opened_qty TEXT NOT NULL,
  remaining_qty TEXT NOT NULL,
  cost_basis_usdt TEXT NOT NULL,
  remaining_cost_usdt TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  opened_at INTEGER NOT NULL,
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT,
  FOREIGN KEY (buy_trade_id) REFERENCES trades (trade_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "lot_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "buy_trade_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "symbol", type: "TEXT", notNull: true, defaultValue: null },
      { name: "opened_qty", type: "TEXT", notNull: true, defaultValue: null },
      { name: "remaining_qty", type: "TEXT", notNull: true, defaultValue: null },
      { name: "cost_basis_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "remaining_cost_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "opened_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["lot_id"],
    foreignKeys: [
      { columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
      { columns: ["buy_trade_id"], referencedTable: "trades", referencedColumns: ["trade_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
    ],
    uniqueConstraints: [{ columns: ["buy_trade_id"] }],
    checkConstraints: [{ expression: "revision >= 0" }],
  },
  {
    name: "accounting_entries",
    sql: `CREATE TABLE IF NOT EXISTS accounting_entries (
  entry_id TEXT PRIMARY KEY NOT NULL,
  portfolio_id TEXT NOT NULL,
  trade_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('realized')),
  realized_gross_usdt TEXT NOT NULL,
  commission_usdt TEXT NOT NULL,
  realized_net_usdt TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  recorded_at INTEGER NOT NULL,
  UNIQUE (trade_id, kind),
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT,
  FOREIGN KEY (trade_id) REFERENCES trades (trade_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "entry_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "trade_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "symbol", type: "TEXT", notNull: true, defaultValue: null },
      { name: "kind", type: "TEXT", notNull: true, defaultValue: null },
      { name: "realized_gross_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "commission_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "realized_net_usdt", type: "TEXT", notNull: true, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "recorded_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["entry_id"],
    foreignKeys: [
      { columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
      { columns: ["trade_id"], referencedTable: "trades", referencedColumns: ["trade_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" },
    ],
    uniqueConstraints: [{ columns: ["trade_id", "kind"] }],
    checkConstraints: [{ expression: "kind IN ('realized')" }, { expression: "revision >= 0" }],
  },
  {
    name: "revisions",
    sql: `CREATE TABLE IF NOT EXISTS revisions (
  revision_id TEXT PRIMARY KEY NOT NULL,
  portfolio_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  entity_table TEXT NOT NULL CHECK (entity_table IN ('portfolios', 'portfolio_cash', 'trades', 'fills', 'lots', 'accounting_entries', 'archives')),
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('applied', 'archived')),
  recorded_at INTEGER NOT NULL,
  UNIQUE (portfolio_id, revision),
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "revision_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "entity_table", type: "TEXT", notNull: true, defaultValue: null },
      { name: "entity_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "status", type: "TEXT", notNull: true, defaultValue: null },
      { name: "recorded_at", type: "INTEGER", notNull: true, defaultValue: null },
    ],
    primaryKey: ["revision_id"],
    foreignKeys: [{ columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" }],
    uniqueConstraints: [{ columns: ["portfolio_id", "revision"] }],
    checkConstraints: [
      { expression: "revision >= 0" },
      { expression: "entity_table IN ('portfolios', 'portfolio_cash', 'trades', 'fills', 'lots', 'accounting_entries', 'archives')" },
      { expression: "status IN ('applied', 'archived')" },
    ],
  },
  {
    name: "archives",
    sql: `CREATE TABLE IF NOT EXISTS archives (
  archive_id TEXT PRIMARY KEY NOT NULL,
  portfolio_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  archived_at INTEGER NOT NULL,
  summary_sha256 TEXT NOT NULL CHECK (length(summary_sha256) = 64),
  UNIQUE (portfolio_id, revision),
  FOREIGN KEY (portfolio_id) REFERENCES portfolios (portfolio_id) ON DELETE RESTRICT
)`,
    columns: [
      { name: "archive_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "portfolio_id", type: "TEXT", notNull: true, defaultValue: null },
      { name: "revision", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "archived_at", type: "INTEGER", notNull: true, defaultValue: null },
      { name: "summary_sha256", type: "TEXT", notNull: true, defaultValue: null },
    ],
    primaryKey: ["archive_id"],
    foreignKeys: [{ columns: ["portfolio_id"], referencedTable: "portfolios", referencedColumns: ["portfolio_id"], onDelete: "RESTRICT", onUpdate: "NO ACTION" }],
    uniqueConstraints: [{ columns: ["portfolio_id", "revision"] }],
    checkConstraints: [{ expression: "revision >= 0" }, { expression: "length(summary_sha256) = 64" }],
  },
];

const REFERENCE_INDEXES = [
  { name: "idx_trades_portfolio_recorded", table: "trades", unique: false, columns: ["portfolio_id", "recorded_at"], sql: "CREATE INDEX IF NOT EXISTS idx_trades_portfolio_recorded ON trades (portfolio_id, recorded_at)" },
  { name: "idx_fills_trade_index", table: "fills", unique: false, columns: ["trade_id", "fill_index"], sql: "CREATE INDEX IF NOT EXISTS idx_fills_trade_index ON fills (trade_id, fill_index)" },
  { name: "idx_lots_portfolio_symbol", table: "lots", unique: false, columns: ["portfolio_id", "symbol", "opened_at"], sql: "CREATE INDEX IF NOT EXISTS idx_lots_portfolio_symbol ON lots (portfolio_id, symbol, opened_at)" },
  { name: "idx_accounting_portfolio_recorded", table: "accounting_entries", unique: false, columns: ["portfolio_id", "recorded_at"], sql: "CREATE INDEX IF NOT EXISTS idx_accounting_portfolio_recorded ON accounting_entries (portfolio_id, recorded_at)" },
  { name: "idx_revisions_portfolio_revision", table: "revisions", unique: false, columns: ["portfolio_id", "revision"], sql: "CREATE INDEX IF NOT EXISTS idx_revisions_portfolio_revision ON revisions (portfolio_id, revision)" },
  { name: "idx_archives_portfolio_revision", table: "archives", unique: false, columns: ["portfolio_id", "revision"], sql: "CREATE INDEX IF NOT EXISTS idx_archives_portfolio_revision ON archives (portfolio_id, revision)" },
];

const REFERENCE_STATEMENTS = [
  ...REFERENCE_TABLES.map(table => ({ kind: "table", name: table.name, sql: table.sql })),
  ...REFERENCE_INDEXES.map(index => ({ kind: "index", name: index.name, table: index.table, sql: index.sql })),
];

export const D1_BACKUP_REFERENCE_SCHEMA = deepFreeze({
  version: "analysis-d1-reference-schema-v1",
  tables: REFERENCE_TABLES,
  indexes: REFERENCE_INDEXES,
  statements: REFERENCE_STATEMENTS,
});

// Fixed allowlist: every supported snapshot SELECT is declared here. Any
// other statement, pagination or write is refused before execution.
export const D1_BACKUP_TABLE_CATALOG = deepFreeze(REFERENCE_TABLES.map(table => ({
  name: table.name,
  columns: table.columns.map(column => column.name),
  orderBy: table.primaryKey,
  selectSql: `SELECT ${table.columns.map(column => `"${column.name}"`).join(", ")} FROM "${table.name}" ORDER BY ${table.primaryKey.map(column => `"${column}"`).join(", ")}`,
})));

export const D1_BACKUP_ALLOWED_SELECT_SQL = deepFreeze(D1_BACKUP_TABLE_CATALOG.map(entry => entry.selectSql));

// ---------------------------------------------------------------------------
// SQL/schema safety
// ---------------------------------------------------------------------------
const FORBIDDEN_SQL_KEYWORDS = /\b(?:ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|EXPLAIN|LOAD_EXTENSION|INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE|TRIGGER|VIEW|VIRTUAL|TEMP|TEMPORARY|SELECT|WITH|UNION|INTERSECT|EXCEPT|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
const SAFE_FK_ACTION = /\bON\s+(?:DELETE|UPDATE)\s+(?:RESTRICT|NO\s+ACTION|CASCADE|SET\s+NULL|SET\s+DEFAULT)\b/gi;

function safeExpression(expression) {
  if (typeof expression !== "string" || !expression.trim() || expression.length > 500) return false;
  if (/[;]|--|\/\*|\*\//.test(expression)) return false;
  const scrubbed = expression.replace(SAFE_FK_ACTION, " ");
  return !FORBIDDEN_SQL_KEYWORDS.test(scrubbed);
}

export function validateSchemaStatement(statement) {
  const issues = [];
  if (!isObject(statement) || !text(statement.sql) || !text(statement.name)) {
    addIssue(issues, "invalid_schema_statement");
    return { ok: false, issues };
  }
  if (!validIdentifier(statement.name)) addIssue(issues, "invalid_schema_name");
  if (statement.kind !== "table" && statement.kind !== "index") {
    addIssue(issues, "invalid_schema_statement_kind");
    return { ok: false, issues };
  }
  let sql = statement.sql.trim();
  if (sql.length > 20_000 || sql.includes("\u0000")) addIssue(issues, "unsafe_sql");
  if (sql.endsWith(";")) sql = sql.slice(0, -1).trimEnd();
  if (sql.includes(";") || /--|\/\*|\*\//.test(sql)) addIssue(issues, "unsafe_sql");
  const scrubbed = sql.replace(SAFE_FK_ACTION, " ");
  if (FORBIDDEN_SQL_KEYWORDS.test(scrubbed)) addIssue(issues, "unsafe_sql");
  if (statement.kind === "table") {
    const match = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/i.exec(sql);
    if (!match) addIssue(issues, "unsafe_sql");
    else if (match[1] !== statement.name) addIssue(issues, "schema_name_mismatch");
    if (!sql.endsWith(")")) addIssue(issues, "unsafe_sql");
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let depth = 0;
    for (const character of withoutStrings) {
      if (character === "(") depth += 1;
      else if (character === ")") depth -= 1;
      if (depth < 0) break;
    }
    if (depth !== 0) addIssue(issues, "unsafe_sql");
    if (/\bAS\s+SELECT\b|\bSELECT\b/i.test(scrubbed)) addIssue(issues, "unsafe_sql");
  } else {
    const match = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+ON\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^()]*)\)$/i.exec(sql);
    if (!match) addIssue(issues, "unsafe_sql");
    else {
      if (match[2] !== statement.name) addIssue(issues, "schema_name_mismatch");
      if (statement.table && match[3] !== statement.table) addIssue(issues, "schema_table_mismatch");
      if (Boolean(match[1]) !== Boolean(statement.unique)) addIssue(issues, "index_uniqueness_mismatch");
      const columns = match[4].split(",").map(part => part.trim().replace(/^"|"$/g, ""));
      if (columns.some(column => !validIdentifier(column))) addIssue(issues, "unsafe_sql");
    }
  }
  return { ok: issues.length === 0, issues };
}

export function validateSchemaDefinition(schema) {
  const issues = [];
  if (!isObject(schema) || !text(schema.version) || !Array.isArray(schema.tables) || !Array.isArray(schema.indexes) || !Array.isArray(schema.statements)) {
    addIssue(issues, "invalid_schema");
    return issues;
  }
  const tableNames = new Set();
  const columnMap = new Map();
  for (const table of schema.tables) {
    if (!isObject(table) || !validIdentifier(table.name)) {
      addIssue(issues, "invalid_schema");
      continue;
    }
    if (tableNames.has(table.name)) addIssue(issues, "duplicate_schema_table", table.name);
    tableNames.add(table.name);
    const statementCheck = validateSchemaStatement({ kind: "table", name: table.name, sql: table.sql });
    for (const issue of statementCheck.issues) addIssue(issues, issue.code, table.name);
    if (!Array.isArray(table.columns) || table.columns.length === 0) {
      addIssue(issues, "invalid_schema_columns", table.name);
      continue;
    }
    const columnNames = [];
    const seenColumns = new Set();
    for (const column of table.columns) {
      if (!isObject(column) || !validIdentifier(column.name) || !["INTEGER", "REAL", "TEXT", "BLOB"].includes(column.type) || typeof column.notNull !== "boolean") {
        addIssue(issues, "invalid_schema_column", table.name);
        continue;
      }
      if (seenColumns.has(column.name)) addIssue(issues, "duplicate_schema_column", table.name);
      seenColumns.add(column.name);
      columnNames.push(column.name);
      if (column.defaultValue !== null && typeof column.defaultValue !== "string") addIssue(issues, "invalid_schema_default", table.name);
    }
    columnMap.set(table.name, columnNames);
    const sql = String(table.sql);
    const checkCount = (sql.match(/\bCHECK\s*\(/gi) ?? []).length;
    let withoutChecks = sql;
    let previousWithoutChecks;
    do {
      previousWithoutChecks = withoutChecks;
      withoutChecks = withoutChecks.replace(/\bCHECK\s*\((?:[^()]|\([^()]*\))*\)/gi, " ");
    } while (withoutChecks !== previousWithoutChecks);
    const uniqueCount = (withoutChecks.match(/\bUNIQUE\b/gi) ?? []).length;
    const fkCount = (withoutChecks.match(/\bFOREIGN\s+KEY\s*\(/gi) ?? []).length;
    const notNullCount = (withoutChecks.match(/\bNOT\s+NULL\b/gi) ?? []).length;
    const pkCount = (withoutChecks.match(/\bPRIMARY\s+KEY\b/gi) ?? []).length;
    if (checkCount !== (Array.isArray(table.checkConstraints) ? table.checkConstraints.length : 0)) addIssue(issues, "schema_constraint_mismatch", table.name);
    if (uniqueCount !== (Array.isArray(table.uniqueConstraints) ? table.uniqueConstraints.length : 0)) addIssue(issues, "schema_constraint_mismatch", table.name);
    if (fkCount !== (Array.isArray(table.foreignKeys) ? table.foreignKeys.length : 0)) addIssue(issues, "schema_constraint_mismatch", table.name);
    if (notNullCount !== table.columns.filter(column => column.notNull).length) addIssue(issues, "schema_constraint_mismatch", table.name);
    if (pkCount !== (Array.isArray(table.primaryKey) && table.primaryKey.length > 0 ? 1 : 0)) addIssue(issues, "schema_constraint_mismatch", table.name);
    if (!Array.isArray(table.primaryKey) || table.primaryKey.length === 0 || table.primaryKey.some(column => !seenColumns.has(column))) addIssue(issues, "invalid_primary_key", table.name);
    for (const constraint of Array.isArray(table.uniqueConstraints) ? table.uniqueConstraints : []) {
      if (!isObject(constraint) || !Array.isArray(constraint.columns) || constraint.columns.length === 0 || constraint.columns.some(column => !seenColumns.has(column))) addIssue(issues, "invalid_unique_constraint", table.name);
    }
    for (const foreignKey of Array.isArray(table.foreignKeys) ? table.foreignKeys : []) {
      if (!isObject(foreignKey) || !Array.isArray(foreignKey.columns) || !Array.isArray(foreignKey.referencedColumns) || !validIdentifier(foreignKey.referencedTable) || foreignKey.columns.length !== foreignKey.referencedColumns.length || foreignKey.columns.some(column => !seenColumns.has(column))) {
        addIssue(issues, "invalid_foreign_key", table.name);
      }
    }
    for (const check of Array.isArray(table.checkConstraints) ? table.checkConstraints : []) {
      if (!isObject(check) || !safeExpression(check.expression)) addIssue(issues, "unsafe_check_constraint", table.name);
    }
  }
  const indexNames = new Set();
  for (const index of schema.indexes) {
    if (!isObject(index) || !validIdentifier(index.name) || !validIdentifier(index.table) || typeof index.unique !== "boolean" || !Array.isArray(index.columns) || index.columns.length === 0) {
      addIssue(issues, "invalid_schema_index");
      continue;
    }
    if (indexNames.has(index.name)) addIssue(issues, "duplicate_schema_index", index.name);
    indexNames.add(index.name);
    const statementCheck = validateSchemaStatement({ kind: "index", name: index.name, table: index.table, unique: index.unique, sql: index.sql });
    for (const issue of statementCheck.issues) addIssue(issues, issue.code, index.name);
    if (!tableNames.has(index.table)) addIssue(issues, "index_unknown_table", index.name);
    else {
      const columns = columnMap.get(index.table) ?? [];
      for (const column of index.columns) if (!columns.includes(column)) addIssue(issues, "index_unknown_column", index.name);
    }
  }
  const tableStatements = schema.statements.filter(statement => statement?.kind === "table");
  const indexStatements = schema.statements.filter(statement => statement?.kind === "index");
  if (tableStatements.length !== schema.tables.length || indexStatements.length !== schema.indexes.length) addIssue(issues, "schema_statement_mismatch");
  for (const statement of schema.statements) {
    const result = validateSchemaStatement(statement);
    for (const issue of result.issues) addIssue(issues, issue.code, statement?.name ?? null);
  }
  for (const table of schema.tables) {
    if (!tableStatements.some(statement => statement.name === table.name && statement.sql === table.sql)) addIssue(issues, "schema_statement_mismatch", table.name);
  }
  for (const index of schema.indexes) {
    if (!indexStatements.some(statement => statement.name === index.name && statement.sql === index.sql && statement.table === index.table)) addIssue(issues, "schema_statement_mismatch", index.name);
  }
  return issues;
}

function deriveConstraints(schema) {
  const constraints = [];
  for (const table of schema.tables) {
    if (table.primaryKey.length) constraints.push({ type: "primary_key", table: table.name, columns: [...table.primaryKey] });
    const notNullColumns = table.columns.filter(column => column.notNull).map(column => column.name);
    if (notNullColumns.length) constraints.push({ type: "not_null", table: table.name, columns: notNullColumns });
    for (const unique of table.uniqueConstraints) constraints.push({ type: "unique", table: table.name, columns: [...unique.columns] });
    for (const foreignKey of table.foreignKeys) constraints.push({
      type: "foreign_key",
      table: table.name,
      columns: [...foreignKey.columns],
      referencedTable: foreignKey.referencedTable,
      referencedColumns: [...foreignKey.referencedColumns],
      onDelete: foreignKey.onDelete ?? "NO ACTION",
      onUpdate: foreignKey.onUpdate ?? "NO ACTION",
    });
    for (const check of table.checkConstraints) constraints.push({ type: "check", table: table.name, expression: check.expression });
  }
  return constraints;
}

export function buildSchemaSummary(schema) {
  const base = {
    version: schema.version,
    tables: clone(schema.tables),
    indexes: clone(schema.indexes),
    statements: clone(schema.statements),
  };
  const constraints = deriveConstraints(schema);
  return {
    ...base,
    constraints,
    schemaSha256: sha256Stable(base),
  };
}

export const D1_BACKUP_REFERENCE_SCHEMA_SHA256 = buildSchemaSummary(D1_BACKUP_REFERENCE_SCHEMA).schemaSha256;

// ---------------------------------------------------------------------------
// Selection catalog / batch plan
// ---------------------------------------------------------------------------
export function validateSelectCatalogStatement(sql) {
  if (typeof sql !== "string") return { ok: false, issues: [{ code: "invalid_select_statement" }] };
  const trimmed = sql.trim();
  if (!D1_BACKUP_ALLOWED_SELECT_SQL.includes(trimmed)) {
    return { ok: false, issues: [{ code: "sql_not_in_allowlist" }] };
  }
  if (!/^SELECT\b/i.test(trimmed) || /[;]|--|\/\*|\*\/|\b(?:LIMIT|OFFSET|INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|ATTACH|DETACH)\b/i.test(trimmed)) {
    return { ok: false, issues: [{ code: "unsafe_select_statement" }] };
  }
  return { ok: true, issues: [] };
}

function positiveSafeInteger(value) {
  const number = safeInteger(value);
  return number !== null && number > 0 ? number : null;
}

export function assessD1BatchExportPlan(input) {
  const issues = [];
  const statements = Array.isArray(input?.statements) ? input.statements : [];
  if (statements.length !== D1_BACKUP_ALLOWED_SELECT_SQL.length) addIssue(issues, "statement_coverage_unproven");
  const seen = new Set();
  for (const sql of statements) {
    const check = validateSelectCatalogStatement(sql);
    if (!check.ok) {
      for (const issue of check.issues) addIssue(issues, issue.code);
      continue;
    }
    if (seen.has(sql.trim())) addIssue(issues, "duplicate_select_statement");
    seen.add(sql.trim());
  }
  if (seen.size !== D1_BACKUP_ALLOWED_SELECT_SQL.length) addIssue(issues, "statement_coverage_unproven");

  const evidence = input?.providerEvidence;
  if (!isObject(evidence)) {
    addIssue(issues, "provider_export_unavailable");
    return {
      status: D1_BACKUP_STATUS.BLOCKED,
      theoreticalSuitability: false,
      issues,
      ...D1_BACKUP_SAFETY,
      liveProviderExportVerified: false,
      liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
    };
  }
  if (evidence.actualExport !== true || !validSha256(evidence.exportArtifactSha256)) addIssue(issues, "provider_export_unavailable");

  const batch = evidence.batchGuarantee;
  if (!isObject(batch) || batch.singleTransaction !== true || batch.documented !== true || !text(batch.evidenceRef)) addIssue(issues, "batch_transaction_unproven");

  const consistency = evidence.snapshotConsistency;
  if (!isObject(consistency) || consistency.proven !== true || !text(consistency.bookmark) || !validSnapshotTime(consistency.snapshotAt)) addIssue(issues, "snapshot_consistency_unproven");

  const limits = evidence.limits;
  if (!isObject(limits) || limits.proven !== true || limits.allWithinLimits !== true) addIssue(issues, "size_limit_unproven");
  else {
    const maxStatements = positiveSafeInteger(limits.maxStatements);
    const maxRowsPerStatement = positiveSafeInteger(limits.maxRowsPerStatement);
    const maxTotalBytes = positiveSafeInteger(limits.maxTotalBytes);
    const actualMaxRowsPerStatement = nonNegativeInteger(limits.actualMaxRowsPerStatement);
    const actualTotalRows = nonNegativeInteger(limits.actualTotalRows);
    const actualTotalBytes = nonNegativeInteger(limits.actualTotalBytes);
    if (maxStatements === null || maxRowsPerStatement === null || maxTotalBytes === null ||
      actualMaxRowsPerStatement === null || actualTotalRows === null || actualTotalBytes === null ||
      statements.length > maxStatements || actualMaxRowsPerStatement > maxRowsPerStatement || actualTotalBytes > maxTotalBytes) {
      addIssue(issues, "size_limit_unproven");
    }
  }

  const coverage = evidence.fullCoverage;
  if (!isObject(coverage) || coverage.proven !== true || coverage.noPagination !== true || coverage.truncated !== false || coverage.complete !== true || !Array.isArray(coverage.tables)) {
    addIssue(issues, "full_coverage_unproven");
  } else {
    const expectedTables = D1_BACKUP_TABLE_CATALOG.map(entry => entry.name);
    const actualTables = coverage.tables.filter(name => typeof name === "string").slice().sort();
    const sortedExpected = expectedTables.slice().sort();
    if (actualTables.length !== sortedExpected.length || actualTables.some((name, index) => name !== sortedExpected[index])) addIssue(issues, "full_coverage_unproven");
  }

  const ok = issues.length === 0;
  return {
    status: ok ? D1_BACKUP_STATUS.OK : D1_BACKUP_STATUS.BLOCKED,
    theoreticalSuitability: ok,
    issues,
    statementCount: statements.length,
    tables: ok ? D1_BACKUP_TABLE_CATALOG.map(entry => entry.name) : [],
    ...D1_BACKUP_SAFETY,
    liveProviderExportVerified: false,
    liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
    note: "Bu değerlendirme yalnız kanıt nesnesine dayalı teorik uygunluktur; prototip canlı D1 veya sağlayıcı çağırmaz.",
  };
}

// ---------------------------------------------------------------------------
// Snapshot validation
// ---------------------------------------------------------------------------
const ALLOWED_COLUMN_TYPES = new Map(D1_BACKUP_REFERENCE_SCHEMA.tables.flatMap(table =>
  table.columns.map(column => [`${table.name}.${column.name}`, column.type])));
const NOT_NULL_COLUMNS = new Map(D1_BACKUP_REFERENCE_SCHEMA.tables.flatMap(table =>
  table.columns.map(column => [`${table.name}.${column.name}`, column.notNull])));
const TABLE_BY_NAME = new Map(D1_BACKUP_REFERENCE_SCHEMA.tables.map(table => [table.name, table]));
const CATALOG_BY_NAME = new Map(D1_BACKUP_TABLE_CATALOG.map(entry => [entry.name, entry]));
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const BLOB_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function cellTypeName(cell) {
  if (!isObject(cell) || typeof cell.t !== "string") return null;
  if (cell.t === "null") return Object.keys(cell).length === 1 ? "null" : null;
  if (!Object.hasOwn(cell, "v") || Object.keys(cell).some(key => key !== "t" && key !== "v")) return null;
  if (cell.t === "integer") {
    const value = cell.v;
    if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)$/.test(value) || value === "-0") return null;
    const parsed = BigInt(value);
    return parsed >= INT64_MIN && parsed <= INT64_MAX ? "integer" : null;
  }
  if (cell.t === "real") {
    if (typeof cell.v !== "string" || !cell.v.trim()) return null;
    const number = Number(cell.v);
    if (!Number.isFinite(number) || Object.is(number, -0)) return null;
    return String(number) === cell.v ? "real" : null;
  }
  if (cell.t === "text") return typeof cell.v === "string" ? "text" : null;
  if (cell.t === "blob") {
    if (typeof cell.v !== "string" || cell.v.length % 4 !== 0) return null;
    return BLOB_BASE64.test(cell.v) ? "blob" : null;
  }
  return null;
}

function validateCellType(tableName, columnName, cell, issues) {
  const tag = cellTypeName(cell);
  if (tag === null) {
    addIssue(issues, "invalid_or_truncated_cell", tableName);
    return null;
  }
  const declared = ALLOWED_COLUMN_TYPES.get(`${tableName}.${columnName}`) ?? null;
  if (tag === "null") {
    if (NOT_NULL_COLUMNS.get(`${tableName}.${columnName}`) === true) addIssue(issues, "null_in_not_null_column", tableName);
    return tag;
  }
  const expectedTag = declared === "INTEGER" ? "integer" : declared === "REAL" ? "real" : declared === "TEXT" ? "text" : declared === "BLOB" ? "blob" : null;
  if (expectedTag !== null && tag !== expectedTag) {
    addIssue(issues, "cell_type_mismatch", tableName);
    return tag;
  }
  return tag;
}

function rowHash(columns, rows) {
  return sha256Stable({ columns, rows });
}

function inventoryForTables(tables) {
  return tables.map(table => ({
    name: table.name,
    columns: [...table.columns],
    rowCount: table.rows.length,
    rowSha256: rowHash(table.columns, table.rows),
  }));
}

function inventoryForPages(tables) {
  return tables.map((table, index) => ({
    index,
    table: table.name,
    rowCount: table.rows.length,
    rowSha256: rowHash(table.columns, table.rows),
  }));
}

function cellToValue(cell) {
  if (cell.t === "null") return null;
  if (cell.t === "integer") return BigInt(cell.v);
  if (cell.t === "real") return Number(cell.v);
  if (cell.t === "text") return cell.v;
  return cell.v;
}

export function createSnapshot({ header, schema, tables }) {
  const pages = inventoryForPages(tables);
  const capture = {
    mode: header?.synthetic === true ? "synthetic-single-batch" : "single-batch-transaction",
    complete: true,
    pageCount: pages.length,
    pages,
    pagesSha256: sha256Stable(pages),
  };
  return {
    format: ANALYSIS_D1_BACKUP_SNAPSHOT_FORMAT,
    header: clone(header),
    schema: clone(schema),
    tables: clone(tables),
    capture,
  };
}

function validateSnapshotCore(snapshot) {
  const issues = [];
  if (!isObject(snapshot) || snapshot.format !== ANALYSIS_D1_BACKUP_SNAPSHOT_FORMAT) {
    addIssue(issues, "invalid_snapshot_format");
    return issues;
  }
  const header = snapshot.header;
  if (!isObject(header)) addIssue(issues, "invalid_snapshot_header");
  else {
    if (!text(header.sourceId)) addIssue(issues, "missing_source_id");
    if (!text(header.databaseId)) addIssue(issues, "missing_database_id");
    if (!validSnapshotTime(header.snapshotAt)) addIssue(issues, "missing_snapshot_time");
    if (!text(header.providerBookmark)) addIssue(issues, "missing_provider_bookmark");
    if (nonNegativeInteger(header.revision) === null) addIssue(issues, "invalid_revision");
    if (typeof header.synthetic !== "boolean") addIssue(issues, "invalid_synthetic_flag");
    if (header.synthetic === false) {
      const plan = assessD1BatchExportPlan({ statements: D1_BACKUP_ALLOWED_SELECT_SQL, providerEvidence: header.providerEvidence });
      if (plan.status !== D1_BACKUP_STATUS.OK) addIssue(issues, "provider_consistency_unproven");
    } else if (header.providerEvidence !== null && header.providerEvidence !== undefined) {
      addIssue(issues, "unexpected_provider_evidence");
    }
    if (Object.hasOwn(header, "truncated") && header.truncated !== false) addIssue(issues, "truncated_snapshot");
  }
  if (Object.hasOwn(snapshot, "truncated") && snapshot.truncated !== false) addIssue(issues, "truncated_snapshot");

  if (!isObject(snapshot.schema)) addIssue(issues, "invalid_schema");
  else {
    for (const code of validateSchemaDefinition(snapshot.schema)) addIssue(issues, code.code, code.table ?? null);
  }
  const schemaTables = isObject(snapshot.schema) && Array.isArray(snapshot.schema.tables) ? snapshot.schema.tables : [];
  for (const table of schemaTables) {
    if (!CATALOG_BY_NAME.has(table.name)) addIssue(issues, "unknown_schema_table", table.name);
    else if (stableStringify(table.columns.map(column => column.name)) !== stableStringify(CATALOG_BY_NAME.get(table.name).columns)) addIssue(issues, "schema_columns_mismatch", table.name);
  }

  if (!Array.isArray(snapshot.tables)) {
    addIssue(issues, "missing_tables");
    return issues;
  }
  const expectedNames = D1_BACKUP_TABLE_CATALOG.map(entry => entry.name);
  if (snapshot.tables.length !== expectedNames.length) addIssue(issues, "table_coverage_incomplete");
  const seenTables = new Set();
  const schemaByTable = new Map(schemaTables.map(table => [table.name, table]));
  for (const table of snapshot.tables) {
    if (!isObject(table) || !text(table.name)) {
      addIssue(issues, "invalid_table");
      continue;
    }
    if (seenTables.has(table.name)) addIssue(issues, "duplicate_table", table.name);
    seenTables.add(table.name);
    const catalog = CATALOG_BY_NAME.get(table.name);
    if (!catalog) {
      addIssue(issues, "unknown_table", table.name);
      continue;
    }
    if (!Array.isArray(table.columns) || stableStringify(table.columns) !== stableStringify(catalog.columns)) addIssue(issues, "table_columns_mismatch", table.name);
    const schemaTable = schemaByTable.get(table.name);
    if (schemaTable && Array.isArray(schemaTable.columns)) {
      const schemaColumns = schemaTable.columns.map(column => column.name);
      if (Array.isArray(table.columns) && stableStringify(table.columns) !== stableStringify(schemaColumns)) addIssue(issues, "schema_data_columns_mismatch", table.name);
    }
    if (!Array.isArray(table.rows)) {
      addIssue(issues, "missing_rows", table.name);
      continue;
    }
    const primaryKey = TABLE_BY_NAME.get(table.name)?.primaryKey ?? [];
    const pkIndexes = primaryKey.map(column => catalog.columns.indexOf(column));
    const seenPrimaryKeys = new Set();
    for (const row of table.rows) {
      if (!Array.isArray(row) || row.length !== table.columns.length) {
        addIssue(issues, "invalid_or_truncated_row", table.name);
        continue;
      }
      for (let index = 0; index < row.length; index += 1) {
        validateCellType(table.name, table.columns[index], row[index], issues);
      }
      if (pkIndexes.every(index => index >= 0)) {
        const key = stableStringify(pkIndexes.map(index => row[index]));
        if (seenPrimaryKeys.has(key)) addIssue(issues, "duplicate_primary_key", table.name);
        seenPrimaryKeys.add(key);
      }
    }
    const schemaTableForUnique = TABLE_BY_NAME.get(table.name);
    for (const unique of schemaTableForUnique?.uniqueConstraints ?? []) {
      const indexes = unique.columns.map(column => catalog.columns.indexOf(column));
      if (indexes.some(index => index < 0)) continue;
      const seenUnique = new Set();
      for (const row of table.rows) {
        if (!Array.isArray(row) || row.length !== catalog.columns.length) continue;
        const cells = indexes.map(index => row[index]);
        if (cells.some(cell => !isObject(cell) || cell.t === "null")) continue;
        const key = stableStringify(cells);
        if (seenUnique.has(key)) addIssue(issues, "duplicate_unique_key", table.name);
        seenUnique.add(key);
      }
    }
  }
  for (const name of expectedNames) if (!seenTables.has(name)) addIssue(issues, "missing_table", name);

  const capture = snapshot.capture;
  if (!isObject(capture)) addIssue(issues, "missing_capture_evidence");
  else {
    if (capture.complete !== true) addIssue(issues, "incomplete_capture");
    if (capture.truncated === true) addIssue(issues, "truncated_snapshot");
    if (!["synthetic-single-batch", "single-batch-transaction"].includes(capture.mode)) addIssue(issues, "invalid_capture_mode");
    if (!Array.isArray(capture.pages)) addIssue(issues, "missing_pages");
    else {
      const expectedPages = inventoryForPages(snapshot.tables.filter(table => isObject(table) && Array.isArray(table.rows) && Array.isArray(table.columns)));
      if (capture.pageCount !== expectedPages.length || capture.pages.length !== expectedPages.length) addIssue(issues, "missing_page");
      if (capture.pagesSha256 !== sha256Stable(capture.pages)) addIssue(issues, "capture_digest_mismatch");
      const pages = capture.pages;
      for (let index = 0; index < Math.min(pages.length, expectedPages.length); index += 1) {
        const page = pages[index];
        if (!isObject(page) || page.index !== index || page.table !== expectedPages[index].table || page.rowCount !== expectedPages[index].rowCount || page.rowSha256 !== expectedPages[index].rowSha256) {
          addIssue(issues, "page_mismatch", expectedPages[index].table);
        }
      }
      const pageTables = new Set(pages.map(page => page?.table));
      for (const table of snapshot.tables) if (isObject(table) && !pageTables.has(table.name)) addIssue(issues, "missing_page", table.name);
    }
  }

  return issues;
}

export function validateSnapshot(snapshot) {
  const issues = validateSnapshotCore(snapshot);
  return {
    status: issues.length === 0 ? D1_BACKUP_STATUS.OK : D1_BACKUP_STATUS.BLOCKED,
    issues,
  };
}

function snapshotHeaderMatchesHeader(header, manifestProvenance) {
  return text(header?.sourceId) === manifestProvenance?.sourceId &&
    text(header?.databaseId) === manifestProvenance?.databaseId &&
    header?.snapshotAt === manifestProvenance?.snapshotAt &&
    text(header?.providerBookmark) === manifestProvenance?.providerBookmark &&
    header?.revision === manifestProvenance?.revision &&
    header?.synthetic === manifestProvenance?.synthetic;
}

function manifestDigestOf(manifest) {
  const copy = { ...manifest };
  delete copy.manifestDigest;
  return sha256Stable(copy);
}

export function computeManifestDigest(manifest) {
  return manifestDigestOf(manifest);
}

export function serializeSnapshot(snapshot) {
  return stableStringify(snapshot);
}

export function buildBackupManifest({ snapshot, artifactFileName }) {
  const artifactText = serializeSnapshot(snapshot);
  const schemaSummary = buildSchemaSummary(snapshot.schema);
  const tables = inventoryForTables(snapshot.tables);
  const capture = {
    mode: snapshot.capture?.mode ?? null,
    complete: snapshot.capture?.complete === true,
    pageCount: snapshot.capture?.pageCount ?? null,
    pages: clone(snapshot.capture?.pages ?? []),
    pagesSha256: snapshot.capture?.pagesSha256 ?? null,
  };
  const header = snapshot.header;
  const providerEvidence = header?.synthetic === false ? header?.providerEvidence ?? null : null;
  const provenance = {
    sourceId: header?.sourceId,
    databaseId: header?.databaseId,
    snapshotAt: header?.snapshotAt,
    providerBookmark: header?.providerBookmark,
    revision: header?.revision,
    synthetic: header?.synthetic === true,
    exportMode: header?.synthetic === true ? "synthetic-test" : "provider-export",
    providerEvidenceSha256: providerEvidence === null ? null : sha256Stable(providerEvidence),
    consistencyProven: header?.synthetic === true ? false : assessD1BatchExportPlan({
      statements: D1_BACKUP_ALLOWED_SELECT_SQL,
      providerEvidence,
    }).status === D1_BACKUP_STATUS.OK,
  };
  const manifestBase = {
    format: ANALYSIS_D1_BACKUP_MANIFEST_FORMAT,
    contractVersion: ANALYSIS_D1_BACKUP_VERSION,
    provenance,
    artifact: {
      fileName: artifactFileName,
      format: ANALYSIS_D1_BACKUP_SNAPSHOT_FORMAT,
      bytes: new TextEncoder().encode(artifactText).length,
      sha256: sha256Hex(artifactText),
    },
    revision: header?.revision,
    schema: schemaSummary,
    tables,
    capture,
    safety: D1_BACKUP_SAFETY,
    liveProviderExportVerified: false,
    liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
  };
  const manifest = { ...manifestBase, manifestDigest: sha256Stable(manifestBase) };
  return {
    manifest,
    snapshot,
    snapshotText: artifactText,
    manifestText: stableStringify(manifest),
  };
}

// ---------------------------------------------------------------------------
// Referential integrity + reconciliation
// ---------------------------------------------------------------------------
function recordsByTable(snapshot) {
  const map = new Map();
  for (const table of snapshot.tables) {
    const columns = table.columns;
    map.set(table.name, table.rows.map(row => Object.fromEntries(columns.map((column, index) => [column, cellToValue(row[index])]))));
  }
  return map;
}

function validateReferencesAndUniqueness(snapshot, issues) {
  const records = recordsByTable(snapshot);
  for (const table of snapshot.schema.tables) {
    const rows = records.get(table.name) ?? [];
    for (const foreignKey of table.foreignKeys) {
      const parentRows = records.get(foreignKey.referencedTable) ?? [];
      const parentKeys = new Set(parentRows.map(row => stableStringify(foreignKey.referencedColumns.map(column => row[column]))));
      for (const row of rows) {
        const values = foreignKey.columns.map(column => row[column]);
        if (values.some(value => value === null)) continue;
        if (!parentKeys.has(stableStringify(values))) addIssue(issues, "foreign_key_violation", table.name);
      }
    }
  }
  return records;
}

function parseDecimal(value) {
  if (typeof value !== "string") return null;
  const source = value.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(source)) return null;
  const negative = source.startsWith("-");
  const unsigned = source.replace(/^[+-]/, "");
  const [whole, fraction = ""] = unsigned.split(".");
  let numerator = BigInt(whole + fraction);
  let denominator = 10n ** BigInt(fraction.length);
  if (negative) numerator = -numerator;
  return normalizeDec({ n: numerator, d: denominator });
}

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const rest = x % y;
    x = y;
    y = rest;
  }
  return x === 0n ? 1n : x;
}

function normalizeDec(value) {
  if (value.d === 0n) return null;
  let n = value.n;
  let d = value.d;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
}

function decAdd(a, b) {
  return normalizeDec({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
}

function decSub(a, b) {
  return normalizeDec({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
}

function decMul(a, b) {
  return normalizeDec({ n: a.n * b.n, d: a.d * b.d });
}

function decDiv(a, b) {
  if (b.n === 0n) return null;
  return normalizeDec({ n: a.n * b.d, d: a.d * b.n });
}

function decCmp(a, b) {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

function decStr(value, maxScale = 18) {
  if (value === null) return null;
  const negative = value.n < 0n;
  let numerator = negative ? -value.n : value.n;
  const denominator = value.d;
  const whole = numerator / denominator;
  let rest = numerator % denominator;
  let digits = "";
  let scale = 0;
  while (rest !== 0n && scale < maxScale) {
    rest *= 10n;
    digits += (rest / denominator).toString();
    rest %= denominator;
    scale += 1;
  }
  const trimmed = digits.replace(/0+$/, "");
  const sign = negative && (whole !== 0n || trimmed !== "") ? "-" : "";
  return trimmed ? `${sign}${whole}.${trimmed}` : `${sign}${whole}`;
}

function decEq(a, b) {
  return a !== null && b !== null && decCmp(a, b) === 0;
}

const DEC_ZERO = Object.freeze({ n: 0n, d: 1n });

function asBigInt(value) {
  return typeof value === "bigint" ? value : null;
}

function compareBigIntText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function reconcileD1Snapshot(snapshot) {
  const structural = validateSnapshotCore(snapshot);
  if (structural.length) {
    return {
      version: ANALYSIS_D1_BACKUP_RECONCILIATION_VERSION,
      status: D1_BACKUP_STATUS.BLOCKED,
      issues: structural,
      portfolioCount: 0,
      portfolios: [],
      ...D1_BACKUP_SAFETY,
      liveProviderExportVerified: false,
      liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
    };
  }
  const issues = [];
  const records = validateReferencesAndUniqueness(snapshot, issues);
  const portfolios = records.get("portfolios") ?? [];
  const cashRows = records.get("portfolio_cash") ?? [];
  const trades = records.get("trades") ?? [];
  const fills = records.get("fills") ?? [];
  const lots = records.get("lots") ?? [];
  const accounting = records.get("accounting_entries") ?? [];
  const revisions = records.get("revisions") ?? [];
  const archives = records.get("archives") ?? [];

  const portfoliosById = new Map();
  const identityKeys = new Set();
  for (const portfolio of portfolios) {
    const id = portfolio.portfolio_id;
    if (portfoliosById.has(id)) addIssue(issues, "duplicate_portfolio_identity");
    portfoliosById.set(id, portfolio);
    if (identityKeys.has(portfolio.identity_key)) addIssue(issues, "duplicate_identity_key");
    identityKeys.add(portfolio.identity_key);
  }
  const cashByPortfolio = new Map(cashRows.map(row => [row.portfolio_id, row]));
  for (const row of cashRows) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_cash");
  if (cashRows.length !== portfolios.length) addIssue(issues, "missing_cash");
  for (const row of trades) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_trade");
  for (const row of fills) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_fill");
  for (const row of lots) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_lot");
  for (const row of accounting) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_accounting_entry");
  for (const row of revisions) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_revision");
  for (const row of archives) if (!portfoliosById.has(row.portfolio_id)) addIssue(issues, "orphan_archive");

  const headerRevision = BigInt(snapshot.header.revision);
  let maxPortfolioRevision = 0n;
  const portfolioReports = [];

  for (const portfolio of portfolios) {
    const portfolioIssues = [];
    const reportIssues = entry => {
      addIssue(issues, entry);
      addIssue(portfolioIssues, entry);
    };
    const portfolioId = portfolio.portfolio_id;
    const identity = portfolio.identity_key;
    const startingCash = parseDecimal(portfolio.starting_cash);
    if (startingCash === null) reportIssues("invalid_starting_cash");
    if (!["USDT", "BTC"].includes(portfolio.base_currency)) reportIssues("invalid_base_currency");
    if (!(typeof portfolio.risk_factor === "number" && Number.isFinite(portfolio.risk_factor) && portfolio.risk_factor > 0)) reportIssues("invalid_risk_factor");
    if (typeof portfolio.ledger_sequence !== "bigint" || portfolio.ledger_sequence < 0n) reportIssues("invalid_ledger_sequence");
    const currentRevision = asBigInt(portfolio.current_revision);
    if (currentRevision === null || currentRevision < 0n) reportIssues("invalid_current_revision");
    const archivedValue = asBigInt(portfolio.archived);
    if (archivedValue !== 0n && archivedValue !== 1n) reportIssues("invalid_archived_flag");

    const cash = cashByPortfolio.get(portfolioId);
    if (!cash) reportIssues("missing_cash");
    const cashFree = cash ? parseDecimal(cash.free_cash) : null;
    const cashReserved = cash ? parseDecimal(cash.reserved_cash) : null;
    if (cash && (cashFree === null || cashReserved === null)) reportIssues("invalid_cash");
    if (cash && (cashFree !== null && cashFree.n < 0n || cashReserved !== null && cashReserved.n < 0n)) reportIssues("negative_cash");

    const portfolioTrades = trades.filter(trade => trade.portfolio_id === portfolioId);
    const portfolioFills = fills.filter(fill => fill.portfolio_id === portfolioId);
    const portfolioLots = lots.filter(lot => lot.portfolio_id === portfolioId);
    const portfolioAccounting = accounting.filter(entry => entry.portfolio_id === portfolioId);
    const portfolioRevisions = revisions.filter(row => row.portfolio_id === portfolioId);
    const portfolioArchives = archives.filter(row => row.portfolio_id === portfolioId);

    const tradeById = new Map(portfolioTrades.map(trade => [trade.trade_id, trade]));
    const fillsByTrade = new Map();
    const fillIds = new Set();
    for (const fill of portfolioFills) {
      if (fillIds.has(fill.fill_id)) reportIssues("duplicate_fill");
      fillIds.add(fill.fill_id);
      if (!tradeById.has(fill.trade_id)) {
        reportIssues("orphan_fill");
        continue;
      }
      if (!fillsByTrade.has(fill.trade_id)) fillsByTrade.set(fill.trade_id, []);
      fillsByTrade.get(fill.trade_id).push(fill);
    }

    const tradeComputed = new Map();
    let cashDelta = DEC_ZERO;
    for (const trade of portfolioTrades) {
      if (!["buy", "sell"].includes(trade.side)) reportIssues("invalid_trade_side");
      const qty = parseDecimal(trade.qty);
      if (qty === null || qty.n <= 0n) reportIssues("invalid_trade_qty");
      const tradeFills = (fillsByTrade.get(trade.trade_id) ?? []).slice().sort((left, right) =>
        compareBigIntText(left.fill_index, right.fill_index) || compareText(left.fill_id, right.fill_id));
      if (tradeFills.length === 0) {
        reportIssues("missing_fill_history");
        tradeComputed.set(trade.trade_id, null);
        continue;
      }
      let qtySum = DEC_ZERO;
      let notionalSum = DEC_ZERO;
      let commissionSum = DEC_ZERO;
      let fillsValid = qty !== null && qty.n > 0n;
      let previousIndex = 0n;
      for (const fill of tradeFills) {
        const fillQty = parseDecimal(fill.qty);
        const fillPrice = parseDecimal(fill.price);
        const fillCommission = parseDecimal(fill.commission_usdt);
        if (fill.fill_index !== previousIndex + 1n) {
          reportIssues("fill_index_gap");
          fillsValid = false;
        }
        previousIndex = fill.fill_index;
        if (fillQty === null || fillQty.n <= 0n || fillPrice === null || fillPrice.n <= 0n || fillCommission === null || fillCommission.n < 0n) {
          reportIssues("invalid_fill");
          fillsValid = false;
          continue;
        }
        if (fill.fee_asset !== null && fill.fee_asset !== "USDT") {
          reportIssues("fee_asset_unvalued");
          fillsValid = false;
          continue;
        }
        qtySum = decAdd(qtySum, fillQty);
        notionalSum = decAdd(notionalSum, decMul(fillQty, fillPrice));
        commissionSum = decAdd(commissionSum, fillCommission);
      }
      if (qty !== null && !decEq(qtySum, qty)) {
        reportIssues("trade_qty_mismatch");
        fillsValid = false;
      }
      if (!fillsValid) {
        tradeComputed.set(trade.trade_id, null);
        continue;
      }
      if (trade.side === "buy") {
        const totalCost = decAdd(notionalSum, commissionSum);
        cashDelta = decSub(cashDelta, totalCost);
        tradeComputed.set(trade.trade_id, { side: "buy", qty, notional: notionalSum, commission: commissionSum, totalCost });
      } else if (trade.side === "sell") {
        const netProceeds = decSub(notionalSum, commissionSum);
        cashDelta = decAdd(cashDelta, netProceeds);
        tradeComputed.set(trade.trade_id, { side: "sell", qty, notional: notionalSum, commission: commissionSum, netProceeds });
      } else {
        tradeComputed.set(trade.trade_id, null);
      }
    }

    const computedCash = startingCash === null ? null : decAdd(startingCash, cashDelta);
    if (cashFree !== null && cashReserved !== null && computedCash !== null && !decEq(decAdd(cashFree, cashReserved), computedCash)) {
      reportIssues("cash_mismatch");
    }

    const lotByBuyTrade = new Map();
    for (const lot of portfolioLots) {
      if (!tradeById.has(lot.buy_trade_id)) {
        reportIssues("orphan_lot");
        continue;
      }
      if (lotByBuyTrade.has(lot.buy_trade_id)) reportIssues("duplicate_lot");
      lotByBuyTrade.set(lot.buy_trade_id, lot);
    }
    const lotState = [];
    const buyOrder = portfolioTrades
      .filter(trade => trade.side === "buy")
      .slice()
      .sort((left, right) => compareBigIntText(left.recorded_at, right.recorded_at) || compareText(left.trade_id, right.trade_id));
    for (const trade of buyOrder) {
      const computed = tradeComputed.get(trade.trade_id);
      const lot = lotByBuyTrade.get(trade.trade_id);
      if (!computed) {
        reportIssues("unreconciled_buy_trade");
        continue;
      }
      if (!lot) {
        reportIssues("missing_lot");
        continue;
      }
      const openedQty = parseDecimal(lot.opened_qty);
      const remainingQty = parseDecimal(lot.remaining_qty);
      const costBasis = parseDecimal(lot.cost_basis_usdt);
      const remainingCost = parseDecimal(lot.remaining_cost_usdt);
      if (openedQty === null || remainingQty === null || costBasis === null || remainingCost === null) {
        reportIssues("invalid_lot");
        continue;
      }
      if (lot.symbol !== trade.symbol || !decEq(openedQty, computed.qty) || !decEq(costBasis, computed.totalCost)) {
        reportIssues("lot_mismatch");
      }
      if (remainingQty.n < 0n || remainingQty.n > openedQty.n || remainingCost.n < 0n) reportIssues("invalid_lot");
      lotState.push({
        lot,
        symbol: lot.symbol,
        lotId: lot.lot_id,
        lotOrder: compareBigIntText(lot.opened_at, trade.recorded_at) || compareText(lot.lot_id, trade.trade_id),
        remainingQty,
        remainingCost,
        expectedRemainingQty: openedQty,
        expectedRemainingCost: costBasis,
      });
    }
    lotState.sort((left, right) => left.lotOrder || compareText(left.lotId, right.lotId));

    const accountingByTrade = new Map();
    for (const entry of portfolioAccounting) {
      if (!tradeById.has(entry.trade_id)) {
        reportIssues("orphan_accounting_entry");
        continue;
      }
      if (accountingByTrade.has(entry.trade_id)) reportIssues("duplicate_accounting_entry");
      accountingByTrade.set(entry.trade_id, entry);
    }
    const sellOrder = portfolioTrades
      .filter(trade => trade.side === "sell")
      .slice()
      .sort((left, right) => compareBigIntText(left.recorded_at, right.recorded_at) || compareText(left.trade_id, right.trade_id));
    let realizedNetTotal = DEC_ZERO;
    let realizedComputable = true;
    let allLotsConsistent = true;
    for (const trade of sellOrder) {
      const computed = tradeComputed.get(trade.trade_id);
      const entry = accountingByTrade.get(trade.trade_id);
      if (!entry) reportIssues("missing_accounting_entry");
      if (!computed) {
        realizedComputable = false;
        if (entry) reportIssues("unreconciled_sell_trade");
        continue;
      }
      let remaining = computed.qty;
      let costConsumed = DEC_ZERO;
      for (const lot of lotState) {
        if (remaining.n <= 0n) break;
        if (lot.symbol !== trade.symbol || lot.expectedRemainingQty.n <= 0n) continue;
        const take = decCmp(lot.expectedRemainingQty, remaining) <= 0 ? lot.expectedRemainingQty : remaining;
        const consumedCost = decMul(take, decDiv(lot.expectedRemainingCost, lot.expectedRemainingQty));
        lot.expectedRemainingQty = decSub(lot.expectedRemainingQty, take);
        lot.expectedRemainingCost = decSub(lot.expectedRemainingCost, consumedCost);
        costConsumed = decAdd(costConsumed, consumedCost);
        remaining = decSub(remaining, take);
      }
      if (remaining.n !== 0n) {
        reportIssues("oversold_lots");
        realizedComputable = false;
        allLotsConsistent = false;
        continue;
      }
      const realizedNet = decSub(computed.netProceeds, costConsumed);
      if (entry) {
        const declaredGross = parseDecimal(entry.realized_gross_usdt);
        const declaredCommission = parseDecimal(entry.commission_usdt);
        const declaredNet = parseDecimal(entry.realized_net_usdt);
        if (entry.kind !== "realized" || entry.symbol !== trade.symbol || !decEq(declaredGross, computed.notional) ||
          !decEq(declaredCommission, computed.commission) || !decEq(declaredNet, realizedNet)) {
          reportIssues("accounting_mismatch");
        }
      }
      realizedNetTotal = decAdd(realizedNetTotal, realizedNet);
    }
    for (const trade of portfolioTrades.filter(item => item.side === "buy")) {
      if (accountingByTrade.has(trade.trade_id)) reportIssues("accounting_side_mismatch");
    }
    for (const lot of lotState) {
      if (!decEq(lot.remainingQty, lot.expectedRemainingQty) || !decEq(lot.remainingCost, lot.expectedRemainingCost)) {
        reportIssues("lot_mismatch");
        allLotsConsistent = false;
      }
    }
    if (!realizedComputable) realizedNetTotal = null;

    const revisionSet = new Set();
    if (portfolioRevisions.length === 0) reportIssues("missing_revision_history");
    let maxRevision = null;
    for (const row of portfolioRevisions) {
      const revision = asBigInt(row.revision);
      if (revision === null || revision < 0n) {
        reportIssues("invalid_revision");
        continue;
      }
      if (revisionSet.has(revision)) reportIssues("duplicate_revision");
      revisionSet.add(revision);
      if (maxRevision === null || revision > maxRevision) maxRevision = revision;
    }
    if (currentRevision !== null && maxRevision !== null && currentRevision !== maxRevision) reportIssues("revision_mismatch");
    for (const row of [
      ...(cash ? [cash] : []),
      ...portfolioTrades,
      ...portfolioFills,
      ...portfolioLots,
      ...portfolioAccounting,
      ...portfolioArchives,
    ]) {
      const revision = asBigInt(row.revision);
      if (revision === null || revision < 0n) reportIssues("invalid_row_revision");
      else if (currentRevision !== null && revision > currentRevision) reportIssues("revision_out_of_range");
      else if (!revisionSet.has(revision)) reportIssues("missing_revision_record");
    }
    if (currentRevision !== null && currentRevision > maxPortfolioRevision) maxPortfolioRevision = currentRevision;
    if (currentRevision !== null && headerRevision < currentRevision) addIssue(issues, "revision_mismatch");

    if (archivedValue === 1n && portfolio.archived_at === null) reportIssues("archive_flag_mismatch");
    if (archivedValue === 0n && portfolio.archived_at !== null) reportIssues("archive_flag_mismatch");
    let currentArchive = null;
    for (const archive of portfolioArchives) {
      const revision = asBigInt(archive.revision);
      if (revision === null || revision < 0n) reportIssues("invalid_archive_revision");
      if (currentRevision !== null && revision !== null && revision > currentRevision) reportIssues("archive_revision_mismatch");
      if (typeof archive.summary_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(archive.summary_sha256)) reportIssues("invalid_archive_hash");
      if (currentRevision !== null && revision === currentRevision) currentArchive = archive;
    }
    if (archivedValue === 1n) {
      if (!currentArchive) reportIssues("missing_archive");
      else if (portfolio.archived_at !== null && currentArchive.archived_at !== portfolio.archived_at) reportIssues("archive_timestamp_mismatch");
    }
    if (archivedValue === 0n && portfolioArchives.length > 0) reportIssues("archive_flag_mismatch");

    const blocked = portfolioIssues.length > 0;
    portfolioReports.push({
      portfolioRef: sha256Hex(portfolioId).slice(0, 16),
      identityDigest: sha256Hex(identity).slice(0, 16),
      baseCurrency: portfolio.base_currency,
      archived: archivedValue === 1n,
      startingCashUsdt: decStr(startingCash),
      recordedFreeCashUsdt: decStr(cashFree),
      recordedReservedCashUsdt: decStr(cashReserved),
      computedCashUsdt: blocked ? null : decStr(computedCash),
      tradeCount: portfolioTrades.length,
      buyTradeCount: portfolioTrades.filter(trade => trade.side === "buy").length,
      sellTradeCount: portfolioTrades.filter(trade => trade.side === "sell").length,
      fillCount: portfolioFills.length,
      lotCount: portfolioLots.length,
      openLotCount: lotState.filter(lot => lot.remainingQty.n > 0n).length,
      accountingEntryCount: portfolioAccounting.length,
      archiveCount: portfolioArchives.length,
      realizedNetUsdt: blocked ? null : decStr(realizedNetTotal),
      revision: currentRevision === null ? null : Number(currentRevision),
      status: blocked ? D1_BACKUP_STATUS.BLOCKED : D1_BACKUP_STATUS.OK,
      issues: portfolioIssues,
    });
    if (blocked) addIssue(issues, "portfolio_reconciliation_blocked");
    void allLotsConsistent;
  }

  if (maxPortfolioRevision !== headerRevision) addIssue(issues, "revision_mismatch");
  for (const row of revisions) {
    const revision = asBigInt(row.revision);
    if (revision !== null && headerRevision < revision) addIssue(issues, "revision_mismatch");
  }
  const status = issues.length === 0 && portfolioReports.every(report => report.status === D1_BACKUP_STATUS.OK)
    ? D1_BACKUP_STATUS.OK
    : D1_BACKUP_STATUS.BLOCKED;
  return {
    version: ANALYSIS_D1_BACKUP_RECONCILIATION_VERSION,
    status,
    issues,
    portfolioCount: portfolioReports.length,
    portfolios: portfolioReports,
    ...D1_BACKUP_SAFETY,
    liveProviderExportVerified: false,
    liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
  };
}

// ---------------------------------------------------------------------------
// Manifest/artifact verification
// ---------------------------------------------------------------------------
function decodeArtifact(artifact) {
  if (typeof artifact === "string") {
    return { bytes: new TextEncoder().encode(artifact), text: artifact };
  }
  if (artifact instanceof Uint8Array) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(artifact);
    } catch {
      return { bytes: artifact, text: null };
    }
    return { bytes: artifact, text };
  }
  return { bytes: null, text: null };
}

function validateManifestBasic(manifest, issues) {
  if (!isObject(manifest) || manifest.format !== ANALYSIS_D1_BACKUP_MANIFEST_FORMAT) {
    addIssue(issues, "invalid_manifest_format");
    return false;
  }
  if (manifest.contractVersion !== ANALYSIS_D1_BACKUP_VERSION) addIssue(issues, "manifest_version_mismatch");
  if (!validSha256(manifest.manifestDigest) || manifest.manifestDigest !== manifestDigestOf(manifest)) addIssue(issues, "manifest_digest_mismatch");
  if (!isObject(manifest.provenance)) addIssue(issues, "invalid_provenance");
  else {
    if (!text(manifest.provenance.sourceId)) addIssue(issues, "missing_source_id");
    if (!text(manifest.provenance.databaseId)) addIssue(issues, "missing_database_id");
    if (!validSnapshotTime(manifest.provenance.snapshotAt)) addIssue(issues, "missing_snapshot_time");
    if (!text(manifest.provenance.providerBookmark)) addIssue(issues, "missing_provider_bookmark");
    if (nonNegativeInteger(manifest.provenance.revision) === null) addIssue(issues, "invalid_revision");
    if (typeof manifest.provenance.synthetic !== "boolean") addIssue(issues, "invalid_synthetic_flag");
  }
  if (!isObject(manifest.artifact) || !isObject(manifest.schema) || !Array.isArray(manifest.tables) || !isObject(manifest.capture)) {
    addIssue(issues, "invalid_manifest_shape");
    return issues.length === 0;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(String(manifest.artifact.fileName ?? ""))) addIssue(issues, "invalid_artifact_file_name");
  if (manifest.artifact.format !== ANALYSIS_D1_BACKUP_SNAPSHOT_FORMAT) addIssue(issues, "artifact_format_mismatch");
  if (!validSha256(manifest.artifact.sha256)) addIssue(issues, "invalid_artifact_checksum");
  if (nonNegativeInteger(manifest.artifact.bytes) === null) addIssue(issues, "invalid_artifact_size");
  if (manifest.revision !== manifest.provenance.revision) addIssue(issues, "revision_mismatch");
  return issues.length === 0;
}

export function verifyBackupArtifact({ manifest, artifactText, expectedScope = null, expectedRevision = null, expectedSchemaSha256 = null }) {
  const issues = [];
  validateManifestBasic(manifest, issues);
  const decoded = decodeArtifact(artifactText);
  if (decoded.bytes === null || decoded.text === null) {
    addIssue(issues, "missing_or_invalid_artifact");
    return verificationResult(manifest, null, issues);
  }
  const actualSha = sha256BytesHex(decoded.bytes);
  if (isObject(manifest?.artifact)) {
    if (decoded.bytes.length !== manifest.artifact.bytes) addIssue(issues, "artifact_size_mismatch");
    if (actualSha !== manifest.artifact.sha256) addIssue(issues, "artifact_checksum_mismatch");
  }

  let snapshot = null;
  try {
    snapshot = JSON.parse(decoded.text);
  } catch {
    addIssue(issues, "artifact_invalid_json");
  }
  if (snapshot !== null) {
    for (const issue of validateSnapshotCore(snapshot)) addIssue(issues, issue.code, issue.table ?? null);
    if (!isObject(manifest?.provenance) || !snapshotHeaderMatchesHeader(snapshot.header, manifest.provenance)) addIssue(issues, "snapshot_identity_mismatch");
    if (snapshot.header?.revision !== manifest?.revision) addIssue(issues, "revision_mismatch");

    if (isObject(snapshot.schema) && Array.isArray(snapshot.schema.tables) && Array.isArray(snapshot.schema.indexes) && Array.isArray(snapshot.schema.statements)) {
      const summary = buildSchemaSummary(snapshot.schema);
      if (stableStringify(summary) !== stableStringify(manifest?.schema)) addIssue(issues, "schema_manifest_mismatch");
      const baseline = expectedSchemaSha256 ?? (manifest?.provenance?.synthetic === true ? D1_BACKUP_REFERENCE_SCHEMA_SHA256 : null);
      if (baseline === null) addIssue(issues, "schema_baseline_required");
      else if (summary.schemaSha256 !== baseline) addIssue(issues, "wrong_schema");
    }
    if (Array.isArray(snapshot.tables) && snapshot.tables.every(table => isObject(table) && Array.isArray(table.columns) && Array.isArray(table.rows))) {
      const tables = inventoryForTables(snapshot.tables);
      if (stableStringify(tables) !== stableStringify(manifest?.tables)) addIssue(issues, "table_inventory_mismatch");
      const pages = inventoryForPages(snapshot.tables);
      if (isObject(manifest?.capture) && stableStringify(pages) !== stableStringify(manifest.capture.pages)) addIssue(issues, "capture_manifest_mismatch");
    }
    if (expectedScope !== null && expectedScope !== undefined) {
      if (isObject(expectedScope)) {
        if (text(expectedScope.sourceId) !== manifest?.provenance?.sourceId) addIssue(issues, "source_scope_mismatch");
        if (text(expectedScope.databaseId) !== manifest?.provenance?.databaseId) addIssue(issues, "database_scope_mismatch");
      } else addIssue(issues, "invalid_expected_scope");
    }
    if (expectedRevision !== null && expectedRevision !== undefined) {
      const expected = nonNegativeInteger(expectedRevision);
      if (expected === null || expected !== manifest?.revision) addIssue(issues, "revision_mismatch");
    }
  }

  if (manifest?.provenance?.synthetic === false) {
    const plan = assessD1BatchExportPlan({ statements: D1_BACKUP_ALLOWED_SELECT_SQL, providerEvidence: snapshot?.header?.providerEvidence });
    if (plan.status !== D1_BACKUP_STATUS.OK) addIssue(issues, "provider_consistency_unproven");
  }

  let reconciliation = null;
  if (issues.length === 0 && snapshot !== null) {
    reconciliation = reconcileD1Snapshot(snapshot);
    for (const issue of reconciliation.issues) addIssue(issues, issue.code, issue.table ?? null);
  }
  return verificationResult(manifest, snapshot, issues, reconciliation);
}

function verificationResult(manifest, snapshot, issues, reconciliation = null) {
  const ok = issues.length === 0;
  const schema = isObject(snapshot?.schema) ? buildSchemaSummary(snapshot.schema) : null;
  const totalRows = Array.isArray(snapshot?.tables) ? snapshot.tables.reduce((sum, table) => sum + (Array.isArray(table?.rows) ? table.rows.length : 0), 0) : null;
  return {
    status: ok ? D1_BACKUP_STATUS.OK : D1_BACKUP_STATUS.BLOCKED,
    issues,
    manifestDigest: manifest?.manifestDigest ?? null,
    artifactSha256: manifest?.artifact?.sha256 ?? null,
    artifactBytes: manifest?.artifact?.bytes ?? null,
    schemaSha256: schema?.schemaSha256 ?? null,
    revision: manifest?.revision ?? null,
    synthetic: manifest?.provenance?.synthetic === true,
    tableCount: Array.isArray(snapshot?.tables) ? snapshot.tables.length : 0,
    totalRows,
    datasetSha256: snapshot === null ? null : sha256Stable(snapshot.tables),
    captureMode: snapshot?.capture?.mode ?? null,
    pageCount: snapshot?.capture?.pageCount ?? null,
    reconciliation,
    ...D1_BACKUP_SAFETY,
    liveProviderExportVerified: false,
    liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
    releaseStatus: D1_BACKUP_STATUS.BLOCKED,
  };
}
