### Mail's optional BM25 build test passed without exercising a build

- **What happened:** CI reported a passing Mail BM25 build test while only exercising native-search fallback.
- **Root cause:** CI's PostgreSQL image did not include `pg_textsearch`, and the build test returned immediately when the extension was not installed.
- **Error class:** Optional-dependency fallback hides missing integration coverage.
- **Guard:** The gated `mail-bm25` job builds PostgreSQL 17 with checksum-pinned `pg_textsearch` 1.5.1 and requires extension creation before running the migration and startup-index suites. The build test requires the extension to be installed whenever its package is available; native-only servers retain fallback coverage.
