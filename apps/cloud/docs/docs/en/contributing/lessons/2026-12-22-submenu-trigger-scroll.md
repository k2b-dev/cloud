### Reveal the parent row before positioning a submenu

- **What happened:** A submenu in Mail could open below a short window. Pressing the left arrow returned focus to a row outside the visible part of the menu.
- **Root cause:** A keyboard can focus an entry before the browser scrolls the parent. The submenu then took its position from a hidden row.
- **Error class:** A popup measures an anchor before its scroll container reveals it.
- **Guard:** The menu and Mail browser tests focus a clipped trigger with automatic scrolling disabled. They check the trigger, the submenu, and the return of keyboard focus.
