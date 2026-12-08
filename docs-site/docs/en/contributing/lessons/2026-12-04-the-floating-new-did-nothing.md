### The floating "Neu" did nothing on the phone

- **What happened:** On a 390 px phone, "Neu" in a Files folder and "Neu in …" in a Grids base floated at the bottom right, but a press on it did nothing. Both pages give `Workspace primary` an action with `items` (what "Neu" makes), and the sidebar and head showed that menu only on a wide screen.
- **Root cause:** The floating button of `Workspace` rendered every `primary` as a plain button or link and ran only `onClick`; it ignored `items`, which an `Action` allows and which the sidebar's and head's buttons open as a menu.
- **Error class:** One component renders a shared type (`Action`) without one of its forms, so that form silently does nothing in that place.
- **Guard:** `packages/ui/src/v2/fab-menu.browser.test.ts` presses the floating "Neu" with entries at 390 px in Chromium and WebKit, expects its menu with every entry and the chosen entry's deed, and checks the button keeps its place.
