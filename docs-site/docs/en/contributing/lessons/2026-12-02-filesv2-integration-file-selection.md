### A package integration script must select infrastructure files before sharding

- **What happened:** An integration shard reached its 20-minute budget after the Filesv2 package ran for 638.9 seconds. No test failed before the budget expired.
- **Root cause:** Filesv2's `test:integration` script passed its entire `src` directory to Bun. That selected 136 files, including 104 ordinary tests, and the absence of `test:integration:list` made the root runner treat them as one indivisible suite. Its 32 gated integration files needed 132.3–162.8 seconds in three successful CI jobs.
- **Error class:** A package-owned test command bypasses integration discovery and hides unrelated work inside a single shard weight.
- **Guard:** `scripts/run-tests.test.ts` compares Filesv2's list and per-file runner commands with the canonical infrastructure-gate inventory, checks uniqueness and exclusion of browser/behavior tests, and pins ordinary source tests to the normal package command. Per-file weights come from the maxima of successful CI file intervals; the budget-exhausted run is excluded.
