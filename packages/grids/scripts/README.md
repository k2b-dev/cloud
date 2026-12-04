# Grids scripts

Test and verification tools read their infrastructure from the `CLOUD_TEST_*` variables described in `scripts/fixtures/test-infra.ts`.

- `verify.ts` — full verification run on a disposable database; used by `bun run --cwd packages/grids test:all`.
- `verification.ts`, `verify-sync-preload.ts`, `test-dom.ts` — helpers for `verify.ts` and the `test:*` package scripts.
- `check-backend-coverage.ts` — enforces backend coverage thresholds on an lcov file; used by `test:coverage`: `bun packages/grids/scripts/check-backend-coverage.ts coverage/lcov.info`
- `diagnostics.ts` — performance diagnostics on a disposable database: `bun packages/grids/scripts/diagnostics.ts --report-dir /tmp/grids-diagnostics`
- `diagnostics-worker.ts`, `diagnostics-report.ts` — child process and report writer of `diagnostics.ts`; not run directly.
- `measure-import-search.ts` — measures protected search rebuild/completion, the longest transaction and the full install near the default 1 GiB quota; `--single-table` concentrates varied text in one search index: `bun --no-env-file packages/grids/scripts/measure-import-search.ts --help`.
- `load-test.ts` — k6 load profiles against a running dev server: `bun packages/grids/scripts/load-test.ts run smoke --help`
- `load-test-support.ts`, `load-test.k6.js` — manifest schema and k6 scenario used by `load-test.ts`.
- `soak-100k.ts` — seeds 100k records on the test database and checks aggregates: `bun packages/grids/scripts/soak-100k.ts --rows 100000`
- `measure-fts-writes.ts` — compares FTS protection off/on for 96-statement batches and whole-table updates/deletes with audit: `bun --no-env-file packages/grids/scripts/measure-fts-writes.ts --help`
- `sql-boundary-smoke.ts` — relation and permission SQL boundary checks on the test database: `bun packages/grids/scripts/sql-boundary-smoke.ts`
- `browser-smoke.ts` — Playwright regression smoke against a running dev server: `bun packages/grids/scripts/browser-smoke.ts --base-url http://localhost:3000`
- `smoke.sh` — curl-based API smoke against a running dev server: `bash packages/grids/scripts/smoke.sh --debug`
- `render-document-template-previews.ts` — renders document template PDFs/PNGs for review: `bun packages/grids/scripts/render-document-template-previews.ts --help`

The package typecheck covers every script here except `soak-100k.ts`, `sql-boundary-smoke.ts`, and `render-document-template-previews.ts`. These manual tools no longer match the current Grids types and stay excluded in `tsconfig.json` until they are repaired or removed.
