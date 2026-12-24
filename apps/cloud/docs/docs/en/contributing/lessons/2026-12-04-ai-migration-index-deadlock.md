### Settle background indexes between integration migration phases

- **What happened:** Fresh integration setup sometimes logged a deadlock while building the AI account sidebar index and continued without that index.
- **Root cause:** The one-shot builder started Assistant's migration while Core's concurrent index build still ran. PostgreSQL reported the builder waiting for the older Assistant transaction's virtual transaction lock, while `CREATE TABLE assistant.chat_workspaces` waited for a `ShareRowExclusiveLock` on `ai.conversations` to create its foreign key. Waiting only after all application migrations was too late.
- **Error class:** A sequential migration driver advances while background DDL from the preceding phase still owns locks.
- **Guard:** `integration-migrations.test.ts` requires completed index settlement before entering Assistant, even when the fixture indexes finish quickly, and checks that all three AI indexes are valid after setup. The one-shot fixture settles between phases and fails if settlement exceeds its existing deadline. Running applications retain their asynchronous index builds.
