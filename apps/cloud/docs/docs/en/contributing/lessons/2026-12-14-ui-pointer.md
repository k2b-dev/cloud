### Clickable controls showed the default cursor

- **What happened:** Sidebar links, buttons, tabs, and their icons and counts showed an arrow. The same happened on menu items, choice labels, and links stretched across rows and tiles.
- **Root cause:** Several controls in `@k2b/ui/v2` set the default cursor explicitly. Stretched links also reset the browser's link cursor with `all: unset`.
- **Error class:** A component reset removes a visual cue from the element that receives the click.
- **Guard:** `packages/ui/src/v2/pointer.browser.test.ts` hovers over real controls and checks the cursor under the mouse, including disabled, pending, and static cases.
