### Undo Covered an Open Menu on Phones

- **What happened:** After removing a row, a toast covered the next menu action on a phone.
- **Root cause:** The toast cleared the bottom toolbar but ignored the height of the open menu. The separate action row made the overlap large enough to block a tap.
- **Error class:** Independent overlays block each other's controls.
- **Guard:** The menu browser test opens a phone menu while Undo is visible, checks the gap above the menu and uses Undo after closing it. The touch target test checks that the action stays below its message.
