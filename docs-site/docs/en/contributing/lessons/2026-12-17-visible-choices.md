### A Selection Could Lose Its Last Word

- **What happened:** A menu lost eight pixels of text inside a narrow wrapper. A phone filter sheet cut off the last selected value.
- **Root cause:** The wrapper had already subtracted the negative margin of the menu. The button then used the narrower width as its limit. The sheet forced selected values onto one line.
- **Error class:** A width limit or a single line hides a choice that fits with the intended layout.
- **Guard:** Browser tests measure two menu labels in a 280-pixel row and check that a long filter wraps without horizontal overflow on a phone.
