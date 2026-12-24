### Escape stopped closing the file details pane

- **What happened:** After expanding and collapsing the history of a file, Escape left the pane open and focus stayed on the history control.
- **Root cause:** The embedded file preview uses an open inline dialog. The workspace treated every open dialog as an overlay that owned the keyboard.
- **Error class:** Keyboard ownership inferred from the presence of a dialog without checking its presentation.
- **Guard:** `app-workspace-controller.behavior.test.ts` covers both presentations. `History.browser.test.ts` follows the keyboard from the file history back to the Details button in both locales.
