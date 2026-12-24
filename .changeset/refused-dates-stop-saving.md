---
"@k2b/ui": minor
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

A dialog never saves another date than its field shows. When a typed date or time is none, such as 31.11.2026, the button saves nothing, the field says why and takes the focus. Before, the earlier date was stored, or none, so an API key could end up without an expiry. This affects API keys, account expiry, new and edited people, shifts and opening hours, due dates in Spaces, records in Grids, metrics tokens, alarms, the export of the file history and the choice of older mail for a Code. The example in the message is written as the field writes a date. An emptied field still means no date. In `@k2b/ui`, `createTypedFields` asks all date and time fields before a button outside a form saves, and a `DatePicker` or `DateRangePicker` with refused text now stops a native form.
