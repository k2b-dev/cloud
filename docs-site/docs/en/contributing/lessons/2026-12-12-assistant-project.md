### Project navigation must finish as a single action

- **What happened:** Leaving project settings could discard edits. Returning from a chat on a phone left the old URL.
- **Root cause:** Internal navigation bypassed the draft guard and the link completion handler.
- **Error class:** Incomplete navigation transitions.
- **Guard:** The assistant browser tests cancel each settings exit, focus a new chat after confirmation and reload after Back.
