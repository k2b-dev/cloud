---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

Escape closes only what is on top. In a floating window, such as a mail you are writing, the first Escape closes the open menu, picker, or popover, also after a click on its edge or on a disabled entry. The window and its text stay. In a dialog, Escape puts back a row that you move with the keyboard, empties a search, or ends a rename, and the dialog stays open with your input. The focus returns to where it was. Escape that ends the composition of an input method no longer closes a floating window.
