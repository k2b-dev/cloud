### Remove a retired cross-app flow at every entry point

- **What happened:** Space events offered an invitation draft dialog and CLI commands that the product no longer supports.
- **Root cause:** Spaces owned a direct Mail sender lookup and draft flow across its UI, HTTP routes, Commands and SSR detail snapshot.
- **Error class:** A retired feature remains reachable through another entry point.
- **Guard:** The Spaces workspace state test requires event details without Mail or `invitationContext`; the screen browser test requires no invitation draft controls or Mail reads. The existing Mail calendar integration tests preserve import, response and attachment behavior. No migration changes the retained delivery data.
