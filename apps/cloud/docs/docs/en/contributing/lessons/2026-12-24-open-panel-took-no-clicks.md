### A click on an open panel went to the row underneath

- **What happened:** In a Spaces list, a mouse click on "Save" in the due date panel saved nothing and opened the task underneath. The keyboard worked.
- **Root cause:** The panel lies in the top layer but stays a child of the row's actions. These take no clicks until the row is hovered or focused, and `pointer-events` is inherited. When the pointer moved onto the panel, the row lost its hover, and the open panel took no clicks either.
- **Error class:** A surface in the top layer inherits a state of what opened it.
- **Guard:** The stylesheets of `@k2b/ui` give every surface in the top layer its own `pointer-events: auto`. Tests: the two `surfaces-take-clicks.browser.test.ts` files open each surface on a page that takes no clicks and press inside it with the mouse. A new surface goes into their lists. Spaces `space-screen-due.browser.test.ts` presses "Save" in the real list.
