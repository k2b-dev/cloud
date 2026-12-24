### A notice retry re-read a failure after clearing it

- **What happened:** Retry actions in the access editor, device recovery and maintenance stopped before completing their recovery.
- **Root cause:** Notice keyed its actions by label, but each retained button read the caller's actions getter through the current array index. Clearing a failure during a press invalidated that getter before the child was disposed, throwing during the retry's state update.
- **Error class:** A retained child re-reads parent-owned data after its lifetime ends, interrupting a state transition.
- **Guard:** Notice reads the caller's getter in one memo and retains each child's last valid action until disposal. `action-busy.browser.test.ts` checks successive retries with fresh closures and removed actions, both without busy and with an explicit idle busy state, alongside focus, dimensions and reorder guards. The existing permission-editor, device-recovery and maintenance suites exercise the consumers unchanged.
