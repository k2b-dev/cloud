# Changelog

## 0.25.1

### Patch Changes

- Updated dependencies [47791c0]
- Updated dependencies [da328c6]
- Updated dependencies [7839beb]
- Updated dependencies [d4380fa]
- Updated dependencies [435209a]
- Updated dependencies [435209a]
- Updated dependencies [d838be1]
  - @k2b/ui@0.86.0

## 0.25.0

### Minor Changes

- 06147c2: The table host of the text editor accepts `withoutUndo`, and `@k2b/editor/collab` exports `withoutUndoStep` for it. With
  it, a word whose cell somebody else moved while you typed stays in one piece when you undo the next word.

### Patch Changes

- 06147c2: Tables in the text editor work like a spreadsheet: one click selects a cell and typing replaces its content, and a
  second click, Enter or F2 opens it. Several cells can be selected, copied, pasted and emptied together. Text that you
  type next to a table stays text. When text cannot go into its cell, it comes back to copy, and you can go on writing
  meanwhile.
- 6a444fb: Scripts with these libraries start in Safari 15.4 and later. Before, one expression that Safari before 16.4 cannot read stopped the whole script, so buttons, menus and dialogs did nothing. Menus, dialogs, calendars and charts also no longer call what these versions lack. In `@k2b/ui`, three parts still need Safari 16.4 until the next change: the text editor, views that render Markdown, and the custom elements of `dist/elements.js`.
- e248c7a: A note shows its diagrams, pictures and colored code again by itself after the computer stood still while the editor read the text. Before, a block could keep showing its source until you typed the next letter. After a short stall the drawings no longer flash, and the text below them stays in place.
- Updated dependencies [e9ed094]
- Updated dependencies [06147c2]
- Updated dependencies [d6e8c5b]
- Updated dependencies [251d9a4]
- Updated dependencies [d38697a]
- Updated dependencies [f640eac]
- Updated dependencies [476f13f]
- Updated dependencies [a1601fa]
- Updated dependencies [529f0c9]
- Updated dependencies [20c54e7]
- Updated dependencies [c555ac1]
- Updated dependencies [3175a0a]
- Updated dependencies [18fb791]
- Updated dependencies [476f13f]
- Updated dependencies [a847e10]
- Updated dependencies [efa672b]
- Updated dependencies [a1601fa]
- Updated dependencies [06147c2]
- Updated dependencies [7cf2ce0]
- Updated dependencies [83bd4ad]
- Updated dependencies [6250e75]
- Updated dependencies [29d515b]
- Updated dependencies [fc2a1ec]
- Updated dependencies [45f2703]
- Updated dependencies [aa45680]
- Updated dependencies [896a498]
- Updated dependencies [b4cc9fd]
- Updated dependencies [06147c2]
- Updated dependencies [aaa11b2]
- Updated dependencies [f52bcc7]
- Updated dependencies [f35f043]
- Updated dependencies [d25606d]
- Updated dependencies [38e6697]
- Updated dependencies [f6faeab]
- Updated dependencies [f4e4fc5]
- Updated dependencies [43d2b45]
- Updated dependencies [6a444fb]
- Updated dependencies [3ded604]
- Updated dependencies [c2a87bd]
- Updated dependencies [21b26c6]
  - @k2b/ui@0.85.0
  - @k2b/stdlib@0.45.1

## 0.24.0

### Minor Changes

- 2f3f65a: A note in Notebooks opens with its whole first screen. Lists, tasks, tables with their results, callouts, links, tags,
  images, formulas, queries, charts and the table of contents stand in the first response, in the same places as in the
  editor. Links work before the editor has loaded, and a task pressed early is done once the person can write. A press on a
  comment opens it. If someone else has changed the pressed place in the meantime, a message asks to press again.
  
  After an edit, the contents and the results of queries stay as they are until the server has drawn them again, so the text
  below them no longer jumps.
  
  Text that someone else writes above a map, a query, a chart, the contents or a diagram no longer closes a menu that is
  open there, and a button that is held down there still works.
  
  A note stored with Windows line ends reads as in Book: each line end is one line break, its tables stay whole, and it no longer
  says that the saved note changed.
  
  `renderStaticRows()` from `@k2b/editor/markdown` draws an editor state as HTML without a browser, and widgets that extend
  `HtmlWidget` draw the same markup in both places. `tableGridHtml()` from `@k2b/ui/text-editor` does this for the shared
  table grid, `tableCheck()` says what the editor's bar shows about a note's tables, and a `TableHost` accepts `settling` for a document that is still opening.
  
  A Cloud page whose first HTML holds code (`code` or `pre`) also preloads Geist Mono, so the code does not change its
  width after the page has opened.
