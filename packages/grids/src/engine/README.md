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
- Trusted Grids modules write view/display metadata with `writeOwn(actor, operations)` after the service's permission check. `OwnOperation` in `own.ts` accepts typed view create/update/delete and display set/delete values, without SQL or arbitrary metadata keys. Unknown tables return `GridsDbError` with code `not_found` before writing. It uses the actor, schema and retired-generation fences in one transaction, returns the operations' results, and adds no record audit entry. Removing a table also removes its views and exact `display:<table>` key.
- Rules are condition trees. Checks may reference only fields stored in the record; `refsum` and read-time formulas are refused with `schema` and the field identifier before preview or apply. Stored formulas and list sums remain valid. Grids writes every CHECK and trigger itself; a base never carries SQL from outside.
- Import opens the file read-only with `trusted_schema=OFF`, reads only real tables, and rebuilds DDL and triggers from the parsed schema.
- Workers call `rebuildImport({ input, output }, { bytes })` with private file paths; input is a writable private copy and output must not exist. WAL-marked inputs have only their two journal-version header bytes normalized before opening readonly, without sidecar files. It checks declared cell lengths and the existing SQL response budget in SQLite before materializing rows, then copies and recomputes rows through iterators, rebuilds indexes and verifies the result before closing both SQLite handles and returning `{ file: output, schema }`. The input and rebuilt database each stay within the byte budget; SQLite limits output pages before any schema or index is built. On `SQLITE_FULL`, `statfs` measures application-user headroom in the output directory and `tmpdir()`: both need at least the full byte budget available before returning `import_too_large`. Insufficient or unknown headroom remains retryable `unavailable`. SQLite may clear VFS errno on ENOSPC and roll back page allocations; neither value safely identifies the cause. The free-space check reserves nothing and deliberately keeps ambiguous storage failures retryable. The new private scratch file uses no rollback journal and must be discarded on any failure. The caller owns cleanup and installs only the verified completed file. Transfer jobs stream input and rebuilt output through private files and run rebuilding in an isolated Bun subprocess. The byte-oriented `importBase` adapter still reads the complete rebuilt output into memory; direct callers must budget for that buffer.
- Round trips per operation are pinned in `guards.test.ts`: insert 1, read 1, update 2, finalise 2.
- Single-record reads return one JSON SQL column, including computed values. This keeps rsql's per-value limit independent of the number of fields; the complete response remains bounded by the store's response budget.
- New tables and uploaded imports have at most 246 fields: rsql's 256 columns minus the actual system and finalization columns and one temporary conversion column. Computed fields count toward this bound. Growth checks run at create, upload import and schema planning. Stored schemas and owned backup restores retain their existing field counts; schema edits can keep or reduce an older larger count. A type conversion without room for its temporary column is a typed schema refusal. The API transport ceiling is 250 (256 minus system columns), permitting legacy reductions; the engine checks growth against the stored schema. Record, trash and history reads return one JSON SQL column per entry; `audit` supports oldest/`after` and newest/`before` cursors in one indexed statement.
- Exact numbers stay bounded (stdlib decimal review): formula and rule trees at most 8 levels and 64 nodes, cell numbers are safe integers, sums add stored rounded values, rounding only half-up, half-even and toward-zero.
- A write based on an older read is refused (`revision`); conflicts that INSERT OR REPLACE would resolve by deleting are refused.
- Record IDs outlive deletion, table recreation and restores. `insert` allocates above the live, audit and restore maxima in its one statement. A raw `tx` insert must also choose a fresh ID; `record_id` refuses a historical ID or SQLite's automatic choice when it would reuse one. The restore carries a base-wide high-water mark, so new record IDs may have gaps. Opening an older preview file installs the generated guard before it can accept writes.

Tests: `engine.test.ts` runs the suites (`*.suite.ts`) against SQLite in process; `engine.integration.test.ts` runs them against rsql when `CLOUD_TEST_RSQL_URL` is set. The suites need rsql 1.2.1 (triggers, FTS5, ALTER on STRICT tables, hardened import).

Files: the engine owns grids_files metadata and grids_file_chunks BLOBs. Services stage bounded blocks and publish headers through GridsBase.stageFileChunk/publishFile after checking Write; these methods use the actor context and schema/restore fences. Finalisation locks referenced content in its record transaction. Backup copies retain bytes and locks; import hashes published chunks incrementally and rebuilds missing locks. See the Grids v2 base files reference.
