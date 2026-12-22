### Give a narrow picture choice room for its name

- **What happened:** Two short names broke across lines in the profile picture dialog on a phone. The footer covered part of the last row of colours on a desktop.
- **Root cause:** A tile put the icon, name and radio on one line regardless of the available width. The colour grid reserved space for an optional row even when the row was absent.
- **Error class:** A layout assumes that every choice has the same amount of space and content.
- **Guard:** The profile picture browser test checks the names, their alignment and the last colour row against the footer at 390 and 1440 pixels in English and German.
