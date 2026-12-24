### Cold WebKit numeric measurements exceeded the test budget

- **What happened:** The weather equal-figures test at 390 px exceeded the default 5 s when run alone, while earlier tests sometimes masked the failure.
- **Root cause:** The test awaited general animation settling and alternated DOM writes with width reads for every probe, repeatedly forcing layout on a cold WebKit page. Its setup checked the workspace rather than the complete forecast and loaded font faces. The numeric styling itself was correct.
- **Error class:** Browser measurements depend on incidental warm state and perform repeated synchronous layout.
- **Guard:** `packages/weather/src/frontend/weather-geo.browser.test.ts` opens its own deterministic forecast with reduced motion, waits for all fixture rows and real Onest faces, then batches probe writes before width reads. It checks every expected numeric cell at both widths with the unchanged 5 s default.
