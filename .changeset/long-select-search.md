---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

Long selection lists open with a search at the top: from 8 options on, in forms, dialogs and table cells. The closed field looks as before. In `@k2b/ui`, `search={false}` (v2 `Select`) or `searchable={false}` (`Select` and the select field of `prompts.form`) leaves it out, and `Combobox` says when more entries match than it shows. Its `load` is now asked for one entry more than `limit`. On a touch screen the keyboard comes up when someone taps the search, also in lists that already had one. Enter in the search of a list no longer sends the form around it when nothing matches, also in fields with several values.
