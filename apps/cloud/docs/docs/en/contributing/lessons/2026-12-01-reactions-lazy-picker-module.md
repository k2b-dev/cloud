### Lazy data still left picker code in the initial island

- **What happened:** An island using only Reactions loaded the emoji index before anyone opened the picker.
- **Root cause:** Reactions imported EmojiPicker statically; only the dataset had a dynamic import.
- **Error class:** A lazy feature retains an eager implementation dependency.
- **Guard:** reactions.bundle.test.ts checks the complete static chunk closure for both picker and index. reactions.browser.test.ts holds and aborts the picker chunk to verify loading, retry, stable geometry and focus return.