- 7cb728b: Nothing moves any more when you click on or beside a table of contents, a list of notes, a chart, a map, a data block, a diagram, or a formula on lines of its own in a note. The caret stays where it is, and the arrow keys go past the block. Each of these blocks has the button **Show source** (`</>`), which opens its source and closes it again.
- 6414be8: The line under the title of a note in Notebooks also shows how many links and files the note has and how many of its tasks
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
- a6a4be6: Notebooks: formulas in tables have the functions SUMIFS, COUNTIFS, LOOKUP, JOIN and RANK, and `&` joins text. `&` and JOIN write a value as its cell shows it, such as "98,34 EUR" for `=C2 & " EUR"` or the words of a link. A condition such as `">" & C2` compares with the value of the cell, as `=B2 > C2` does. Existing formulas calculate as before.
- b72efbc: `> [!recipe] Pancakes` is a box now, whatever the word is, as on GitHub and in Obsidian. This also means that a quote that starts with `> [!NOTE]` shows as a box in every application that shows Markdown: Notebooks, Spaces, Chat, Mail, the Assistant, announcements, and your own applications. `note`, `info`, `success`, `warning`, and `danger` look as they do today, `tip`, `important`, and `caution` have an icon and a color of their own, and every other word is gray with a bookmark and shows its name. The older form `:::note` stays readable and looks the same, and no stored text changes. Words that you quote or forward in Mail stay a quotation, also when they start with `[!word]`. For applications, `scanMarkdownInfoBlock()` returns the `word` of such a quote, `renderMarkdownInfoBlock()` takes it, and `findMarkdownInfoBlocks()` finds every box of a document.
- 6595be3: In Notebooks one note replaces the other in a single step: the open note stays readable until the next one is complete with its last change, contents, blocks, pictures, diagrams and comments. When that takes longer than a second, the pressed link shows it. Back, Forward and a reload return to where you were reading, also when the address names a heading; a new link to a heading opens there at once, and the focus and the spoken title follow the note. Words that you write in a comment, a reply or another field while another note loads keep the note open, and leaving it with such words asks first. A diagram that cannot be drawn says so at once. The Markdown extensions of `@k2b/editor` can draw the diagrams of a text before an editor shows it with `drawDiagramsAhead`.

### Patch Changes

- cadaa36: A note in Notebooks shows under its title who changed it last and when. The line opens a panel with the newest versions,
  the activity, the number of words and the reading time. From three headings on, the contents stand below that line. When
  you scroll past them, short lines at the right edge take their place. Book and notes you can only read show the same.
  
  Text is at most 820 pixels wide, and covers, tables and charts use the whole width of the note. The setting **Full width**
  is gone, because no one has to choose a width any more. The side panel no longer repeats the last change, the activity and
  the contents.
  
  The space bar checks a task in the text when the task has the focus. A task that was checked while the note was still
  opening no longer closes a panel, a menu or a comment that was opened since.
  
  The route state of a note has the new field `detail.head` in place of `noteAuthors`, `initialActivity` and `tocItems`.
  
  `Popover` from `@k2b/ui/v2` accepts `trigger`, a button the page drew itself, and `width`.
- e25b178: A click into a text stays a click when somebody else changes the text at that moment. Before, a mouse that moved by one or two pixels with the button down could select everything between the pressed letter and the pointer, and the next letter replaced it. This applies to Notebooks, shared drafts in Mail and every other text editor. A host that mounts the `TextEditor` of `@k2b/ui` without `createEditor()` or `collab()` adds `steadyPress` from `@k2b/editor/collab`.
- 87b0e40: Typing in a long note is quicker. A key in the text or in a table cell no longer draws the tables again, and the page is laid out less often. In Chrome and Edge, a click into a cell shows its caret sooner, because the page no longer styles the whole note again or waits for the toolbar. The menu after `/` opens a little sooner. In Safari, a table no longer keeps a scrollbar that it does not need. Text pasted into code far down in a long note stays as it is, also on a slow computer. When a key ends the row below a table, such as `~~~` or erasing its only letter, the caret stays in the note.
- 6efb636: An edit of a named block in Notebooks with a block hash is now refused when somebody changed any line of the block,
  also the first or last one, and `cld notebooks cat --block` prints the whole block. A hash of a table, list or
  section that was read before the update is refused once; read the block again.
- 8cef303: A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and the phone shell (`MobileShell`) made every element that came or went do that, and the typography classes did it for every class that changed, in every application. These rules now look only at their own place. One limit is left: in a list whose rows have a `+` rule of their own, such as `.row + .row`, a row that comes or goes still styles that list again, because the typography rules for what follows a heading or an `<hr>` count there. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look. One case looks different: inside `.prose`, a custom element of your own that comes directly after a heading or an `<hr>` and has a top margin now keeps that margin, because the rule names only the standard tags, `solid-island` and `solid-client`. If you want no gap there, set `margin-top: 0` on that element.
- Updated dependencies [2f3f65a]
- Updated dependencies [57cdeed]
- Updated dependencies [d838fcb]
- Updated dependencies [8e33e09]
- Updated dependencies [5108618]
- Updated dependencies [c89b3a3]
- Updated dependencies [e153c58]
- Updated dependencies [abf645b]
- Updated dependencies [91c0596]
- Updated dependencies [2d22d0e]
- Updated dependencies [e153c58]
- Updated dependencies [cadaa36]
- Updated dependencies [ba1d42c]
- Updated dependencies [06a58e4]
- Updated dependencies [a96db0e]
- Updated dependencies [58bd4a4]
- Updated dependencies [1196de9]
- Updated dependencies [91c0596]
- Updated dependencies [ca26c2b]
- Updated dependencies [2d22d0e]
- Updated dependencies [2b95837]
- Updated dependencies [b70d23e]
- Updated dependencies [87b0e40]
- Updated dependencies [6bfb981]
- Updated dependencies [3852624]
- Updated dependencies [e24b526]
- Updated dependencies [eb38b2f]
- Updated dependencies [de902f4]
- Updated dependencies [2779264]
- Updated dependencies [6414be8]
- Updated dependencies [9086a47]
- Updated dependencies [aba1de6]
- Updated dependencies [a3647c2]
- Updated dependencies [a6fdf75]
- Updated dependencies [1839ef5]
- Updated dependencies [e4a38d9]
- Updated dependencies [241677b]
- Updated dependencies [627bc11]
- Updated dependencies [2cc8020]
- Updated dependencies [447a4de]
- Updated dependencies [1583b75]
- Updated dependencies [7d43b33]
- Updated dependencies [43bcdbb]
- Updated dependencies [7b24989]
- Updated dependencies [104673b]
- Updated dependencies [f3aa920]
- Updated dependencies [e5d4031]
- Updated dependencies [bf4cfde]
- Updated dependencies [acf3f93]
- Updated dependencies [c87060b]
- Updated dependencies [9113a8e]
- Updated dependencies [3acef13]
- Updated dependencies [350a7c9]
- Updated dependencies [8df6be8]
- Updated dependencies [682dbfc]
- Updated dependencies [3c0be2c]
- Updated dependencies [bd53784]
- Updated dependencies [b72efbc]
- Updated dependencies [9a9cca3]
- Updated dependencies [fa2a269]
- Updated dependencies [8ce9bca]
- Updated dependencies [a43fe5f]
- Updated dependencies [1f01fe1]
- Updated dependencies [8cef303]
- Updated dependencies [c1fe3d3]
- Updated dependencies [937b2d7]
- Updated dependencies [907c782]
- Updated dependencies [1cdedc4]
- Updated dependencies [5dda8f8]
- Updated dependencies [167a033]
  - @k2b/ui@0.84.0
  - @k2b/stdlib@0.45.0

