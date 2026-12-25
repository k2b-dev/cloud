### The emphasized amount of a record broke before its currency sign

- **What happened:** On a phone, a `RecordHead` fact with `lead` and a `hint` showed "142,00" on one line and "€" on the next. The hint was as large as the amount.
- **Root cause:** `.k2-ohead-hint` set only weight and color and inherited the lead size. On the phone the fact could shrink to `min-width: min-content`, and `overflow-wrap: anywhere` makes that one character wide, so the amount gave way.
- **Error class:** A part inside a larger type role sets no role of its own and inherits it, and a value that must stay whole gets its least width from `min-content` while it may break anywhere.
- **Guard:** `packages/ui/src/v2/record-head-lead.browser.test.ts` measures the type, the baseline and the line breaks of amount and hint at 320, 390 and 1440 px and at every width from 320 to 420 px.
