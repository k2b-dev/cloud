### A narrow window hid the entry that Enter takes

- **What happened:** In a window below 1024 px the list of a `Picker` marked no entry, neither for the mouse nor for the arrow keys. Enter took one that nobody could see.
- **Root cause:** The rule that leaves out the mark for a finger asked for the width. A second rule brought the mark back for the keyboard, but it needed an attribute that only `Select` sets.
- **Error class:** A rule for touch asks for the width of the window instead of the pointer.
- **Guard:** `select-search.browser.test.ts` opens a `Picker` at 800 px with a mouse, with the arrow keys and with touch, and reads the colour of the marked entry. One rule in `v2.css` now decides for `Select` and `Picker`.
