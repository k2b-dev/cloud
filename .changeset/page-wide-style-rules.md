---
"@k2b/ui": patch
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and texts with the typography classes made every element that came or went do that, in every application. They now look only at their own place. In Contacts, moving the keyboard focus through the list styles only the two rows it touches. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look.
