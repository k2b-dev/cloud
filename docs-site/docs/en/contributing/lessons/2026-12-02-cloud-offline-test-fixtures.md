### CI initialization hid unit fixtures that required infrastructure

- **What happened:** Eleven tests in eight Cloud files failed without test infrastructure while CI passed the same commit.
- **Root cause:** CI's Valkey target made the preload initialize native clients and load their dependency graph. With no target, tests touched the pre-start client placeholders, an integration teardown closed an uninitialized handle, and subprocess mocks omitted exports needed by their cold module graph.
- **Error class:** Test fixtures depend on incidental environment setup and module import order.
- **Guard:** `scripts/fixtures/platform-offline.test.ts` runs all eight affected files in child processes with every `CLOUD_TEST_*` target removed, also when the parent CI job has Valkey. Unit fixtures explicitly initialize the handles they stub; skipped integration teardown checks its database gate, and partial mocks retain the real exports.
