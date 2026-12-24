### A browser timing budget needs measured runner reserve

- **What happened:** An unrelated Grids change failed the AI administration browser test because a provider with 1,000 models became ready in 1,552 ms against a 1,500 ms limit.
- **Root cause:** The WebKit wall-clock limit had no measured runner reserve. In 20 PR and Main merge-queue runs on December 3–4, 2026, the same provider route ranged from 707 to 1,552 ms; the failing run's ordinary warm-up page also took 1,258 ms. The Grids diff changed no AI, UI or SSR sources.
- **Error class:** A performance guard treats shared-runner variation as a product regression.
- **Guard:** Keep both ready-time assertions, using the observed WebKit maximum plus 10% (1,708 ms), with the measurement date, tested SHA and run in the test comment. Keep Chromium's limit and the strict 100-row, search, deep-link and dialog-row guards unchanged. Refresh the measurement before changing the limit again.
