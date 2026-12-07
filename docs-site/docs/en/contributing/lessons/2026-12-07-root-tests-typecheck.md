### Root tests kept importing a module after it moved

- **What happened:** A pull request moved the gateway's route table into `@k2b/cloud`. Every workspace typecheck passed, but `tests/app-pwa-gateway.integration.test.ts` still imported the old file, and the unit and integration jobs failed in CI with `Cannot find module`.
- **Root cause:** The root `tests/` folder belongs to no workspace, so no typecheck covered it. A first check of the folder also found 17 older type errors in seven test files. Platform contracts had changed under them (a removed session field, a required request authority, a new function argument), and the tests still passed because the paths they exercise do not read the missing or extra values.
- **Error class:** Test code outside every workspace drifts from the contracts it calls, and stale imports surface only when the suite runs.
- **Guard:** The `typecheck` rule also checks `tests/tsconfig.json` and fails on every diagnostic in a root test. The root `package.json` declares the packages these tests import. `scripts/checks/typecheck.test.ts` pins which diagnostics count.
