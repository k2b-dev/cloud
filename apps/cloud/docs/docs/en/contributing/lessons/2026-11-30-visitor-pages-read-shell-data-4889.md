### Visitor pages read the shell's data they never show

- **What happened:** A signed-in visit to a page without the shell, such as one in the Empfang frame, read the rail, announcements, Help, panel consent, code approvals and screen preferences on every request. These are database reads and cache work for parts the page never renders.
- **Root cause:** The SSR wrapper preloaded the shell's data for every signed-in page before the render. Only the render knows whether the page uses `Layout` or `MinimalLayout`.
- **Error class:** Request-wide preloading decided before the code that consumes the data has run.
- **Guard:** The wrapper renders first. `Layout`, `AdminLayout` and the admin navigation call `requireShellData`, and the wrapper reads the data and renders again only when they ask (`packages/cloud/src/ssr/shell-preload.ts`). `shell-preload.test.ts` counts each read for a visitor page (none) and a shell page (one each). `shell-preload.integration.test.ts` pins zero statements for the visitor page with `scripts/fixtures/sql-meter.ts`.
