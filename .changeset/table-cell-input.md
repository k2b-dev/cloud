---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

`Table` and `DataTable` warn once for each column in development when a render replaces the input a person is typing in. The input loses the focus and the text, and Chrome can save a half-typed value. The documentation of both tables names the three causes and shows a cell that keeps its input. Production builds do not contain the check.
