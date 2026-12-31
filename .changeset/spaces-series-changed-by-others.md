---
"@k2b/cloud-product": patch
---

Moving or deleting an event of a series in Spaces no longer reaches another event when somebody else moved the series or changed how it repeats a moment before. Nothing is saved, the event goes back to its place, and the calendar says why. This holds for "This occurrence" and "This and future", in the calendar and in the details of an event. Deleting events of a series with `cld spaces rm --occurrence` or with the Assistant checks the same.
