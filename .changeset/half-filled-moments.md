---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

Saving no longer drops a date with a time when only its day or only its time is filled in. In Grids, emptying the time and saving deleted the stored date, and a new record was created without it. Now the button saves nothing. The field asks for the missing part and puts the focus there. If both parts are empty, that still means no date. "Discard" in a Grids record also takes back a day without a time and text that is no date. The same rule applies to events in Spaces, free shifts in Venue and date fields on Code pages. Spaces shows a date or time that does not exist at its field. In `@k2b/ui`, `DateTimeInput` with only one part makes `createTypedFields().check()` return `false` and stops a native form.
