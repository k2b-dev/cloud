### A field editor's divider reaches the end of its workspace

- **What happened:** The divider beside a short configuration editor stopped above the bottom of the page.
- **Root cause:** A content-sized ported grid owned the border instead of the workspace's shared column layout. The shared save bar also reserved space outside nested columns, shortening their divider.
- **Error class:** A structural divider was tied to content height rather than its containing workspace.
- **Guard:** The configuration browser suite checks the shared Pane.Split seam against the workspace bottom, including after scrolling a long field list and closing and reopening the editor. The shared bar-room test checks full-height nested seams while keeping the final row above the save bar.
