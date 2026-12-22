### A file tool needs one visible way to start

- **What happened:** A document could offer two file pickers at once. The empty photo workspace stopped partway down the phone screen, and the PDF editor left space unused.
- **Root cause:** Empty content repeated the workspace action. The canvases and the stacked panes sized themselves to their contents even when a single visible pane owned the remaining space.
- **Error class:** Responsive layout duplicates an action or drops its available height.
- **Guard:** Tools browser tests measure the editor and empty states at three widths. They count the visible actions, then exercise conversion, failure, cancellation, and recovery.
