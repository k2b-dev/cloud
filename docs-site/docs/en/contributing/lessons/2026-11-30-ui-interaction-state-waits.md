### Wait for the interaction's final state

- **What happened:** WebKit occasionally read an intermediate sortable destination or rejected a CommandMenu test when its restored trigger started a tooltip fade.
- **Root cause:** The tests waited for any drop line or global animation quietness rather than the result each interaction needed.
- **Error class:** Browser assertions synchronized to an intermediate or unrelated state.
- **Guard:** The sortable browser test waits for the destination row's exact drop marker. The CommandMenu Enter test waits for dialog closure and restored trigger focus. The shared animation settling helper remains strict.
