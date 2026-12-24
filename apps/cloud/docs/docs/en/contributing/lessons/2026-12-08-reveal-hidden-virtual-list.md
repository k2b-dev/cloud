### A row revealed in a hidden virtual list never took the focus

- **What happened:** Mail's phone layout hides the conversation list behind an open conversation. After a deep link to a conversation, the way back revealed the row that was open, and the focus fell to the page.
- **Root cause:** A windowed list draws rows only while it is visible, and it learns that it is visible from a resize observer, which runs after the next frame. `reveal` tried now, in a microtask and in the next frame, then gave up, because the list had not drawn a row yet.
- **Error class:** A step that waits a fixed number of frames for a window that only draws once it is shown. A plain `List` hides this gap, because it keeps every row in the DOM.
- **Guard:** `packages/ui/src/v2/virtual-list.browser.test.ts`, "a reveal while the list is hidden waits until it shows". It runs in a `VirtualList`, a windowed `Table` and its phone form, and needs the row focused and in view once the list shows. A control in view that took the focus while the list was hidden must keep it.
