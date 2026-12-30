---
"@k2b/editor": minor
"@k2b/ui": patch
"@k2b/cloud-product": minor
---

The line under the title of a note in Notebooks also shows how many links and files the note has and how many of its tasks
are done. Each number opens a panel. **Links** lists the notes that link here, with the words around the link, and the notes
this one links to. **Files** shows a preview, the kind and the size, and leads to the file in the note. **Tasks** lists every
task, and a task you check there is checked in the text. The side panel no longer repeats the three.

The numbers count what the note shows. A link in code, in a comment or in a formula does not count, and "Linked by" of the
other note no longer lists it. The same holds for a bare `note://` address without a name, also in the graph. This applies to
a note from its next save, or from the regular reindex. A link in a table counts, whatever the cells beside it hold.

The text shows more links than before: links and files in notices and in the header of a table, files in the cells of a
table, links whose name has brackets, links in raised and lowered words, and addresses in angle brackets. A link that names
its address by a word, such as `[the plan][p]`, is a link in a table and in a notice too. A task with a tab behind its box
has its box. Book shows links with a backtick in their name. A link around a picture looks in the text as before, and the link
and its picture count.

The route state of a note has the new fields `tasks`, `fileIds`, `attachments`, `linkedIds`, `outgoing`, `backlinks` and
`backlinksTotal` in `detail.head`. They replace `taskProgress`, `attachments`, `backlinks`, `backlinksTotal` and `relations`
in `detail`. Each entry of `backlinks` has the new field `sentence`. `GET /:id/notes/:noteId/links?ids=` returns those of the
given notes that the person can open.

`@k2b/editor` exports `drawnParts`, which lists the links, files and tasks that the editor draws of a text, and
`linkedPicturesExtension`, which adds the links around a picture to that list. The new entry
`@k2b/editor/markdown/static` has it for a server, without the previews. It also has `textPieces`, which cuts out of a long
text the small piece around one place.

In `@k2b/ui/v2`, the panel of a `Popover` shows every row of a `VirtualList` or a virtual `Table` in it. On a phone it left out
the rows after the fifth where the whole list fits in the panel.
