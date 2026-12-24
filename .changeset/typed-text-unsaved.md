---
"@k2b/ui": minor
"@k2b/cloud-product": patch
---

Grids: a date on a record that has only its day or only its time, or text that is no date, now counts as an unsaved change. The bar for unsaved changes shows it, and leaving the page asks first. "Discard" empties the field, and a change that someone else saves no longer removes the text.

`createTypedFields` has `pending`, which says whether a typed date or time field shows text that the page does not hold yet. `Fields` takes a `name`, so that `pending` can speak of one field.
