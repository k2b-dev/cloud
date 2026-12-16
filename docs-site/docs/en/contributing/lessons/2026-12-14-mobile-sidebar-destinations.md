### Pages lost their destinations when the sidebar disappeared

- **What happened:** On narrow screens the Files landing pages and the Grids base trash offered only the app switcher.
- **Root cause:** The pages supplied the desktop sidebar alone. The phone bar needs the same destinations from `V2WorkspaceNavigation`.
- **Error class:** A responsive layout hides the only path to a destination.
- **Guard:** `FilesStart.browser.test.ts` checks the shell marker on narrow screens. The Grids trash render test checks that the first menu snapshot contains the overview and trash links.
