### A retry strip keeps its action and the result usable

- **What happened:** Starting Retry disabled the focused action and could replace retained data with placeholders.
- **Root cause:** Recovery presentation followed every refreshing state and disabled its trigger, despite query.refresh already coalescing repeated presses.
- **Error class:** Async recovery loses keyboard focus or the last usable result.
- **Guard:** Core browser tests hold a retry response and assert that the same rows and Notice remain connected, strip height stays unchanged, keyboard focus remains on an enabled text action and a second Enter coalesces into the active read. Source IDs guard retained results; failed Linux and mail-log filter reads replace old rows with Failed until a retry loads the requested source.
