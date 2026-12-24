### Following a menu link left a reactive calculation behind

- **What happened:** Each mailbox switch from the phone menu created a Solid computation that survived its menu.
- **Root cause:** A conditional expression in a `JSX` property compiled into a memo in the getter. A link reads the getter on a click after rendering has finished.
- **Error class:** A handler allocates reactive state without an owner to dispose it.
- **Guard:** `sidebar-switcher.browser.test.ts` follows the same enhanced link twice through the dismissal hook. The browser harness reports computations created outside a render or root.
