### Equal values must not restart event-driven work

- **What happened:** Updating a Grids v2 draft with its stored values increased its revision and produced another saved event. An automation that wrote the same values for each event could keep triggering itself.
- **Root cause:** The engine included explicitly patched fields in the UPDATE even when their encoded values were unchanged, and always incremented the revision.
- **Error class:** A mutation reports a change when its effective stored values have not changed.
- **Guard:** The shared SQLite and rsql write-path suite checks scalar, list and computed values, unchanged stamps and history, concurrent changes and deletion, and finalised-record refusal. The capability integration test delivers the saved change, writes the same values as a directly granted Code account, and checks that no further event appears. The round-trip pin keeps unchanged updates at two calls while still enforcing the guarded turn.
