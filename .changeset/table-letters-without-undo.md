---
"@k2b/ui": minor
"@k2b/editor": minor
---

The table host of the text editor accepts `withoutUndo`, and `@k2b/editor/collab` exports `withoutUndoStep` for it. With
it, a word whose cell somebody else moved while you typed stays in one piece when you undo the next word.
