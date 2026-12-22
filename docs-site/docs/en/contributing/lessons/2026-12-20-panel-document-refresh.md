### Undo in a panel left the sent message on screen

- **What happened:** Pressing Undo could cancel the scheduled send but fail to put its draft back in the panel.
- **Root cause:** Outside a swap scope, refreshing assigned the same path again. The browser could start a cross-document transition or treat a URL with a fragment as an anchor change.
- **Error class:** A document refresh acts like a new navigation.
- **Guard:** The SSR navigation test checks that the current history entry reloads with its query and fragment intact. Both Mail draft panel browser suites verify Undo and the editable draft in the same frame.
