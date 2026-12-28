---
"@k2b/editor": minor
"@k2b/ui": minor
"@k2b/cloud": patch
"@k2b/cloud-product": minor
---

A note in Notebooks opens with its whole first screen. Lists, tasks, tables with their results, callouts, links, tags,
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
