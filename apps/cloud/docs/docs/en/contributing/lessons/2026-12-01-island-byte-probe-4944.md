### A compressed-size probe must control its surrounding code

- **What happened:** After Help was removed, the island-size test used the global search island instead of the deleted Help islands. The same deterministic payload then added 1,120 compressed bytes in CI, above the test's 1,060-byte limit.
- **Root cause:** The test appended its payload to application code and subtracted two whole-bundle Brotli sizes. That difference includes changes to compression of the surrounding code, so it is not an independent measurement of the payload.
- **Error class:** A measurement fixture depends on unrelated application content.
- **Guard:** `scripts/fixtures/island-bundle-size.test.ts` measures the payload in a fixed, import-free source override, changing only an empty string to the deterministic probe data. Its existing 1,000–1,060-byte bounds remain unchanged. The other tests still exercise real application import graphs.
