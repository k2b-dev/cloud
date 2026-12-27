---
"@k2b/cloud-product": patch
---

Spaces: deleting an event that was changed on its own no longer brings it back at its old time. You can delete only one event of a series, or one and all following ones, with the Assistant, `cld spaces rm --occurrence` and the API. Before a whole series is deleted, the question says so. A `PATCH` of an item that sends `recurrence` without `exdate` now keeps the removed events; send an empty list to bring them back.
