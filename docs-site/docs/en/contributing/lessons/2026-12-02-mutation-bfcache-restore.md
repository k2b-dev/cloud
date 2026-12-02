### A restored page kept a navigation mutation busy

- **What happened:** Back restored a page with its mutation still loading, its action button busy, and Cancel disabled. The mutation had started a document navigation and deliberately awaited a promise that never settled.
- **Root cause:** A back/forward cache restore retains JavaScript state and pending promises. Full Chromium restored the page even with Cloud's `Cache-Control: private, no-store` header. Default Playwright runs hid this behind `--disable-back-forward-cache` and the headless shell's own bfcache restriction.
- **Error class:** An in-memory in-flight state survives a page restore that the code assumed never happens.
- **Guard:** `mutation.create()` aborts active calls on persisted `pageshow`. Synthetic restore tests cover pending hooks, loading calls, completed calls, lifecycle hooks and reuse; the real Chromium test in `packages/stdlib/test/mutation-bfcache.browser.test.ts` uses the full binary with bfcache enabled and verifies the bound v2 Button, enabled Cancel and retained input. The SSR test verifies that creating a mutation installs no browser listener.
