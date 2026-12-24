### Optional stream metadata must preserve retained reservations

- **What happened:** Transfers prepared before an upgrade could no longer write, reconcile status or abort. A failed stream snapshot write could also freeze an otherwise retryable business key.
- **Root cause:** Providers normalised missing optional resource metadata as an empty current call. Core classified its own cache failure as an uncertain provider response, and looked up expired snapshots before checking the grant deadline. Oversized references produced a generic schema refusal.
- **Error class:** A continuation requires newly added metadata; a platform preparation failure is mistaken for uncertain domain effects.
- **Guard:** Stream regressions cover missing-header write, status and abort, expiry before cache lookup, and a stable reference-size refusal. Signed bridge tests fail snapshot SET during both initial preparation and replay, then retry the same business key and publish once.
