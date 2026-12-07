### A relaunch assertion charged runner load to browser cleanup

- **What happened:** An unrelated pull request failed when Chromium took 4599 ms to launch after a killed browser against a fixed 4000 ms assertion (#5955).
- **Root cause:** The assertion measured browser startup and runner scheduling together with any delay from the preceding browser. It had no baseline for ordinary startup on the current runner, although the harness already documented a slowest launch of 4.9 seconds across about 25,000 CI observations (#3874).
- **Error class:** A fixed startup-performance assertion is used to prove isolation from an earlier cleanup.
- **Guard:** The hung-close test in `packages/ui/test/browser.browser.test.ts` measures its first launch and bounds the next launch by that duration plus five seconds, rounding the documented CI launch variation up from 4.9 seconds. It still requires the preceding process group to be gone, the close to fit the hook budget, the forced kill to be reported, and a working page in the next browser. A long cleanup wait still exceeds the relative bound; normal startup variation is measured against the same test's first launch.