## 0.23.0

### Minor Changes

- 8cfac9f: Notebooks: formulas in tables can name cells as in a spreadsheet, for example `B4`, `D2:D5`, `E` or `E:E`, beside the titles of columns. The addresses follow their cells when you insert, delete or move rows and columns, and a renamed column keeps its formulas. `=` and `<>` compare, `^` is a power, and a decimal comma works outside the parentheses of a function. New functions: PRODUCT, IFS, ROUNDUP, ROUNDDOWN, DATEADD, YEAR, MONTH, DAY, WEEKDAY and WEEK. Existing formulas calculate as before. Undo and redo of table changes lead back to exactly the text from before, in notes and in mail drafts.

### Patch Changes

- Updated dependencies [5f6076d]
- Updated dependencies [28844dd]
- Updated dependencies [8cfac9f]
- Updated dependencies [2bee526]
- Updated dependencies [bbfa32a]
- Updated dependencies [9a83476]
- Updated dependencies [3826391]
- Updated dependencies [b790e64]
- Updated dependencies [b790e64]
- Updated dependencies [e0d5e5a]
- Updated dependencies [63599a4]
- Updated dependencies [01fdb45]
- Updated dependencies [2c7ea47]
- Updated dependencies [ed82091]
- Updated dependencies [52e274c]
- Updated dependencies [041b3f8]
- Updated dependencies [5b2e77c]
  - @k2b/ui@0.83.0
  - @k2b/stdlib@0.44.0

## 0.22.8

### Patch Changes

- Updated dependencies [e17ff7e]
- Updated dependencies [36d0fb8]
- Updated dependencies [636641e]
- Updated dependencies [73055e1]
- Updated dependencies [169bf1e]
- Updated dependencies [0dd9f6c]
- Updated dependencies [dceb3fc]
- Updated dependencies [1b7841f]
- Updated dependencies [87c666f]
- Updated dependencies [36d0fb8]
- Updated dependencies [987da27]
- Updated dependencies [6c6d4fe]
- Updated dependencies [3c31973]
  - @k2b/ui@0.82.0
  - @k2b/stdlib@0.43.0

## 0.22.7

### Patch Changes

- Updated dependencies [c121692]
- Updated dependencies [8a985de]
  - @k2b/ui@0.81.1

## 0.22.6

### Patch Changes

- Updated dependencies [9904d3f]
- Updated dependencies [7baa48d]
- Updated dependencies [641b12f]
- Updated dependencies [f542799]
- Updated dependencies [39262bc]
- Updated dependencies [d0a55b7]
- Updated dependencies [25337f7]
  - @k2b/ui@0.81.0

## 0.22.5

### Patch Changes

- c023f1d: In a new message, To, Cc and Bcc grow with their recipients and move the subject down. Before, the second line of recipients lay over the subject, and a tap on the subject could remove a recipient. After four lines the field scrolls, so there is always room to write. A tap on the subject now also counts right after you empty a recipient you were changing. In `@k2b/editor`, the label and the end of a `Composer` field stay beside the first line when its value needs several.
- Updated dependencies [788f86c]
- Updated dependencies [b90ddb1]
- Updated dependencies [0643347]
- Updated dependencies [c023f1d]
- Updated dependencies [3930ec7]
- Updated dependencies [0db463e]
- Updated dependencies [3cb5adc]
- Updated dependencies [0643347]
- Updated dependencies [8b64855]
- Updated dependencies [9017041]
- Updated dependencies [0643347]
- Updated dependencies [7d1a39b]
  - @k2b/ui@0.80.0

## 0.22.4

### Patch Changes

- 9402ad3: The README leads to the k2b monorepo, and its links also work on npm.
- 6aa2723: Formulas in Markdown tables read numbers with a decimal comma, thousands separators, a currency before the number and a typographic minus. `89,40` counts as 89.4, no longer as 89. Where a cell cannot be read as one certain number, such as `10-20`, the formula shows an error that names the cell instead of a wrong result.
- 571f727: Links and source comments point to the new folders of the Cloud repository. The components do not change.
- Updated dependencies [86a17b5]
- Updated dependencies [1c5ea41]
- Updated dependencies [2e0bf9e]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [19aed53]
- Updated dependencies [cb9d1f5]
- Updated dependencies [9402ad3]
- Updated dependencies [19aed53]
- Updated dependencies [86a17b5]
- Updated dependencies [8edd745]
- Updated dependencies [cb9d1f5]
- Updated dependencies [571f727]
- Updated dependencies [571f727]
  - @k2b/ui@0.79.0
  - @k2b/stdlib@0.42.1

