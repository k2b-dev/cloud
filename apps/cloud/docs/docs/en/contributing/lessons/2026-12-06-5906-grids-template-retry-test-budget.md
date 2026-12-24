### Give each viewport its own browser test deadline

- **What happened:** The Grids template-install retry test timed out under WebKit in CI and blocked unrelated pull requests.
- **Root cause:** The test ran the 1440 px and 390 px flows sequentially within one default five-second deadline.
- **Error class:** Independent browser scenarios share one test deadline.
- **Guard:** Each viewport now has its own named test in `automations.browser.test.ts`, with the same assertions, cleanup, and unchanged default deadline.
