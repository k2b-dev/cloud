### Bind each retention decision only to the operation it owns

- **What happened:** The record-retention decision existed in service tests but was not installed when Grids started.
- **Root cause:** A shared guard installer covered more operations than the record-only decision could authorize.
- **Error class:** A missing production binding, or a binding with a broader scope than its decision, changes which requests succeed.
- **Guard:** `runtime.test.ts` pins the separate record binding alongside the schema binding. `v2/retention.integration.test.ts` exercises HTTP removal before and after the retention boundary, with a Hold and without a guard, preserves audit images, and checks that unrelated operations keep their existing guard. `frontend/v2/trash/trash.browser.test.ts` checks that known retention refusals explain the reason without a pointless retry.
