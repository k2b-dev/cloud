### The buttons of a dialog stood closer to its bottom than to its side

- **What happened:** The buttons of every dialog stood 20 px from its right edge and 10 px from its bottom. Four small panels ended in a line with their buttons under it. In a detail column the head of a section, its text and the icons of its history started at up to three different places.
- **Root cause:** The foot took the fixed height of a head, so the height decided the room under the buttons. A panel had no place for buttons, so screens used a `Bar`, which draws its line. The column had one rule that moved the content under the title's text and another that gave a history its own 12 px.
- **Error class:** A part sets its own inset where the surface around it owns the edge.
- **Guard:** `one-edge.browser.test.ts` measures the room at the left, at the right and below in every kind of dialog foot and in a panel with `foot`, and requires one left edge for the heads, words, facts and events of a detail column.
