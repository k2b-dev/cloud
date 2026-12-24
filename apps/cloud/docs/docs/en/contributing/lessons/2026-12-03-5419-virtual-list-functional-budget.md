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
  sequence on real frames in both engines with the unchanged 16.7 ms target;
  a miss fails the job. No timeout or performance target is increased.
