### Wait for table layout without waiting for the caret

- **What happened:** The Notebook wide-table browser test exceeded its five-second budget in WebKit. Later teardown errors and a WatchDogQueue SIGTRAP obscured the earlier timeout.
- **Root cause:** A remote reproduction recorded a finite 1.2-second `cm-blink` animation inside the document-wide animation barrier. Removing unrelated animation waits moved the timeout to the final Done tap: the combined sticky-column and menu flow still exceeded five seconds. Frame probes did not establish a long synchronous editor task or the cause of the later SIGTRAP.
- **Error class:** Unrelated browser workflows and animation barriers consume one test's deadline.
- **Guard:** Sticky-column geometry and phone-menu layout now have separate cases within the existing deadlines. They wait for the row control, applied horizontal scroll, and the menu sheet's own motion before reading geometry. Both request reduced motion and start a long, visually unchanged caret-layer animation, so reintroducing a document-wide barrier after activation fails. The table, touch-target, reserved-space, document, and focus assertions remain in place.
