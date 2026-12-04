### The Space menu showed Mac keys on every keyboard

- **What happened:** The Space menu's "Search in …" entry showed "⌘ ⇧ K" on Windows and Linux too, where the search opens with Ctrl, Shift and K.
- **Root cause:** The entry's `keys` was the string "⌘ ⇧ K". A string is a quiet hint that shows as written; only `menuKeys("mod+shift+k")` draws the keycaps of the keyboard in use.
- **Error class:** A shortcut spelled for one keyboard in a hint that every keyboard sees.
- **Guard:** `space-screen.browser.test.ts` opens the Space menu and checks the entry's keycaps: Ctrl and K without an Apple keyboard, ⇧ ⌘ K once `<html data-k2-keyboard="apple">` names one. No other menu entry spells modifier signs as a string, so no repository rule was added.
