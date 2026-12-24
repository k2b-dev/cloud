### Opening Address Book Settings Waited for Unrelated Directory Queries

- **What happened:** After creating an address book, the user could not grant access while Contacts loaded the list of books and counted contacts.
- **Root cause:** The save handler waited for the directory. Settings can request the new book and its permissions as soon as the server returns the ID.
- **Error class:** A secondary query blocks the next action after a successful write.
- **Guard:** A browser test holds both responses while the user opens Access. A new contact must wait for the book’s permissions and then target that book.
