---
"@k2b/ui": minor
---

`DateInput`, `TimeInput`, `DateTimeInput`, `DatePicker` and `DateRangePicker` tell the page through `onValidityChange` when they refuse typed text, such as `31.11.2026`, before the press on a button acts. A `prompts.form` dialog with a `dateOnly` field stays open until the date is right, and no longer closes with the one from before.
