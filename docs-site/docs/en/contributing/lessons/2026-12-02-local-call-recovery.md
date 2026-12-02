### A local effect ran again after the editor restarted

- **What happened:** An append succeeded locally, but its result did not reach Cloud. A fresh editor bridge executed the same pending call again. Evicting a delivered in-memory receipt also allowed an old stream snapshot to repeat the effect.
- **Root cause:** Local call receipts existed only in process memory. A stream snapshot describes pending work; it does not prove that no client has already executed it.
- **Error class:** Repeating an effect after losing the acknowledgement or its process-local deduplication state.
- **Guard:** `local-call-recovery.test.ts` exercises exclusive claims, child-process crash windows, competing owners, stale snapshots, receipt eviction, result storage failure, and Stop. `acp.test.ts` guards a fresh bridge after failed delivery and settlement on 404/409 or rejected output. `local-tools.test.ts` pins claims after approval for all four effectful tools. Recovery stores intent before the effect and the result before delivery, checks Cloud's pending action after claiming, and reports an unknown outcome instead of taking over a lost claim.
