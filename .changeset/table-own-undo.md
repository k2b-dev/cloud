---
"@k2b/ui": minor
"@k2b/cloud": minor
---

The table host of the text editor accepts `isUndoing`, and the provider of a shared text has it. It is true only while an undo
or a redo of this person changes the text. With it, Tab, Enter and the arrow keys go on in the table after an undo that takes
the chosen cell away. Without it, the editor can choose no cell then: the next word comes back to copy, and no text is lost.
