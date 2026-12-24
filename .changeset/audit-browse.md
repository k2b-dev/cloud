---
"@k2b/cloud": minor
---

`audit.browse` reads a page of the audit log from a cursor and stops its counts at 50,000 entries, so its cost does not grow with the log. `audit.list` keeps its numbered pages and exact total.
