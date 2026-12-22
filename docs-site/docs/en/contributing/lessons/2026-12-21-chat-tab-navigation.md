### A chat opened from All chats lost its address

- **What happened:** The side panel showed the chosen chat, but reloading it brought back the empty panel.
- **Root cause:** Restoring workspace tabs started a second navigation while the chat link still waited for its data. It replaced the previous address and cancelled the link.
- **Error class:** A query update for a child view took ownership of the parent navigation.
- **Guard:** The workspace controller tests keep the original history entry and pending link intact. The browser test opens a chat from the side panel and checks its address.
