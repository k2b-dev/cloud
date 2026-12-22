### Deleting an address book reset unrelated contact lists

- **What happened:** Deleting one address book also closed a contact in another book and cleared the current filters.
- **Root cause:** The settings dialog always returned the directory to all contacts after deletion, even when the deleted book was outside the current view.
- **Error class:** A mutation in a sibling view resets unrelated navigation state.
- **Guard:** The Contacts directory browser tests delete a book from scoped and shared lists, check the selection, filters, and list reads, and retry a failed read without repeating the deletion.
