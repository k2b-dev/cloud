### Opening a contact from Cloud search lost the list position

- **What happened:** Returning from a search result on a phone jumped to the result in the list. A result from another book also cleared the list filters.
- **Root cause:** The directory used the same book for the list and the detail. It tried to focus the selected row even when the user came from search.
- **Error class:** A detail view overwrites the navigation state of its parent list.
- **Guard:** Browser tests return to the second page of a filtered list after opening a result from either book. An integration test checks read access to both books on reload.
