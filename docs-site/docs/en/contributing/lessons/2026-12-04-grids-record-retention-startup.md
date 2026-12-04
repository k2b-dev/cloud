### Bind each retention decision only to the operation it owns

- **What happened:** The record decision was implemented but not installed at startup; the binding now covers record removal only.
- **Root cause:** Startup installed the schema decision but omitted the record decision.
- **Error class:** A missing runtime binding changes which requests succeed despite passing service tests.
- **Guard:** `runtime.test.ts` pins the separate record binding alongside the schema binding. `v2/retention.integration.test.ts` exercises HTTP removal before and after the retention boundary, Hold refusals and unavailable evaluations, preserves audit images, and checks that unrelated operations keep their existing guard. `frontend/v2/trash/trash.browser.test.ts` checks that known retention refusals explain the reason without a pointless retry.
