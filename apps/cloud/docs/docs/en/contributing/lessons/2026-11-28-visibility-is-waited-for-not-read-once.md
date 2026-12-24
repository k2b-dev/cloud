### A browser test read visibility once and failed in WebKit

- **What happened:** The Core administration browser test "the PDF test reports in a toast and a failure in place; the legacy settings go after one question, and the cache clears" failed in WebKit in the merge group of an unrelated pull request. "No legacy settings found." was not on the page yet when the test looked (#4606).
- **Root cause:** `expect(await page.getByText(…).isVisible()).toBe(true)` reads the page once. The text appears only after the delete request returns, and WebKit in CI was slower than the read.
- **Error class:** A browser test asserts a one-shot `isVisible()` or `isHidden()` right after an action, instead of waiting for the state.
- **Guard:** `BaseArea.browser.test.ts` now waits with `locator.waitFor({ state: "visible" })` for all eight states it checks. The rule `one-shot-visibility` rejects new `expect(await … .isVisible()/.isHidden()).toBe(…)` assertions in browser tests, suites, and harnesses. Its baseline holds the 624 existing ones in 148 files and may only shrink.
