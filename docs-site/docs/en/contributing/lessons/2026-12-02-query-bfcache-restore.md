### A query stayed loading after Back restored its page

- **What happened:** A query with an unfinished load stayed loading when Chromium restored its document from the back/forward cache, including with Cloud's `Cache-Control: private, no-store` page header.
- **Root cause:** The query kernel retained its active request across document suspension without restarting it on a persisted `pageshow`. Playwright's default `--disable-back-forward-cache` flag hid that lifecycle; its headless shell also disables the cache.
- **Error class:** An in-memory in-flight state survives a page restore that the code assumed never happens.
- **Guard:** `query.test.ts` exercises persisted restores, promise coverage, continuous loading flags, pagination cancellation, inactive owners, registry cleanup, throwing consumers, and reentrant abort handlers. Restore snapshots capture the active work before invoking handlers, so newly started work survives. `query.ssr.test.ts` guards listener-free server rendering. `query-bfcache.browser.test.ts` uses full Chromium with the default cache-disabling flag removed and asserts a real persisted restore restarts the load.
