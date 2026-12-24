### Submitting or clearing a search added a page to history

- **What happened:** The search field could update a list in place while Enter or its clear link opened a new page. Back then returned to a stale filter.
- **Root cause:** Plain HTML forms always submitted a document request. Reset links and several search handlers used the default history behavior.
- **Error class:** Inconsistent history across equivalent controls.
- **Guard:** The navigation tests submit a GET search with repeated fields, clear it, and go Back in a browser. They count document requests and history entries and check that native forms keep their behavior.
