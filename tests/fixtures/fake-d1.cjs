// Test-only Cloudflare D1 facade backed by local Node SQLite. It implements
// only the prepare/bind/run/all/first/batch surface used by the Worker-compatible
// analysis store, plus operation counters and a transactional batch rollback.

function mutationTarget(sql) {
  const text = String(sql);
  const patterns = [
    /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z0-9_]+)/i,
    /^\s*UPDATE\s+([A-Za-z0-9_]+)/i,
    /^\s*DELETE\s+FROM\s+([A-Za-z0-9_]+)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function returnsRows(sql) {
  const text = String(sql).trimStart();
  return /^SELECT\b/i.test(text) || /^PRAGMA\b/i.test(text) || /\bRETURNING\b/i.test(text);
}

function isMutation(sql) {
  return /^\s*(INSERT|UPDATE|DELETE)\b/i.test(String(sql));
}

function createFakeD1(raw) {
  const stats = {
    prepare: 0,
    bind: 0,
    run: 0,
    all: 0,
    first: 0,
    batch: 0,
    statementsExecuted: 0,
    batchStatementsExecuted: 0,
    boundParameters: 0,
    mutations: [],
    writeTargets: {},
    maxBatchStatements: 0,
  };

  function resetStats() {
    stats.prepare = 0;
    stats.bind = 0;
    stats.run = 0;
    stats.all = 0;
    stats.first = 0;
    stats.batch = 0;
    stats.statementsExecuted = 0;
    stats.batchStatementsExecuted = 0;
    stats.boundParameters = 0;
    stats.mutations = [];
    stats.writeTargets = {};
    stats.maxBatchStatements = 0;
    return stats;
  }

  function recordExecution(sql, inBatch) {
    stats.statementsExecuted++;
    if (inBatch) stats.batchStatementsExecuted++;
    if (isMutation(sql)) {
      const target = mutationTarget(sql);
      stats.mutations.push({ sql, target });
      if (target) stats.writeTargets[target] = (stats.writeTargets[target] ?? 0) + 1;
    }
  }

  function makeStatement(sql, params = []) {
    return {
      sql,
      params,
      bind(...values) {
        stats.bind++;
        stats.boundParameters += values.length;
        return makeStatement(sql, values);
      },
      async run() {
        return executeTerminal(sql, params, "run", false);
      },
      async all() {
        return executeTerminal(sql, params, "all", false);
      },
      async first(columnName) {
        stats.first++;
        recordExecution(sql, false);
        const statement = raw.prepare(sql);
        const row = params.length ? statement.get(...params) : statement.get();
        if (!row) return null;
        if (typeof columnName === "string") return row[columnName] ?? null;
        return row;
      },
    };
  }

  function executeTerminal(sql, params, mode, inBatch) {
    if (mode === "run") stats.run++;
    else if (mode === "all") stats.all++;
    recordExecution(sql, inBatch);
    const statement = raw.prepare(sql);
    if (mode === "all" || (mode === "run" && returnsRows(sql))) {
      const results = params.length ? statement.all(...params) : statement.all();
      const changes = mode === "run" && /\bRETURNING\b/i.test(sql) ? results.length : 0;
      return {
        success: true,
        results,
        meta: { changes, last_row_id: 0, duration: 0, rows_read: results.length, rows_written: 0 },
      };
    }
    const info = params.length ? statement.run(...params) : statement.run();
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
        duration: 0,
        rows_read: 0,
        rows_written: Number(info.changes ?? 0),
      },
    };
  }

  const d1 = {
    prepare(sql) {
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      stats.prepare++;
      return makeStatement(sql);
    },
    async exec(sql) {
      recordExecution(sql, false);
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
    async batch(statements) {
      if (!Array.isArray(statements)) throw new TypeError("batch expects an array");
      stats.batch++;
      stats.maxBatchStatements = Math.max(stats.maxBatchStatements, statements.length);
      if (!statements.length) return [];
      raw.exec("BEGIN IMMEDIATE");
      try {
        const results = [];
        for (const statement of statements) {
          if (!statement || typeof statement.sql !== "string") {
            throw new TypeError("batch expects prepared D1 statements");
          }
          const mode = returnsRows(statement.sql) ? "all" : "run";
          results.push(executeTerminal(statement.sql, statement.params ?? [], mode, true));
        }
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        try {
          raw.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure after an already closed transaction.
        }
        throw error;
      }
    },
  };

  return { db: d1, raw, stats, resetStats };
}

module.exports = { createFakeD1 };
