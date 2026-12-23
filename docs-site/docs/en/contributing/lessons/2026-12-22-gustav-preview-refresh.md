### A chat update closed the selected tab and reloaded open previews

- **What happened:** An update to the sources could replace a visible mail draft with a loading indicator or move a reader from Files back to the overview.
- **Root cause:** Each snapshot replaced every row and the file source. The panel also reset the selected tab on every snapshot of the same chat.
- **Error class:** A fresh response resets interface state that belongs to a stable record.
- **Guard:** `AssistantV2.chat.browser.test.ts` moves an expanded draft during a live update and checks the same preview element and read count. A new delivery at the same path must reload once. The test also checks the selected tab and a switch to another chat.
