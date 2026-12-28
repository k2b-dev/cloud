### Virtual list behavior and scroll timing need different guards

- **What happened:** The cached-empty-page check exceeded its 50 ms heartbeat
  limit in WebKit. Phone list/table scroll checks exceeded a 16.7 ms p95 target
  in CI, although DOM and memory stayed bounded (#5405).
- **Root cause:** A heartbeat gap includes runner scheduling delays. The
  scroll test awaited 2,000 real frames for every functional run, and its
  performance target had little reserve: one CI run measured 16.9/17.6 ms on
  phones; another measured 10.4/11.1 ms. The reported 35-second failures were
  assertion failures, within the existing 120-second deadline.
- **Error class:** A shared runner's elapsed time decides a functional gate
  instead of the component's work and observable state.
- **Guard:** Empty cached pages must each yield a frame, stop after ten, show
  Retry and resume only on request. The scroll gate drives 2,000 controlled
  frames, bounds mounted rows and newly rendered rows per update, checks
  contiguous viewport coverage and retains DOM/heap growth limits. Traversal
  must reach index 9,990 and render at least 9,900 new rows, so a wrong
  scroller cannot pass with an unchanged window. Nightly runs the same
  sequence and the same limits on real frames in both engines.
- **The fixed time was wrong at night too (#7085).** Nightly kept the 16.7 ms
  target until 27 December 2026. In 30 nights the same list took between 7.8 and
  20.5 ms, because GitHub's machines differ that much. The job went red on a slow
  machine although lists were no slower, and on a fast machine a list that needed
  half as much time again would have passed. A time in milliseconds describes the
  machine and the list together.
- **Guard for the time:** Nightly measures the current state and one fixed
  commit in turns on the same machine and fails when the median ratio is above
  the allowed difference. It judges the mean of all steps and the mean of the
  slowest 5 %, because a cost in a few steps hardly moves the mean of all. Each
  state scrolls the same steps three times, and the shortest time of each step
  counts. With a single pass, the slowest 5 % of the fixed commit differed from
  themselves by up to 21 %, because one short pause of the machine moves them.
  The steps lie at the top, in the middle and at the end of the list, and each of
  these stretches is also judged alone, so a cost that only some rows have counts.
  `packages/ui/test/virtual-list-comparison.test.ts` runs the whole job without a
  browser and proves that it builds and scrolls both states, and that a list that
  is missing or comes twice fails.
  `scripts/nightly-virtual-list.test.ts` proves that the workflow builds both
  states and that a failure of the job counts.
  [Scroll time of long lists](/en/docs/contributing/testing-ci#scroll-time-of-long-lists)
  says what a red job means.
