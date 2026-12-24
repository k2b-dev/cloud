### Marking all chats as read blocked the next request

- **What happened:** With fifty unread chats on screen, the next batch could wait several seconds for the sidebar.
- **Root cause:** Each read receipt refreshed the whole list before the browser could paint the result.
- **Error class:** A burst of independent events caused repeated rendering of intermediate states.
- **Guard:** Chat store tests distinguish sidebar receipts from changes to the open chat. Browser tests pause the second batch and check the first fifty rows before allowing the last one through.
