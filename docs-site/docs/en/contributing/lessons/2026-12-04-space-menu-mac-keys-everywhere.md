### The Space menu showed Mac keys on every keyboard

- **What happened:** The Space menu's "Search in …" entry showed "⌘ ⇧ K" on Windows and Linux too, where the search opens with Ctrl, Shift and K. The calendar's "Blank task with deadline" spelled its Shift as "⇧ N" the same way, and the blank entries' "N" was a quiet word beside the keycaps.
- **Root cause:** The entries' `keys` were strings. A string is a quiet hint that shows as written; only `menuKeys("mod+shift+k")` draws the keycaps of the keyboard in use.
- **Error class:** A shortcut spelled for one keyboard in a hint that every keyboard sees.
- **Guard:** `space-screen.browser.test.ts` opens the Space menu and checks the keycaps: Ctrl and K without an Apple keyboard, ⇧ ⌘ K once `<html data-k2-keyboard="apple">` names one, and N for the blank task. After this change no Spaces menu entry passes its keys as a string, so no repository rule was added.
