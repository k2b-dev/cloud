### The button of a phone row covered the time above it

- **What happened:** On the phone, the "Restore" button in the trash of Files covered the time of deletion in every row. In the head, the end of a sentence stood cut off between the title and the storage menu.
- **Root cause:** The phone form of a table puts `time` at the end of the first line and `marks` at the end of the second. A button with words is taller than one line, so it reached into the line above. The browser test for this page checked that the words exist, and a covered or cut word exists too.
- **Error class:** A control taller than its line stands in a place made for text.
- **Guard:** The trash test in `FilesStart.browser.test.ts` measures every word of a row against its button at 390 px, and compares the visible words of the head. In `@k2b/ui`, a `Tools` among the marks of a phone row without a time stands beside both lines, and the `phone` option of `Table` says so.
