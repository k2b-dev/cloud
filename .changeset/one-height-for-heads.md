---
"@k2b/ui": minor
"@k2b/cloud": patch
"@k2b/cloud-product": minor
---

Every head of a list and of an opened entry has one height: 56 px, or 96 px when its tabs have a row of their own. A list and the entry beside it share one line below their heads, and opening an entry moves neither the name nor the tabs of the list.

- The head of an entry stays while its content scrolls. On the phone its tabs and the way back stay.
- The facts of a `RecordHead` all stand beside the name. Where they do not all fit, they all stand in a white row below the head, together with `deeds`, `steps`, `problem` and `note`. This row scrolls away with the content.
- Nothing below the head moves while a person edits a value that the head shows. A value that needs more room than there is ends in "…" and stands whole in its tooltip. `reserve` of a fact names all words it can show and keeps room for the longest one.
- A record whose content is only a `Pane.Split` scrolls in one piece when the white row stands above it. Without this row each pane scrolls on its own, as before.
- A name that is cut is complete in its tooltip and, on the phone, at the start of the white row.
- On the phone the actions of a `RecordHead` stand in its own head, no longer beside the way back.
- A large table below a `RecordHead` scrolls with its pane, and its headings stay below the head.
- Tabs move closer together before the last one goes into "More".

An application changes nothing. `Pane headScrolls` and `condense`, `brief` and `compact` of `RecordHead` stay allowed, are deprecated and have no effect. Remove them when you next change the page. A value that stood only in `brief` needs a fact with `lead`.
