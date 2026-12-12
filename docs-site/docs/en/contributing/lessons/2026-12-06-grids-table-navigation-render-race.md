### A table restoration wait ran before the table rendered

- **What happened:** The Grids table reload-and-Back browser test intermittently failed on WebKit by reading `scrollTop` from a missing `.k2-scroll` element.
- **Root cause:** The browser fixture awaits its view response at module top level before rendering the table. Document load can finish before that response arrives. Holding the response reproduced the null dereference; after release, the unchanged product restored the rows and scroll position.
- **Error class:** A navigation test treats document load as application render readiness and dereferences an element that does not exist yet.
- **Guard:** The table reload-and-Back test holds the view response across both navigations and checks that its restoration predicate returns false before the table renders. It then waits for the exact saved offset and verifies the visible row, all 216 loaded rows, and exactly one request for the remaining 114 records. No timeout, retry, or browser exclusion is added.
