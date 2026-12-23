### Unrelated rendering exhausted the time for a browser check

- **What happened:** The shortcut and balance chart checks timed out under load. Three later checks tried to use a page the browser had already closed.
- **Root cause:** Each of 24 text samples reloaded the stylesheet. Changing the balance chart also updated the full chart catalog and scrolled between the chart and its controls.
- **Error class:** A browser test rebuilds the page for each sample or updates unrelated examples.
- **Guard:** `help-blocks.browser.test.ts` measures all 24 samples in one document and opens a fresh page for each test. `line-forecast.browser.test.ts` checks the balance chart with its own controls and verifies every registered example separately. Both keep the original time limit.
