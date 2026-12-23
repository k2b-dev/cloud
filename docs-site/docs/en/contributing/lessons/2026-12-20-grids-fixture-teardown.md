### Slow fixture cleanup disrupted the following Grids suite

- **What happened:** After the retention suite exceeded its cleanup budget, the rules suite lost its RSQL identity.
- **Root cause:** A cleanup hook deleted the bases sequentially. Once it timed out, its final reset could run during the next suite.
- **Error class:** Shared process state outlives a timed-out test hook.
- **Guard:** The retention fixture uses the same explicit teardown budget as the rules and trash fixtures. The database phase runs them together and checks the RSQL writes.
