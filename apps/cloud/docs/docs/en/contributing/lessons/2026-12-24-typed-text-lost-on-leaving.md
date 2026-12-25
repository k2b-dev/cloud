### A page let go of a typed date without a word

- **What happened:** Someone typed the day of an appointment on a Grids record and left the time open. No bar for unsaved changes appeared. A link, Back, a reload, and a change that someone else saved each removed the day without a question.
- **Root cause:** The bar counted the values that differ from the stored ones. A date field hands over only what is complete and right, so a day without its time never became such a value. Saving already asked the fields. The question on leaving did not.
- **Error class:** A page decides what is unsaved from its own state, while a control holds more than it has handed over.
- **Guard:** `pending` of `createTypedFields` answers for all typed fields of a page, also while someone types. Convention UI-35 and the pages of `DateInput` and `UnsavedBar` name it. Browser tests type a day alone, a time alone, and text that is no date, and leave by link, Back, and reload.
