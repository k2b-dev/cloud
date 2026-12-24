### Switching Spaces lost the current view

- **What happened:** Selecting a second Space while looking at a calendar could open a list and force another view change.
- **Root cause:** Sidebar links used the bare Space address. The receiving page then chose its own default view.
- **Error class:** A navigation link drops part of the current view that should follow the user to the next workspace.
- **Guard:** `view-navigation.browser.test.ts` switches Spaces from each of the four views on desktop and phone, checks the link and uses Back. Space-specific filters and task selection stay with their original Space.
