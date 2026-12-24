### The interaction recorder bounded its request window with three clocks

- **What happened:** The Mail perf baseline counts the requests an interaction starts between the action and the
  painted end state. It stamped each request with Node's precise clock, took the window's edges from the page's
  precise clock, and compared them with Playwright's request start, which is the wall clock. A request that starts
  right after the action could fall out of the window, and its bytes did not count.
- **Root cause:** `performance.timeOrigin + performance.now()` in Node and in the page each drift from the wall clock,
  so edges from one clock and starts from another disagree by up to a few milliseconds. The candidate margin hid this
  for Node's stamp, but the final comparison had no margin. This is the class of #6185.
- **Error class:** Times from different clocks compared at an exact edge.
- **Guard:** The page stamps the action and the end state on the wall clock as well, each in the document that saw it.
  `interactionWindow` in `packages/mail/scripts/perf-baseline/browser.ts` builds the window only from these wall-clock
  stamps, and the host stamps requests with `Date.now()`. `interaction-window.browser.test.ts` sets the page's precise
  clock 50 ms behind and checks that the request the click starts lies in the window. It fails when the window uses the
  page's precise clock again.
