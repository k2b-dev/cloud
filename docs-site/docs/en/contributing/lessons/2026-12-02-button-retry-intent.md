### A failure's retry acted on what was selected by then

- **What happened:** The toast of a failed v2 `Button` offers Retry, and Retry ran the button's `action` again. In a migration that had not landed (#5111), a failed deletion of one version, a click on another version and then Retry would have deleted the other one.
- **Root cause:** `action` is a closure over what is selected now, and Retry ignored `disabled`. #5108 had chosen `action` so that code behind `await mutate()` also ran after a retry.
- **Error class:** A retry evaluates the deed again instead of repeating the intent that failed.
- **Guard:** Retry repeats the failed call (`mutation.failure()`) with its variables. It does nothing, and says so, when every bound button is gone or disabled. Three cases in `button-mutation.browser.test.ts` fail on the old code: the selection changed, the button is disabled, the button is gone. What follows a success now stands in `onSuccess`. There is no repository rule: an `action` usually calls a named function, and a syntax check cannot tell a selection from the row the button stands in.
