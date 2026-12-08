### A hidden week grid lost its navigation target and restored an unloaded day

- **What happened:** Today requested on a hidden week grid opened the first loaded day when shown immediately. Replacing the loaded range while hidden could also restore the strip to an edge instead of the unchanged date.
- **Root cause:** Navigation started a glide against zero-width geometry, which blocked placement on reveal until its timer expired. The restore also used a remembered day without checking whether the new range still contained it.
- **Error class:** Hidden layout starts an invalid transition; restored view state outlives the data it references.
- **Guard:** `packages/ui/src/content/calendar-days.browser.test.ts` exercises hidden Today followed by immediate reveal and a hidden range replacement that removes the remembered day, on desktop and phone. All four regressions failed before the fix in Chromium and WebKit.
