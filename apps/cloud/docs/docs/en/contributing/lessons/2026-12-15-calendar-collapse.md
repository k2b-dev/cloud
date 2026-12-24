### Empty calendar rows opened only once

- **What happened:** An expanded week could occupy seven screens until the view was reopened. Clicking a date only tinted the day.
- **Root cause:** The day view kept a set of open dates without recording which dates had opened together. Each date heading already selected a day for creation.
- **Error class:** A disclosure loses its inverse action when the collapsed control leaves the page.
- **Guard:** `calendar-days.browser.test.ts` opens and folds days and weeks by keyboard and touch, checks the padded hit area, and folds a sticky header after a host date update. A new event stays visible and a hidden selection clears.
