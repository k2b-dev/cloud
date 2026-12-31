---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The headings of a table now stay in view while its rows scroll, wherever the table stands on the page: in a section, below tiles and notices, in a column beside another one, or in elements of an application. Before, they scrolled away as soon as anything stood around the table. The heading of the current group stays directly below them. A table that is wider than its place scrolls sideways, and its headings stay too.

If you build an application, you need to change nothing. An element of yours with `overflow: hidden` around a table still takes the headings along. Use `overflow: clip` there.
