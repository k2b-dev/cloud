# Grids scripts

Test and verification tools read their infrastructure from the `CLOUD_TEST_*` variables described in `scripts/fixtures/test-infra.ts`.

- `verify.ts` — full verification run on a disposable database; used by `bun run --cwd apps/cloud/services/grids test:all`.
- `verification.ts`, `verify-sync-preload.ts` — helpers for `verify.ts` and the `test:*` package scripts.
- `measure-import-search.ts` — measures protected search rebuild/completion, the longest transaction and the full install near the default 1 GiB quota; `--single-table` concentrates varied text in one search index: `bun --no-env-file apps/cloud/services/grids/scripts/measure-import-search.ts --help`.
- `measure-fts-writes.ts` — compares FTS protection off/on for 96-statement batches and whole-table updates/deletes with audit: `bun --no-env-file apps/cloud/services/grids/scripts/measure-fts-writes.ts --help`

