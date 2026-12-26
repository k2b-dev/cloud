---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

Escape closes only what is on top: what opened last closes first, with up to three things above each other. In a floating window, such as a mail you are writing, the first Escape closes the open menu, picker, or popover, also after a click on its edge or on a disabled entry. The window and its text stay. A window that you opened from a popover closes before that popover. In a dialog, Escape puts back a row that you move with the keyboard, empties a search, or ends a rename, and the dialog stays open with your input. In an unfolded table row or timeline entry, an open list or your own field takes the first Escape, the next one folds the row or the entry, and only then the dialog closes. The focus returns to where it was. Escape that ends the composition of an input method no longer closes a floating window.
