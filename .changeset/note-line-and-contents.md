---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

A note in Notebooks shows what belongs to it under its title: who changed it last and when, its links, its files and its
tasks. Each part opens a panel. The panel of the links shows the words around a link, and a task checked in its panel is
checked in the text. From three headings on, the contents stand below that line. When you scroll past them, short lines at
the right edge take their place. Book and notes you can only read show the same.

Text is at most 820 pixels wide, and covers, tables and charts use the whole width of the note. The setting **Full width**
is gone, because no one has to choose a width any more. The side panel keeps the tags, the references, the size and the
actions of the note.

The API of Notebooks returns the words around a link as `sentence` and the symbol of the note as `icon` in a list of
backlinks. The route state of a note has the new field `detail.head` in place of `initialActivity`, `tocItems`,
`taskProgress`, `attachments`, `backlinks` and `backlinksTotal`.

`Popover` from `@k2b/ui/v2` accepts `trigger`, a button the page drew itself, and `width`.
