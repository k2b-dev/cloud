### A date field kept refused text when its value was set again

- **What happened:** Someone typed `31.11.2026` in a due date and pressed "Today". The text and the red mark stayed when today was the date from before.
- **Root cause:** The field reads its `value` again when it changes. A signal that gets the value it already has notifies nobody, so the field never heard of the press.
- **Error class:** A control with a draft of its own waits for a changed value, but the page sets the same one.
- **Guard:** `typed-validity.browser.test.ts` presses a quick value and a button of the page while the field holds refused text, with the day the page already has. `Presets` tells the field about a press, and the three date and time fields have a `reset`.
