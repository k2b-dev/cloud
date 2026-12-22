### A long description pushed the next address book off the phone screen

- **What happened:** An address book could occupy more than a full screen in the administration list.
- **Root cause:** The phone row wrapped the whole description in the narrow space beside both counts.
- **Error class:** A compact list uses a long free text field as a row summary.
- **Guard:** `ContactsList.browser.test.ts` renders a 2,000-character description at 320 pixels. It checks that the next book, both counts, and the access button stay visible. Only a book with a description offers details.
