### Wait for table layout without waiting for the caret

- **What happened:** The Notebook wide-table browser test exceeded its five-second budget in WebKit. Later teardown errors and a WatchDogQueue SIGTRAP obscured the earlier timeout.
- **Root cause:** A remote reproduction recorded a finite 1.2-second `cm-blink` animation inside the document-wide animation barrier. Repeated barriers made an unrelated caret part of the layout test's deadline. Frame probes did not establish a long synchronous editor task or the cause of the later SIGTRAP.
- **Error class:** A global animation barrier waits for activity unrelated to the asserted state.
- **Guard:** The wide-table case waits for the row control, applied horizontal scroll, and the menu sheet's own motion before reading their geometry. It requests reduced motion and starts a long, visually unchanged caret-layer animation, so reintroducing a document-wide barrier after activation fails within the existing test budget. The table, touch-target, reserved-space, document, and focus assertions remain in place.
