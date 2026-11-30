### Wait for a cleared search before choosing the archive

- **What happened:** The Assistant history test repeatedly failed to select the archived view in WebKit. Current main has replaced the reported filter-menu choice with an archive tab.
- **Root cause:** Suspected: interaction overlapped the debounced search reset. The old test and its replacement selected the archived view immediately after clearing search, without observing the reset result. The historical menu failure has not been reproduced on the replacement interface.
- **Error class:** Browser assertions synchronized to an intermediate or unrelated state.
- **Guard:** The All chats browser test waits for all 20 fixture rows to return and layout to settle after clearing search, then checks the archive tab's selected state before restoring a chat. Existing test budgets remain unchanged.
