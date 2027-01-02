---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

A link that stands alone, such as a person in a fact, a name under a title or a value in a table, no longer has a line
under it at rest. The line comes under the pointer and with keyboard focus. The titles of rows that open work the same way,
as the names in tables already did. A link in a sentence keeps its line. On touch screens a link that stands alone keeps
its line, and with forced colours every link does. `Text href`, `Row` and the parts around them decide this by the place
of the link. Any other element beside the link counts as words, even an empty one. In an element of the application the
link keeps its line. If it is the whole value there, set `data-link-alone` on the element.
