### A dialog saved another date than its field showed

- **What happened:** Someone typed `31.11.2026` as the last day of an API key and pressed the button. The page created the key. It got the date that had stood in the field before, or no expiry at all.
- **Root cause:** A date field keeps its last value while it refuses its text. A native form is not sent then, but these dialogs save with a button outside a form and read only the value. A key listener that saved on Enter had the same fault inside a form: it ran before the field had read its text. A day without its time had it too: `DateTimeInput` passes an empty value for it, and Grids deleted the stored date.
- **Error class:** A control shows one thing and hands over another, and the caller has to know that it must ask.
- **Guard:** `createTypedFields` asks all typed fields of a save at once, moves the focus and shows the reason. A day without its time, or a time without its day, counts as refused. `bun scripts/check.ts refused-dates` reports a page whose own button saves such fields without asking.
