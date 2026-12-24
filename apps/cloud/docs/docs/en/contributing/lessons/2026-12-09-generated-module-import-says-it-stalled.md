### A test's import of a generated module ran into the test timeout and did not say so

- **What happened:** In CI, the Code SDK test "supports direct app methods beside a callable resource namespace" ran into the 5 s test timeout once (#6095). It writes the generated SDK to a temporary file and imports it. The other tests in the file took 1 to 137 ms in the same job.
- **Root cause:** Not reproduced. On the test VM, the file loaded in 6 to 58 ms in every attempt:
  - 960 imports in 24 processes at once;
  - 16 parallel runs of the test file;
  - 24 runs of the shard's files in their CI order in one `--isolate` process, 8 at once.

  The test wrote the file under its final name and imported it from there. A read of a half-written file and a cached module for the same path were the plausible causes, but the timeout did not say whether the import or the calls after it stalled.
- **Error class:** A test waits for a dynamic import of a module it wrote itself without a bound of its own. A stall then shows only the runner's timeout.
- **Guard:** The Code tests import their generated modules through `importGenerated` (`packages/cloud/src/code/generated-module.test-fixture.ts`):
  - the file appears whole (written under a temporary name, then renamed);
  - its name is new on every call;
  - an import that does not settle within 2 s fails with the file and its size.

  `generated-module.test.ts` holds the guard: a module that never settles fails on that message in about 2 s. The next stall names its phase. If the 5 s timeout returns without that message, the import was not what stalled.
