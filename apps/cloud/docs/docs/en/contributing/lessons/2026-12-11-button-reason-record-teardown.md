### Closing a record tears down its disabled button and reason together

- **What happened:** With the pre-#6261 button implementation, clearing a record and its disabled button's reason together throws a page error during teardown. Removing a button with a constant reason alone does not reproduce it.
- **Root cause:** MarkReason's cleanup reads an element through a non-keyed Show accessor after its reason condition has changed. The keyed branch introduced in #6261 keeps the element available during cleanup.
- **Error class:** A conditional accessor escapes its valid branch into a portal, effect, or cleanup handler.
- **Guard:** One regression in `packages/ui/src/v2/button-reason.browser.test.ts` clears a record after its reason tip mounts, with the tip open and closed, repeats each teardown after remount, and asserts the page error list stays empty. Temporarily restoring the pre-#6261 accessor makes the regression fail.
