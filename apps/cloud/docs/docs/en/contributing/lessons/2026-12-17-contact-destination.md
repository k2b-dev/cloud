### New Contacts Could Land in a Different Address Book

- **What happened:** Starting a contact in a read-only book opened a draft in another book, potentially shared with different people.
- **Root cause:** The form chose the first writable book both when the user had no destination in mind and when the requested book was unavailable.
- **Error class:** A default silently replaces an explicit access boundary.
- **Guard:** Browser tests switch between read-only and writable books and open direct links to read-only and missing books. They verify the warning before and after the client mounts and check that no draft opens.
