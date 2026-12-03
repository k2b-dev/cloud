# Grids engine (v2, headless)

Bases as SQLite files in rsql. Plan: `cloud-dev/grids-sqlite` (slice 1). No route uses this folder yet; slice 4 adds the switch `grids.v2_preview` and the first routes.

| File | Role |
| --- | --- |
| `model.ts` | Field types, formulas, rule conditions, table rules |
| `schema.ts` | `parseSchema`: the boundary for schemas from outside (import now, API later) |
| `formula.ts` | Exact formula kernel; formulas and rules compiled to SQL |
| `ddl.ts` | Tables, `grids_*` tables and generated triggers from metadata |
| `base.ts` | `GridsBase`: write path, finalise, reversal, schema change, export and import |
| `store.ts` | The seam: one base = atomic transactions plus export, import, duplicate |
| `memory-store.ts`, `rsql-store.ts` | SQLite in process (tests), rsql through `@k2b/rsql` |

Rules that hold here:

- Every write is one transaction that sets the actor first; stamps come from SQL, never from parameters.
- Rules are condition trees. Grids writes every CHECK and trigger itself; a base never carries SQL from outside.
- Import opens the file read-only with `trusted_schema=OFF`, reads only real tables, and rebuilds DDL and triggers from the parsed schema.
- Workers call `rebuildImport({ input, output }, { bytes })` with private file paths; input is a writable private copy and output must not exist. WAL-marked inputs have only their two journal-version header bytes normalized before opening readonly, without sidecar files. It checks declared cell lengths and the existing SQL response budget in SQLite before materializing rows, then copies and recomputes rows through iterators, rebuilds indexes and verifies the result before closing both SQLite handles and returning `{ file: output, schema }`. The input and rebuilt database each stay within the byte budget; SQLite limits output pages before any schema or index is built. On `SQLITE_FULL`, `statfs` measures application-user headroom in the output directory and `tmpdir()`: both need at least the full byte budget available before returning `import_too_large`. Insufficient or unknown headroom remains retryable `unavailable`. SQLite may clear VFS errno on ENOSPC and roll back page allocations; neither value safely identifies the cause. The free-space check reserves nothing and deliberately keeps ambiguous storage failures retryable. The new private scratch file uses no rollback journal and must be discarded on any failure. The caller owns cleanup and installs only the verified completed file. Transfer jobs stream input and rebuilt output through private files and run rebuilding in an isolated Bun subprocess. The byte-oriented `importBase` adapter still reads the complete rebuilt output into memory; direct callers must budget for that buffer.
- Round trips per operation are pinned in `guards.test.ts`: insert 1, read 1, update 2, finalise 2.
- Exact numbers stay bounded (stdlib decimal review): formula and rule trees at most 8 levels and 64 nodes, cell numbers are safe integers, sums add stored rounded values, rounding only half-up, half-even and toward-zero.
- A write based on an older read is refused (`revision`); conflicts that INSERT OR REPLACE would resolve by deleting are refused.

Tests: `engine.test.ts` runs the suites (`*.suite.ts`) against SQLite in process; `engine.integration.test.ts` runs them against rsql when `CLOUD_TEST_RSQL_URL` is set. The suites need rsql 1.2.1 (triggers, FTS5, ALTER on STRICT tables, hardened import).
