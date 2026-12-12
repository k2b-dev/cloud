### A scale-test client omitted the shared-text document generation

- **What happened:** The nightly Notebooks fan-out scenario received `RESYNC_REQUIRED` instead of replay readiness (#4091), so it never tested cross-replica delivery.
- **Root cause:** Its old wire messages omitted `restoreRevision` on replay and publication. The shared-text room requires an explicit initial null generation, then the confirmed generation and replay cursor on the edit.
- **Error class:** A handwritten acceptance client drifts from its application's current transport contract.
- **Guard:** `scripts/scale-acceptance.test.ts` validates the actual scenario's replay and publish messages against the shared-text room schema, including a nonzero generation and a nullable cursor. The real two-replica scenario still requires the exact Yjs documents to converge.
