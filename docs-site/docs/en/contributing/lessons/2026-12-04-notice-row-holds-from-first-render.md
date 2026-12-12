### A reserving NoticeRow held its height only from its first frame

- **What happened:** A `NoticeRow` with `reserve` shrank from the height the server sent when a state change came before the row's first frame. In the merge queue of #5480, a test that ended a question right after the island started found a card of 94 px instead of 134 px.
- **Root cause:** The row measured its height only in the first `ResizeObserver` delivery, one frame after the island's first render. A state that came before that frame, such as data an island already has and resolves as it starts, replaced the content first. The row then held the height of the end state.
- **Error class:** A component that keeps a measured value starts measuring at the first observer delivery, not at its first render, so a change in between is lost.
- **Guard:** The row now holds its height in a microtask after the mount, after its controls are chosen. `notice-row-reserve.browser.test.ts` ends the question in a microtask right after the island starts, before any frame, and checks the height the server sent. Without the fix the test fails with 94 px.
