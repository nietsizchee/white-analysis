# AKELMA D1 export and ledger

D1 provides two read-only analysis surfaces: `view=analysis` wraps the
existing B5 export without changing its inner page, and `view=journal`,
`orders`, `fills`, `positions` or `history` reads an allowlisted entity page.
The entity reader uses fixed `SELECT` statements, bound scope/cursor values and
keyset pagination. It does not create or connect a D1 binding.

## Authorization and export safety

Every request is `GET` and requires a server-verified owner object whose
identity matches the configured owner, plus an explicitly allowed experiment
and collection period. Client role claims are not authorization. Entity reads
also require a verified source version and fixed watermark; real bindings are
blocked unless the caller explicitly enables them and the private source
version is verified.

Rows are projected through a fixed per-view column allowlist. Entity IDs are
pseudonymized while retaining same-view correlation. Pages carry raw and
canonical SHA-256 digests, sequence and cursor data, and fixed cutoff metadata.
Empty pages are rejected as evidence; gaps, truncation, scope/time leaks,
cursor cycles and identity conflicts reject the export. Every response is
`no-store`. The route cannot trade, promote, change policy or produce
prospective evidence.

Pages are independent reads, not a transactional cross-table snapshot.
`exactSnapshot` therefore stays `false`; an export is not complete unless its
page evidence is contiguous, nonempty, digest-backed, untruncated and ends
with `done=true`.

## Shared data contract

D1 and B5 use the pure, Worker-compatible `server/analysis-data-contract.mjs`
module (`ANALYSIS_DATA_CONTRACT_VERSION = "analysis-data-contract-v1"`,
canonicalization `"sorted-key-json-utf8-v1"`, hash `SHA-256`). Each page carries
a `dataContract` binding with separate `rawSource` and `canonicalData` SHA-256
values, scopes and a nullable `synthetic` flag. Raw UTF-8 bytes hashes are never
accepted as canonical page hashes or vice versa:

- Entity page: `d1_entity_page_raw_bytes_utf8` and
  `d1_entity_page_canonical_json`; `synthetic=null` because entity rows carry
  no synthetic marker and source trust stays with the caller/source registry.
- `view=analysis`: the outer envelope uses
  `d1_wrapped_b5_page_raw_bytes_utf8` and
  `d1_wrapped_b2_page_canonical_json`. The embedded B5 response must carry its
  own valid `b2_export_page_raw_bytes_utf8` /
  `b2_export_page_canonical_json` binding whose hashes match the wrapped page
  and `evidence.canonicalPageSha256`.

Missing, wrong-version, wrong-algorithm, wrong-scope, swapped or mismatched
hashes/contracts are rejected before a page is returned. The canonical page
hash is computed over the nested B2 page (`body.page.page`), not the outer B5
envelope. Legacy D2 envelopes without a contract keep their original
pre-contract verification path; a legacy D1 analysis page with the old
whole-body hash scope remains `d1_page_hash_mismatch` in D2.

## Ledger reconciliation

`reconcile(snapshot)` recomputes cash, open cost, marks, realized and unrealized
P&L, and equity without merging account identities. Missing or incomplete
evidence stays `UNKNOWN`; unproven claims that do not establish an evidence
gap are `ABSTAIN`; contradictory identities or quarantined records are
`BLOCKED`. No historical data is fabricated and no result grants a trading or
policy capability.

For the active `1000/50/20` profile, the fixed per-order cap is 50 USDT
including fees. A breach is proven only when a verified intent links an order
to its fills and the recomputed fill cost exceeds the cap. A 50.05 USDT
position cost alone is informational and yields `ABSTAIN`, not an order
violation. An order without linked fills has unknown cost and cannot establish
a breach.

## Validation and limits

The D1 tests use synthetic in-memory records and read-only database doubles:

```sh
node --test tests/analysis-d1.test.cjs
```

No live database, site, portfolio, automation, real order, Testnet or paid
service is accessed. The module does not write, deploy, promote models or
change thresholds.
