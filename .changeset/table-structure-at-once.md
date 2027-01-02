---
"@k2b/cloud-product": minor
"@k2b/ui": minor
"@k2b/cloud": minor
"@k2b/editor": patch
---

In the tables of Notebooks and Mail, a new, moved or deleted row or column stands there at once, also on a slow connection. A person can go on in the new cells and make the next change straight away, and undo takes back one change at a time. If the server refuses a change, the table goes back to how it was, and a message says why and offers to try again. Hosts of `TextEditor` can pass `structure.ready`, `structure.answering` and `onWaiting`. The provider of a shared text has `isLive()` and `isAnswering()`.
