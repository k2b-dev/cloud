### Calibrate each browser's timing reserve from its own CI samples

- **What happened:** The AI administration browser test failed in Chromium when the detail of a model beyond the first 100 became ready in 1,545 ms against its 1,500 ms limit.
- **Root cause:** The Chromium limit still had no measured runner reserve after WebKit's limit was calibrated separately. A time-stratified sample of 69 PR and Main merge-queue runs on December 3–5, 2026, recorded 206 worst-case navigations: p50 611 ms, p95 942 ms and maximum 1,545 ms. The sample did not identify a sustained regression tied to a specific merge.
- **Error class:** A performance guard treats shared-runner variation as a product regression.
- **Guard:** Keep both ready-time assertions, using Chromium's observed maximum plus 10% (1,700 ms), with the sample window, count, tested SHA and run in the test comment. Keep the existing WebKit reserve and the strict 100-row, search, deep-link and dialog-row guards. Refresh the measurements and check for a regression before changing either limit again.
