### keep record names, links and zero amounts consistent

- **What happened:** Use the saved title and ordered facts for records and confirmation, keeping automatic facts when the display has no selected fields. Keep the record link available without short fields, choose one amount column for the whole page and show zero totals. Remove repeated open actions, counts and vertical rules from the reading table.
- **Root cause:** The record read dropped fact settings, and the renderer chose a link from short fields and an amount from truthy row values.
- **Error class:** Inconsistent projections and missing-value handling
- **Guard:** The record read test checks an alternate title and ordered facts as well as a title-only configuration. Browser tests open a long-text-only table on a phone and check a configured name and zero beside a different nonzero value and in the group total.
