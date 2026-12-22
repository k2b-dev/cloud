### A sticky table heading covered half of the navigation grip

- **What happened:** A drag that started over the table side of the sidebar divider left the sidebar at its original width.
- **Root cause:** The sticky column heading and the grip shared a stacking context. The heading painted above the grip and intercepted pointer input.
- **Error class:** A local stacking order escapes a component and blocks an adjacent control.
- **Guard:** `grips.browser.test.ts` places a real table heading beside the grip, checks the pointer target across its width and drags from the table side. The table now keeps its sticky layers in its own stacking context.
