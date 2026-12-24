### Opening a chapter while the book loaded could leave the first note in view

- **What happened:** A reader clicked a chapter in the sidebar and the first note stayed open.
- **Root cause:** The book used `navigate` on mount to reflect its reading mode in the address. That canceled a page request already started from the server-rendered sidebar.
- **Error class:** A late initialization overrides a newer user action.
- **Guard:** A controller test starts a navigation before mounting the book. It checks that the initial mode uses `replaceUrl` without canceling the request.
