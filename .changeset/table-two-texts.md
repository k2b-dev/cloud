---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

A table cell with two texts, such as a person and their team, now shows both in one line as soon as the table is 80 px wider than its columns. Its rows are then 40 px high instead of 52 px, or 44 px with a mark, so more rows fit on the screen. In a narrower table the second text stands under the first, as before. All rows change together. If a text is cut, point at it to read both in full. In a column of numbers the second text stands before the number.

In the list of workflows under Operations, the last run has a column of its own.

If you build an application, you change nothing. `{ lines: [first, second] }` stays as it is. Check cells that put more than two facts into it, and give the third fact a column of its own. Tables that wrap text, declare no width, show a tree or select whole rows keep their form.
