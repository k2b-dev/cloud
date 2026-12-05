### A trash readiness budget needs measured WebKit reserve

- **What happened:** An unrelated Mail change failed the Grids trash browser test because 100 rows from a thousand deleted drafts became ready in 1,501 ms against a 1,500 ms limit.
- **Root cause:** The WebKit wall-clock limit had no measured runner reserve. A time-stratified sample on December 4–5, 2026, recorded 30 ready times from 14 PR and 16 Main merge-queue runs: p50 1,214 ms, p95 1,386 ms and maximum 1,501 ms. Later runs fell back below the limit; the sample did not identify a sustained regression tied to a specific merge.
- **Error class:** A performance guard treats shared-runner variation as a product regression.
- **Guard:** Keep the trash ready-time assertion, using WebKit's measured maximum plus 10% (1,652 ms), with the sample window, count, tested SHA and run in the test comment. Keep Chromium's limit, the 100-row DOM bound, next-page link, single stylesheet assertion and clean-layout checks. Refresh the measurements and check for a regression before changing the limit again.