## 0.22.3

### Patch Changes

- Updated dependencies [d7eb3b7]
- Updated dependencies [6aa9649]
  - @k2b/ui@0.78.0

## [0.22.2](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.22.1...npm-editor-v0.22.2) (2026-12-24)


### Bug Fixes

* **spaces:** keep event and task details compact and editable in place ([#6589](https://github.com/k2b-dev/cloud/issues/6589)) ([e5cc438](https://github.com/k2b-dev/cloud/commit/e5cc43896d3b68f3ff3d1570bc3f788444b51983))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.76.0 to 0.77.0

## [0.22.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.22.0...npm-editor-v0.22.1) (2026-12-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.75.0 to 0.76.0

## [0.22.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.21.0...npm-editor-v0.22.0) (2026-12-22)


### Features

* **cloud:** keep work in context across apps and preserve Mail and Grids data ([#6500](https://github.com/k2b-dev/cloud/issues/6500)) ([2454358](https://github.com/k2b-dev/cloud/commit/245435829a3e1b2087ce0eee3f2ec10fba763a02))
* **notebooks:** write in sections and preview linked notes in Edit and Book ([#6493](https://github.com/k2b-dev/cloud/issues/6493)) ([5b088e2](https://github.com/k2b-dev/cloud/commit/5b088e240ba1f8a414b750573ec5450ba8fbdebc))


### Bug Fixes

* **notebooks:** keep note details in place and recover editor suggestions ([#6490](https://github.com/k2b-dev/cloud/issues/6490)) ([ae0f797](https://github.com/k2b-dev/cloud/commit/ae0f79715330658f5e3827ecf5ce3a224c1d90d8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.2 to 0.42.0
    * @k2b/ui bumped from 0.74.0 to 0.75.0

## [0.21.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.20.1...npm-editor-v0.21.0) (2026-12-16)


### Features

* **mail:** keep replies, shared drafts and summary history in the mailbox workspace ([#6470](https://github.com/k2b-dev/cloud/issues/6470)) ([94ad980](https://github.com/k2b-dev/cloud/commit/94ad980a1365b5b51929f3436ee85f79b71aff9a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.73.1 to 0.74.0

## [0.20.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.20.0...npm-editor-v0.20.1) (2026-12-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.1 to 0.41.2
    * @k2b/ui bumped from 0.73.0 to 0.73.1

## [0.20.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.19.2...npm-editor-v0.20.0) (2026-12-12)


### Features

* **ui:** lighter lines, a muted neutral and calm surfaces in v2 ([#6434](https://github.com/k2b-dev/cloud/issues/6434)) ([e16097b](https://github.com/k2b-dev/cloud/commit/e16097b98a46929df422eecd36b31ef5367005ca))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.41.0 to 0.41.1
    * @k2b/ui bumped from 0.72.0 to 0.73.0

## [0.19.2](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.19.1...npm-editor-v0.19.2) (2026-12-12)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.40.0 to 0.41.0
    * @k2b/ui bumped from 0.71.0 to 0.72.0

## [0.19.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.19.0...npm-editor-v0.19.1) (2026-12-11)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.70.0 to 0.71.0

## [0.19.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.18.0...npm-editor-v0.19.0) (2026-12-09)


### Features

* **editor:** a composer can rest as one line ([#6079](https://github.com/k2b-dev/cloud/issues/6079)) ([3ebe564](https://github.com/k2b-dev/cloud/commit/3ebe56446bd70236c398e77e4a5acb0d4dd10f03))
* **mail:** new messages in the v2 mailbox open in the mockup's composer frame ([#5901](https://github.com/k2b-dev/cloud/issues/5901)) ([04121d3](https://github.com/k2b-dev/cloud/commit/04121d39d4d9c0a45f730a54db60518776898a25))
* **mail:** the phone sheet's Send and the Assistant's draft panel follow the compose mockup's v2 frame ([#5908](https://github.com/k2b-dev/cloud/issues/5908)) ([86ec03c](https://github.com/k2b-dev/cloud/commit/86ec03c318ab163d5c40b85215ffd2c6e3a0e547))
* **spaces:** comments and items are written in the v2 editor ([#6004](https://github.com/k2b-dev/cloud/issues/6004)) ([cd5fe60](https://github.com/k2b-dev/cloud/commit/cd5fe60b60bec1a7230f83f43b41b815b83232e0))
* **ui:** the phone layout reaches up to 1024 px and the tablet shell goes ([#6216](https://github.com/k2b-dev/cloud/issues/6216)) ([f455ad2](https://github.com/k2b-dev/cloud/commit/f455ad289c2ee7c6cfa34a4c5548ac0ad03ccdaf))


### Bug Fixes

* **editor:** a split Send in the composer's foot keeps Send's height and ink on its chevron ([#6087](https://github.com/k2b-dev/cloud/issues/6087)) ([e312f8e](https://github.com/k2b-dev/cloud/commit/e312f8e5c89e27d539b111cd08592854932bc4b1))
* **editor:** inline code in a Markdown field writes as wide as it reads ([#5982](https://github.com/k2b-dev/cloud/issues/5982)) ([7c84590](https://github.com/k2b-dev/cloud/commit/7c845905e351eed174558053f0b6d92f8b930ec9))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.39.0 to 0.40.0
    * @k2b/ui bumped from 0.69.0 to 0.70.0

## [0.18.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.17.0...npm-editor-v0.18.0) (2026-12-05)


### Features

* **stdlib:** isComposingKey keeps Enter from submitting during an input method's composition ([#5536](https://github.com/k2b-dev/cloud/issues/5536)) ([f5a9981](https://github.com/k2b-dev/cloud/commit/f5a99812bd6339b90f76f127bd76741bfcf30f40))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.38.0 to 0.39.0
    * @k2b/ui bumped from 0.68.0 to 0.69.0

## [0.17.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.16.0...npm-editor-v0.17.0) (2026-12-04)


### Features

* **editor:** a Markdown field reads formatted and loads its editor only to edit ([#5392](https://github.com/k2b-dev/cloud/issues/5392)) ([3a194bc](https://github.com/k2b-dev/cloud/commit/3a194bcb2a52f7fac19ae6249d0dd74cecededf2))
* **mail:** the reply is a band across the reader that grows with its text ([#5395](https://github.com/k2b-dev/cloud/issues/5395)) ([5f5b41a](https://github.com/k2b-dev/cloud/commit/5f5b41ab7b6c338725d2adb4c10e651db040d235))
* **ui:** Onest and Geist Mono are the fonts of @k2b/ui and Cloud ([#5225](https://github.com/k2b-dev/cloud/issues/5225)) ([1aff6a5](https://github.com/k2b-dev/cloud/commit/1aff6a53561fcb34286d2573a47a29312453990d))


### Bug Fixes

* **ui:** an editor without the focus runs no blink of its hidden caret ([#5507](https://github.com/k2b-dev/cloud/issues/5507)) ([b412dd7](https://github.com/k2b-dev/cloud/commit/b412dd7b73ccd2836bd062c35682cf9c9075f6ff))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.37.0 to 0.38.0
    * @k2b/ui bumped from 0.67.0 to 0.68.0

## [0.16.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.15.1...npm-editor-v0.16.0) (2026-12-02)


### Features

* **ui:** a Markdown web link shows the host it leads to ([#4792](https://github.com/k2b-dev/cloud/issues/4792)) ([76176f2](https://github.com/k2b-dev/cloud/commit/76176f2f2d384b0e7d293fe8db262ac6d0917849))
* **ui:** the Markdown editors' toolbars follow v2 inside a v2 screen ([#4243](https://github.com/k2b-dev/cloud/issues/4243)) ([1c7cdec](https://github.com/k2b-dev/cloud/commit/1c7cdec5fe997738fabc8a30c7abd32a5c96f187))


### Bug Fixes

* **editor:** the composer's head keeps the word before the recipient whole on a phone ([#4616](https://github.com/k2b-dev/cloud/issues/4616)) ([bf77f74](https://github.com/k2b-dev/cloud/commit/bf77f746b3fed6d3506d27ce49d7b1e4a49b4d00))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.36.1 to 0.37.0
    * @k2b/ui bumped from 0.66.0 to 0.67.0

## [0.15.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.15.0...npm-editor-v0.15.1) (2026-11-24)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.65.0 to 0.66.0

## [0.15.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.14.0...npm-editor-v0.15.0) (2026-11-23)


### ⚠ BREAKING CHANGES

* **ui:** @k2b/ui removes the flat build's Area, FactGroup, FieldGrid, FileName, FloatingPill, RowGroup and StatusRow components, the PlaceholderTone type and the flat options of DataTable, Placeholder, Section, AppWorkspace, Breadcrumbs, NoticeCard and StatusBadge; applications use the 0.63 building blocks again.

### Bug Fixes

* **apps:** Files, Grids, Weather, Contacts, Notebooks, FAQ and Gustav return to their look from before the flat build ([#4013](https://github.com/k2b-dev/cloud/issues/4013)) ([a51c840](https://github.com/k2b-dev/cloud/commit/a51c840ff17b05f27777ef3f374077523e292291))
* **ui:** the app shell, tables and fields return to their look from before the flat build ([#4026](https://github.com/k2b-dev/cloud/issues/4026)) ([64d11cb](https://github.com/k2b-dev/cloud/commit/64d11cbd672de0713c4a03df4d60e86ac8942a93))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/stdlib bumped from 0.36.0 to 0.36.1
    * @k2b/ui bumped from 0.64.0 to 0.65.0

## [0.14.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.13.0...npm-editor-v0.14.0) (2026-11-22)


### Features

* **notebooks:** notebooks is flat – a note is a reading column with pills, the overview a flat list ([#3947](https://github.com/k2b-dev/cloud/issues/3947)) ([9db30ba](https://github.com/k2b-dev/cloud/commit/9db30baade6f52b2d64c51edeed1efd37a058af3))
* **ui:** flat tables, fields, sections, areas and alert cells ([#3902](https://github.com/k2b-dev/cloud/issues/3902)) ([7dcd200](https://github.com/k2b-dev/cloud/commit/7dcd200ec7f9bca06024daa01a45eb2ba3f3cca9))


### Bug Fixes

* **cloud:** a Cloud variant keeps its value when an app's own utility comes later ([#3970](https://github.com/k2b-dev/cloud/issues/3970)) ([8025e1e](https://github.com/k2b-dev/cloud/commit/8025e1ecea6e4001aad559294d294f598cabb513))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.63.0 to 0.64.0

## [0.13.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.12.2...npm-editor-v0.13.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* **code:** Studio apps, Mail rules and automatic replies, and routines in their old form are removed. Export Mail rules and routines before the upgrade; Gustav rebuilds them as Code. See "Upgrade to Code": https://github.com/k2b-dev/cloud/blob/main/docs-site/docs/en/operations/upgrade-to-code.md

### Features

* **cloud:** accept stdlib service error statuses ([#3806](https://github.com/k2b-dev/cloud/issues/3806)) ([09a9c2f](https://github.com/k2b-dev/cloud/commit/09a9c2f9a234516a353dea616d36c1613e04f98a))
* **code:** Gustav writes and runs Code for people, mailboxes and other apps ([#3010](https://github.com/k2b-dev/cloud/issues/3010)) ([d3ec882](https://github.com/k2b-dev/cloud/commit/d3ec88209d488af76a4db6e19db21be7cf2c5b5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.62.0 to 0.63.0

## [0.12.2](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.12.1...npm-editor-v0.12.2) (2026-11-19)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.61.0 to 0.62.0

## [0.12.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.12.0...npm-editor-v0.12.1) (2026-11-19)


### Bug Fixes

* **mail:** reduce date formatting work when changing folders ([#3672](https://github.com/k2b-dev/cloud/issues/3672)) ([c1a9b3e](https://github.com/k2b-dev/cloud/commit/c1a9b3e62d276c9aa2eeaa029627f2fb017fef87))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.60.0 to 0.61.0

## [0.12.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.6...npm-editor-v0.12.0) (2026-11-17)


### Features

* **cloud:** conflicts read the sentence they were given, on @k2b/stdlib 0.33.0 ([#3576](https://github.com/k2b-dev/cloud/issues/3576)) ([84b3ed1](https://github.com/k2b-dev/cloud/commit/84b3ed115927be23e0bc703ec9d8d384ea48db20))


### Bug Fixes

* **deps:** mutations ignore a second call while one runs ([#3602](https://github.com/k2b-dev/cloud/issues/3602)) ([3745df6](https://github.com/k2b-dev/cloud/commit/3745df635929ba3d0a4a42cf80404b9032ac61b5))
* **editor:** a line over dates starts its axis at its first value ([#3454](https://github.com/k2b-dev/cloud/issues/3454)) ([d3742d2](https://github.com/k2b-dev/cloud/commit/d3742d233b86504b5eb86cc1cf158959dc86c81b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.59.0 to 0.60.0

## [0.11.6](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.5...npm-editor-v0.11.6) (2026-11-15)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.58.0 to 0.59.0

## [0.11.5](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.4...npm-editor-v0.11.5) (2026-11-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.57.1 to 0.58.0

## [0.11.4](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.3...npm-editor-v0.11.4) (2026-11-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.57.0 to 0.57.1

## [0.11.3](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.2...npm-editor-v0.11.3) (2026-11-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.56.0 to 0.57.0

## [0.11.2](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.1...npm-editor-v0.11.2) (2026-11-12)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.55.0 to 0.56.0

## [0.11.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.11.0...npm-editor-v0.11.1) (2026-11-11)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.54.0 to 0.55.0

## [0.11.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.10.0...npm-editor-v0.11.0) (2026-11-10)


### Features

* **ui:** balance flows carry each month's closing into the next ([#2824](https://github.com/k2b-dev/cloud/issues/2824)) ([3b4452e](https://github.com/k2b-dev/cloud/commit/3b4452e2551f40a8ea1705e76838cbde446c5b14))


### Bug Fixes

* **editor:** Markdown source, the bubble menu and the shared caret follow focus ([#3086](https://github.com/k2b-dev/cloud/issues/3086)) ([a9b3b65](https://github.com/k2b-dev/cloud/commit/a9b3b656c5754b19da2828de33b1b0fac592414d))
* **editor:** preserve pasted content and speed up long notes ([#3088](https://github.com/k2b-dev/cloud/issues/3088)) ([4a5b296](https://github.com/k2b-dev/cloud/commit/4a5b2968808ae8aaf94aa6d3b2602b840616e418)), closes [#3077](https://github.com/k2b-dev/cloud/issues/3077) [#3078](https://github.com/k2b-dev/cloud/issues/3078) [#3079](https://github.com/k2b-dev/cloud/issues/3079)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.53.0 to 0.54.0

## [0.10.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.9.0...npm-editor-v0.10.0) (2026-11-09)


### Features

* **notebooks:** formatting and page actions float as two pills over the note ([#2975](https://github.com/k2b-dev/cloud/issues/2975)) ([17a7897](https://github.com/k2b-dev/cloud/commit/17a7897e07f5c304936447ce3a5e3df105458b80))
* **ui:** Cloud exports standalone and PDF charts with the UI palette ([#3018](https://github.com/k2b-dev/cloud/issues/3018)) ([95ad9d1](https://github.com/k2b-dev/cloud/commit/95ad9d1ac43b2dce1b2bfbc9997a32f66a052894))
* **ui:** dot matrix bars for nested counts ([#2743](https://github.com/k2b-dev/cloud/issues/2743)) ([4afc36a](https://github.com/k2b-dev/cloud/commit/4afc36aed51747b16f6f472057dd83282255bd70))
* **ui:** lines show forecasts, thresholds and today ([#2776](https://github.com/k2b-dev/cloud/issues/2776)) ([0a1b8c1](https://github.com/k2b-dev/cloud/commit/0a1b8c16df200c220abc88f6dda35a65b3b7e3b3))
* **ui:** sankey charts ([#2772](https://github.com/k2b-dev/cloud/issues/2772)) ([088d8d7](https://github.com/k2b-dev/cloud/commit/088d8d72bfb61c0fe8c29142055964d51c1820fe))


### Bug Fixes

* **ui:** bar rows draw negative values again ([#2964](https://github.com/k2b-dev/cloud/issues/2964)) ([db822b5](https://github.com/k2b-dev/cloud/commit/db822b54bcc7ed94a5cbad4e859ebdbdf5c694c3))
* **ui:** browser tests that measure around a hover use hoverInPlace ([#3020](https://github.com/k2b-dev/cloud/issues/3020)) ([7b5cf3c](https://github.com/k2b-dev/cloud/commit/7b5cf3ce897e2ffbedbfc5320475bb7fb2af2308))
* **ui:** calendar heatmaps fill their panel ([#2794](https://github.com/k2b-dev/cloud/issues/2794)) ([757cf86](https://github.com/k2b-dev/cloud/commit/757cf86ea07a1cd4022f5a9b7be32ee4cfbab3ae))
* **ui:** fit distribution labels and make remainders explicit ([#2784](https://github.com/k2b-dev/cloud/issues/2784)) ([7f2b4b2](https://github.com/k2b-dev/cloud/commit/7f2b4b2f033533df57d871c53d36ff1200ee04ee))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.52.0 to 0.53.0

## [0.9.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.8.0...npm-editor-v0.9.0) (2026-11-08)


### Features

* **ui:** funnels and ranked bar lists ([#2736](https://github.com/k2b-dev/cloud/issues/2736)) ([b2875ae](https://github.com/k2b-dev/cloud/commit/b2875ae2d34782a6bd013d598133570ef1457600))
* **ui:** named bubbles with averages and radar charts ([#2779](https://github.com/k2b-dev/cloud/issues/2779)) ([334f441](https://github.com/k2b-dev/cloud/commit/334f4417ca4be015c9650b26a723f2c43ce15e90))
* **ui:** treemaps and pareto charts ([#2777](https://github.com/k2b-dev/cloud/issues/2777)) ([6fefdbf](https://github.com/k2b-dev/cloud/commit/6fefdbf3f5f428d2f6aebc1464ff7190b127e1f4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.51.0 to 0.52.0

## [0.8.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.7.0...npm-editor-v0.8.0) (2026-11-08)


### Features

* **cloud:** Chat and Notebooks share one chart description owned by @k2b/ui ([#2778](https://github.com/k2b-dev/cloud/issues/2778)) ([05299cb](https://github.com/k2b-dev/cloud/commit/05299cb9d7451df2c91e712407614a267435b589))
* **ui:** stacked, grouped, compared and horizontal bars ([#2729](https://github.com/k2b-dev/cloud/issues/2729)) ([cbfea20](https://github.com/k2b-dev/cloud/commit/cbfea2061617aa5f24bef50aefd01f41d7d316e3))
* **ui:** waterfall charts ([#2758](https://github.com/k2b-dev/cloud/issues/2758)) ([3b05ef2](https://github.com/k2b-dev/cloud/commit/3b05ef22952c7cb3b883f1d688ada671344db2c2))


### Bug Fixes

* **cloud:** localize chart points and keep schema assertions internal ([#2783](https://github.com/k2b-dev/cloud/issues/2783)) ([b2e4a1a](https://github.com/k2b-dev/cloud/commit/b2e4a1a6a396b733dbb5778abecf210febf54228))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.50.0 to 0.51.0

## [0.7.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.5...npm-editor-v0.7.0) (2026-11-07)


### Features

* **ui:** calendar heatmaps ([#2774](https://github.com/k2b-dev/cloud/issues/2774)) ([1687e8e](https://github.com/k2b-dev/cloud/commit/1687e8e343693ae14fc4735f41f5b8b1a4ce2e05))
* **ui:** charts draw with the @k2b/ui core instead of stdlib ([#2734](https://github.com/k2b-dev/cloud/issues/2734)) ([f40d118](https://github.com/k2b-dev/cloud/commit/f40d1181d95b98e368c93b367f4d5d137c03242e))
* **ui:** stacked and 100 % area charts ([#2763](https://github.com/k2b-dev/cloud/issues/2763)) ([2a1cb51](https://github.com/k2b-dev/cloud/commit/2a1cb5152262132dcb542ad475cb5239144097f2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.49.0 to 0.50.0

## [0.6.5](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.4...npm-editor-v0.6.5) (2026-11-06)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.48.0 to 0.49.0

## [0.6.4](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.3...npm-editor-v0.6.4) (2026-11-05)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.47.0 to 0.48.0

## [0.6.3](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.2...npm-editor-v0.6.3) (2026-11-05)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.46.0 to 0.47.0

## [0.6.2](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.1...npm-editor-v0.6.2) (2026-11-03)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.45.0 to 0.46.0

## [0.6.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.6.0...npm-editor-v0.6.1) (2026-11-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.44.0 to 0.45.0

## [0.6.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.5.1...npm-editor-v0.6.0) (2026-11-02)


### Features

* **platform:** run on Bun 1.4.4 and Alpine 3.24 so isolated test runs stop segfaulting ([f551aa6](https://github.com/k2b-dev/cloud/commit/f551aa683f43dbf51c709973292649c18e729292))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.43.0 to 0.44.0

## [0.5.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.5.0...npm-editor-v0.5.1) (2026-11-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.42.0 to 0.43.0

## [0.5.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.4.0...npm-editor-v0.5.0) (2026-11-01)


### Features

* **notes:** the slash menu and table formulas work as in Notebooks ([#2363](https://github.com/k2b-dev/cloud/issues/2363)) ([a9a277f](https://github.com/k2b-dev/cloud/commit/a9a277ff1136d972d00ae95ec930d18f436a036f))


### Bug Fixes

* **editor:** a checked box shows its check under a strict content policy ([#2370](https://github.com/k2b-dev/cloud/issues/2370)) ([0c67781](https://github.com/k2b-dev/cloud/commit/0c67781d3268793a5d4f3027fa814d26acbf6dd9))
* **notes:** dialogs and block controls look finished ([#2362](https://github.com/k2b-dev/cloud/issues/2362)) ([10c328d](https://github.com/k2b-dev/cloud/commit/10c328daca5b801d75f0227b5441c1c7f3fe4673))
* **ui:** checked checkboxes keep their rounded corners ([#2360](https://github.com/k2b-dev/cloud/issues/2360)) ([781668c](https://github.com/k2b-dev/cloud/commit/781668c6622074a2b901ffcc42b6b62caa607070))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.41.0 to 0.42.0

## [0.4.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.3.1...npm-editor-v0.4.0) (2026-11-01)


### Features

* **ui:** live dictation building blocks for composers and editors ([#2296](https://github.com/k2b-dev/cloud/issues/2296)) ([a45cb4f](https://github.com/k2b-dev/cloud/commit/a45cb4f94bf86a533e08e4dbfe32bee626d19c6c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.40.0 to 0.41.0

## [0.3.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.3.0...npm-editor-v0.3.1) (2026-11-01)


### Bug Fixes

* **editor:** show other people's carets where they are ([#2234](https://github.com/k2b-dev/cloud/issues/2234)) ([06aeab4](https://github.com/k2b-dev/cloud/commit/06aeab4efe052f49d1d2a4437e297734413dcfc0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.39.0 to 0.40.0

## [0.3.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.2.0...npm-editor-v0.3.0) (2026-10-31)


### Features

* **editor:** polish table editing with outside grips, scoped menus and full-height cells ([#2226](https://github.com/k2b-dev/cloud/issues/2226)) ([10d326e](https://github.com/k2b-dev/cloud/commit/10d326e35fc4ca35b9c6909d79dc24ee09e1b3c3))


### Bug Fixes

* **editor:** give every toolbar icon the same size ([#2235](https://github.com/k2b-dev/cloud/issues/2235)) ([6f992b4](https://github.com/k2b-dev/cloud/commit/6f992b414ce01117b937aeb18c3e82eacb9829b4))
* **editor:** keep the note still while its column is resized ([#2232](https://github.com/k2b-dev/cloud/issues/2232)) ([579a17b](https://github.com/k2b-dev/cloud/commit/579a17bfe0263e99166048cb8bff20e4003b0361))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.38.1 to 0.39.0

## [0.2.0](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.1.1...npm-editor-v0.2.0) (2026-10-31)


### Features

* **editor:** show block anchors as quiet labels in Notebooks and the notes site ([#2186](https://github.com/k2b-dev/cloud/issues/2186)) ([a81989c](https://github.com/k2b-dev/cloud/commit/a81989c55bd7c4f78646ffa11e6347136053a9cc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.38.0 to 0.38.1

## [0.1.1](https://github.com/k2b-dev/cloud/compare/npm-editor-v0.1.0...npm-editor-v0.1.1) (2026-10-31)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.37.0 to 0.38.0

## [0.1.0] (2026-10-30)


### Features

* **editor:** add @k2b/editor with editor, toolbar, bubble and slash menu on one shared state ([#2123](https://github.com/k2b-dev/cloud/issues/2123)) ([3a70b08](https://github.com/k2b-dev/cloud/commit/3a70b08a86b0e3225f262818c216f53a6c48b976))
* **editor:** add the @k2b/editor/collab add-on and use it in Notebooks and Mail ([#2143](https://github.com/k2b-dev/cloud/issues/2143)) ([4421675](https://github.com/k2b-dev/cloud/commit/4421675758c698e76ce4448bfe730639f5eb5ce7))
* **editor:** move formulas, charts and tables into @k2b/editor; @k2b/cloud keeps its exports ([#2146](https://github.com/k2b-dev/cloud/issues/2146)) ([85d5b6c](https://github.com/k2b-dev/cloud/commit/85d5b6cf35ef05a5bd36b2d0bb2310f659fcd058))
* **editor:** move the Notebooks Markdown presentation into @k2b/editor/markdown ([#2142](https://github.com/k2b-dev/cloud/issues/2142)) ([24bf06c](https://github.com/k2b-dev/cloud/commit/24bf06c50b1425b641a5b0fd6aad64fc121a21cf))
* **editor:** show images a host resolves to blob: URLs ([#2165](https://github.com/k2b-dev/cloud/issues/2165)) ([4787ef9](https://github.com/k2b-dev/cloud/commit/4787ef99e75fb11c1c2ea24c02695ceb434e060d))
* **notebooks:** build the note toolbar and slash menu from @k2b/editor ([#2134](https://github.com/k2b-dev/cloud/issues/2134)) ([4b855eb](https://github.com/k2b-dev/cloud/commit/4b855ebbacb72351fcc07d555d8d1185c2ca75e7))


### Bug Fixes

* **editor:** reconfigure reactive extensions after the editor update, never during it ([#2182](https://github.com/k2b-dev/cloud/issues/2182)) ([884964f](https://github.com/k2b-dev/cloud/commit/884964f34776a49bad2e71901a5d8db42d7fb9bf))


### Performance Improvements

* **editor:** load Mermaid, KaTeX and code languages only when a host uses them ([#2166](https://github.com/k2b-dev/cloud/issues/2166)) ([d50a731](https://github.com/k2b-dev/cloud/commit/d50a731deb9b906e2b2ed012505f50a562827402))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @k2b/ui bumped from 0.36.0 to 0.37.0
