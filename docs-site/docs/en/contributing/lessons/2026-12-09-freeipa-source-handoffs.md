### Keep directory handoffs complete and owned

- **What happened:** Direct group writes did not immediately update Core's GID. A slow source preview could lose its HTTP connection, and accepted takeovers were absent from maintenance draining.
- **Root cause:** The direct payload omitted a field carried by full snapshots; the preview kept the default idle budget; takeover promises had no runtime owner. Reconciling transaction wrappers also required preserving post-commit delivery wakeups alongside lock bounds.
- **Error class:** Incomplete data and lifecycle handoffs between independently owned services.
- **Guard:** Group-write integration tests deliver pending rows into Core and read its identity inventory. Source-route tests exercise a real slow HTTP preview, cancellation, timeout restoration, and admission. Source-switch tests abort the starting request and verify maintenance and shutdown drain the accepted run. Administrator and source-removal tests pin transaction ownership and delivery wakeups after commit. Snapshot tests require ID-range reads and an actionable refusal.
