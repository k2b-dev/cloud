### A production island build takes a package's development exports

- **What happened:** The production island build of the Mail v2 fixtures shipped `@ui-sdk/core`'s development-only accessible-name check, which ran in a timer after mount and forced a style recalculation of about 150 ms in WebKit.
- **Root cause:** Bun adds the `development` export condition to every build unless `process.env.NODE_ENV` is `production`, also beside an explicit `production` condition. `buildIslands({ dev: false })` set only the condition, so a build without `NODE_ENV=production` (test fixtures, third-party builds) resolved the development variant. Cloud's image builds set the variable and were not affected.
- **Error class:** A build mode that depends on the building process's environment instead of the build's own options.
- **Guard:** `buildIslands` defines `process.env.NODE_ENV` as `production` for production builds and their variant discovery. `build.test.ts` builds an island that imports a package with a `development` private import under the test runner's `NODE_ENV` and fails when the production output holds the development code.
