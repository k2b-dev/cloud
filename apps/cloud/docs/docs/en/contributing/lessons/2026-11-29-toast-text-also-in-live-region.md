### A test found a toast's words twice: in the toast and in its announcement

- **What happened:** The Mail WebKit test "Copy Cloud ID writes the permalink and the structured reference from every menu" failed in an unrelated pull request with a strict-mode error: `getByText('Message Cloud ID copied')` resolved to 2 elements (#4741).
- **Root cause:** Every `@k2b/ui` toast also announces its words: 100 ms after it appears, a line with the same text joins the hidden live region. A page-wide `getByText` that found the toast before that line came in passed; on a slow runner the line was already there, and the locator matched both. Only one toast was ever shown.
- **Error class:** A browser test locates feedback by its text across the whole page, where the screen-reader announcement carries the same words.
- **Guard:** The test waits for the toast itself, `[data-k2b-toast-container] .k2b-toast` with the text, as the other toast checks in the Mail suite do. A test that checks the announcement looks inside `[data-k2b-live]` instead.
