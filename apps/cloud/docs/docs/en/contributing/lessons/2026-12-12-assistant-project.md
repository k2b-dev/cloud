### Project navigation must finish as a single action

- **What happened:** Leaving project settings could discard edits. Returning from a chat on a phone left the old URL.
- **Root cause:** Internal navigation bypassed the draft guard and the link completion handler.
- **Error class:** Incomplete navigation transitions.
- **Guard:** The browser tests of the Project settings checked this until Projects went away. Test the same for every page with a draft: cancel each way out, confirm it, and reload after Back.
