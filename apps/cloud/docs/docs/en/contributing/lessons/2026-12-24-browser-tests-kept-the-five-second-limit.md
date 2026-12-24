### A browser test with many steps ran into Bun's 5 s limit

- **What happened:** A WebKit test of the storage page failed in CI after 5001 ms. Nothing it covers had changed, and it passed on its own. The other tests of that file took up to 3.9 s in the same run.
- **Root cause:** The test runner gave integration files 30 s per test and left browser files at Bun's default of 5 s. A slow runner used up that time with ordinary clicks and page loads.
- **Error class:** A test limit that fits a unit test also applies to tests that drive a real page.
- **Guard:** `scripts/run-tests.ts` passes `--timeout 30000` to every file of the browser run, and `scripts/run-tests.test.ts` checks the command of each one.
