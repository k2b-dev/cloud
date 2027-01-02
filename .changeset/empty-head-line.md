---
"@k2b/ui": patch
---

A page opens again when the line under a record's name (`RecordHead meta`) or the name of a group of rows holds nothing at
first, such as an empty `Inline` or a closed `Show`. Before, the browser expected an element there that the server had not
sent, and nothing on the page reacted.
