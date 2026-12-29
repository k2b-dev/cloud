---
"@k2b/editor": patch
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

A note in Notebooks shows under its title who changed it last and when. The line opens a panel with the newest versions,
the activity, the number of words and the reading time. From three headings on, the contents stand below that line. When
you scroll past them, short lines at the right edge take their place. Book and notes you can only read show the same.

Text is at most 820 pixels wide, and covers, tables and charts use the whole width of the note. The setting **Full width**
is gone, because no one has to choose a width any more. The side panel no longer repeats the last change, the activity and
the contents.

The space bar checks a task in the text when the task has the focus. A task that was checked while the note was still
opening no longer closes a panel, a menu or a comment that was opened since.

The route state of a note has the new field `detail.head` in place of `noteAuthors`, `initialActivity` and `tocItems`.

`Popover` from `@k2b/ui/v2` accepts `trigger`, a button the page drew itself, and `width`.
