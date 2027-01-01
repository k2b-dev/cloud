### The page-change recorder counted 0 bytes for a script that started just before its end

- **What happened:** The Mail perf-baseline test "page-change recorder waits for a slow required script after the
  observed end" failed once in CI with `jsBytes` 0, on a pull request that did not touch Mail.
- **Root cause:** The recorder measures the requests that start inside its window. It took the window's ends from
  Node's precise clock (`performance.timeOrigin + performance.now()`) and compared them with the start stamps of
  Chromium and WebKit, which come from the wall clock. On the test machine the two clocks were 0.4 to 1 ms apart, and
  the gap changed by half a millisecond in three seconds. When Node's clock ran behind, a script that started a moment
  before the end lay after the window, dropped out silently and counted no bytes.
- **Error class:** A time window compares stamps from two different clocks, so a drift between them moves a request
  across the boundary.
- **Guard:** The window's ends come from the wall clock (`Date.now()`), the same clock as the browser's stamps; the end
  rounds up to the next whole millisecond. `page-change-network.browser.test.ts` sets Node's precise clock half a
  millisecond before a held stylesheet's browser start and checks that the stylesheet keeps its bytes. That test fails
  with the old window.
