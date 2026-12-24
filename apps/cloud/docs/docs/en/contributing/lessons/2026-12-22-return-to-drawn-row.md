### Returning from a task lost the focus on its row

- **What happened:** On a phone, stepping to the next task and returning to a scrolled Spaces table left the keyboard focus on the page.
- **Root cause:** The table read the scroll position for pagination and also drew the previous window of rows. The update detached the link as it received focus.
- **Error class:** A fresh scroll position is paired with an outdated set of rows.
- **Guard:** The virtual table test hides a scrolled table and returns to a nearby row already in the window. The Spaces test crosses a page boundary after a failed request and checks the exact link in focus.
