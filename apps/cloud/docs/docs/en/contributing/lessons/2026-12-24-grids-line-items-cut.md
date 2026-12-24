### Line items of a Grids record cut their amounts

- **What happened:** A record cut amounts with five digits in its line items, such as `12.345,6789 €`, at 1440, 1280 and 1024 px. Nothing showed that digits were missing.
- **Root cause:** The list stood beside its label and lost its room to it. Its number columns had a fixed width, and an input gives its cell no width of its own, so the column could not follow its content.
- **Error class:** A table sizes its columns by content, but the content is a field without a width.
- **Guard:** `record.browser.test.ts` opens a record with four line items at 1440, 1280, 1024 and 390 px and compares `scrollWidth` with `clientWidth` of every number field.
