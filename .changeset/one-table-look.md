---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

Every table now looks the same, with groups, with a long list, with your own columns and on the phone. Lines between rows and columns are easy to see on every ground, also beside a chosen or an open row. The row under the pointer goes one step stronger as a whole and keeps its colour. The name of a row is underlined only where a click opens the row. In a narrow window a table with groups no longer leaves an empty column at its right edge. In a long table with groups, the Home key no longer leaves the first row hidden under the headings.

The table itself sets the first column, the name of a row, in medium weight (500), in every table and also where a click opens nothing. The first line of the `phone` rows has the same weight. If your application wraps the name in strong text, such as `<Text weight="strong">`, that name now stands out more than the names in other tables. Take the strong text out of the first column and out of the `phone` rows. Strong text in other columns stays as you chose it.

A table row may therefore have three text styles: its name, a quiet second line and the other cells. The `k2b-ui` skill says so now, and its mockup check no longer warns about such a row.
