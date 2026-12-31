---
"@k2b/ui": patch
---

`DateInput`, `TimeInput` and `DateTimeInput` stand in a file of their own inside the package, and so does the behavior of `Popover`. A page can now load the date fields when it needs them, instead of with every other control. Nothing changes for code that imports them.
