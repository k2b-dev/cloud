### Editing a table date hid its value from assistive technology

- **What happened:** A screen reader announced the action to edit a date but omitted the date itself. In the calendar, some selectable days were hard to read.
- **Root cause:** The button's accessible name replaced the visible value. The calendar used a faint text color for every day in an adjacent month, including selectable days.
- **Error class:** A control's visual and accessible states disagree about its value or availability.
- **Guard:** `editable-table.browser.test.ts` checks the button's name for a selected and a cleared date. It runs `axe-core` on the open editor and calendar to check the visible label and text contrast.
