### API headings showed a narrow hover background

- **What happened:** Hovering over an operation group highlighted only part of the list width.
- **Root cause:** A rule for every summary painted the area before the separate link button. Route links use the full row.
- **Error class:** A shared selector gave two controls with different bounds the same hover treatment.
- **Guard:** A browser test moves the pointer from the Spaces invitations heading to its first route and checks that only the route gets a background.
