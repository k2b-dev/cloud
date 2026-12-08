### A committed purge intent must not bypass a preservation hold

- **What happened:** A record purge retry could remove a saved draft without checking the current preservation guard.
- **Root cause:** The service treated a durable intent as continuing authorization for a later external effect.
- **Error class:** Stale authorization across a retry boundary.
- **Guard:** The trash integration tests race Hold admission with an in-flight purge, refuse admission while its intent is pending, and verify that a changed or unavailable guard preserves the snapshot on retry. Post-storage completion remains idempotent and keeps historical audit images.
