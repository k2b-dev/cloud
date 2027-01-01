---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

A table column can now be shown only below a width of its pane, with `below`, the counterpart of `from`. So a table shows one column "Amount" where it has little room, and "We receive" and "We pay" in its place where it has more. The browser switches between them with CSS alone, already in the first picture from the server.

With the same number in `below` and `from`, exactly one of the two forms shows at every width. In the column menu, a column that gives way to others at this width says "When space is tight".
