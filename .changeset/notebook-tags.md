---
"@k2b/editor": minor
"@k2b/cloud-product": minor
---

Tags look and work the same everywhere in a note: in the text, in a table, in Book, in the PDF and in the lists. The list of tags opens as soon as you type `#`. Backspace right behind a tag removes all of it. A click on a tag opens a menu with the notes that have it and "Remove tag", which replaces the ×. Letters such as ä, ß and é belong to a tag, and the notebook indexes existing notes again in the background, without changing them. `@k2b/editor/markdown` no longer exports `TAG_REGEX`, and its tables no longer draw tags. `@k2b/editor/markdown/lib/tags` says what a tag is, and `@k2b/editor/markdown/lib/note-tags` reads the tags of a note.
