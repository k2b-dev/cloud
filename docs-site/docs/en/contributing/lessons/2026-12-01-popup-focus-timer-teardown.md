### Finish popup focus work before removing the document

- **What happened:** Spaces claim tests passed their assertions, then an SDK popup focus timer threw `document is not defined` after teardown (#4990).
- **Root cause:** Closing the question schedules focus recovery through global timers, outside Happy DOM's timer ownership. Microtask-only waits and view disposal did not finish those timers before the harness removed `document`.
- **Error class:** Deferred popup work outliving its test DOM.
- **Guard:** The shared DOM harness tracks timers scheduled by the installed SDK popup module and fails cleanup with the pending count, cancelling those timers before restoring globals. Claim tests dispose and await `settlePopupTimers()` in `finally`. Harness regression cases prove both the pending-timer failure and successful drainage using a real SDK question. No sleeps, retries, or larger deadlines are added.
