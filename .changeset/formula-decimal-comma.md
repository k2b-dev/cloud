---
"@k2b/editor": patch
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Formulas in Markdown tables read numbers with a decimal comma, thousands separators, a currency before the number and a typographic minus. `89,40` counts as 89.4, no longer as 89. Where a cell cannot be read as one certain number, such as `10-20`, the formula shows an error that names the cell instead of a wrong result.
