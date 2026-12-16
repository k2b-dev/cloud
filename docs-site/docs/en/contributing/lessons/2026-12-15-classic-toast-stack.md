### Moving the toast close button inside can steal taps from Undo

- **What happened:** On a phone, part of a toast action reached the close button. Short labels such as “OK” also had a smaller tap target than expected.
- **Root cause:** The grid reserved space for the visible glyph and label. Both controls extended their hit areas beyond those boxes.
- **Error class:** A responsive layout measures visible controls without accounting for their touch targets.
- **Guard:** The touch target browser test checks the edges of each action and close button with `elementFromPoint` and compares the pixels claimed by adjacent controls. The toast browser tests also check compact confirmations, keyboard access and the stack position around a modal.
