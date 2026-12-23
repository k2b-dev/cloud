### Chat results inherited dashboard panels

- **What happened:** Charts and tables appeared in separate rounded boxes inside an answer.
- **Root cause:** Chat reused the dashboard layout with its padding, shadow and outer border. Browser tests required the shadow.
- **Error class:** A shared layout carried one host’s visual treatment into another.
- **Guard:** Chat browser tests check flat results, aligned text and row dividers with both app data and view files. They also check the approval tint before and after confirmation.
