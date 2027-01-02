---
"@k2b/ui": minor
"@k2b/cloud": patch
"@k2b/cloud-product": minor
---

In a dialog that collects changes, such as the one for access, the line with **Discard** and **Save** is low: 44 px instead of 76 px, and 52 px on phones and touch screens. Its buttons still react on 44 px there. The access dialog shows **Close** in the same line while nothing is open, so its foot keeps its height at the first change. After a failed save, the line grows over the end of the content. The buttons and what you read stay where they are, and the field you are writing in is never covered.

In `@k2b/ui/v2`, every `UnsavedBar` in the `foot` of a `Dialog` gets this line without a change. Two options are new. `idle` says what stands in the line while nothing is open, such as a **Close** button, so the first change moves nothing. For that, the words of `saveLabel` have to fit beside the number, for example "Save", "Preview" or "Review changes": longer words take a second row. `onShow` turns the number and its words into one button that shows what changes. A bar on a page and dialogs with ordinary buttons look and work as before.
