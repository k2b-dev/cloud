---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

In every table, the column that opens the row now takes the free width, usually the name. Before, the last column took it, or all columns shared it. The other columns keep their widths. The last column is never narrower than 52 px, so its button can always be pressed.

The line between two headings now changes the width of the two columns beside it. The dotted handle is gone. Point at the line until it turns blue, then drag. One column gains what its neighbour gives, and no other column moves. Escape cancels a drag, and a double click or Enter puts both columns back. The arrow keys move the line too. On a touch screen a short line shows where to drag.

If you build an application, check your tables. The free width goes to the column with `rest: true`, else to the first one with `wrap`, else to the first one whose width is not `{ fixed }`. A column without a `width` is now 160 px wide, and narrower where the table has no room. Declare a `width` for a column that needs more. Set `rest: true` on a long text that does not open the row, such as a message after its time.
