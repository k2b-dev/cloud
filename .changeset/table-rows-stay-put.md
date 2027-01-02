---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

A long table does less work while it scrolls, most of all in Safari. At each step the browser styles only the rows that come into view, where it used to style every row in view again. A row with two actions, or with a "…" that is always in sight, puts less into the page than before, and opening the menu of one row no longer touches the other rows. Nothing looks different.
