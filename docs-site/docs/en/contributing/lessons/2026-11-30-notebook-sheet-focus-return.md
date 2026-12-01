### Wait for focus after a sheet closes

- **What happened:** The Notebook phone table-menu browser test sometimes read no active cell after Done removed the sheet, although it expected cell `1,0` (#2775).
- **Root cause:** The test treated sheet detachment as proof of focus restoration. The shared dialog schedules its return to the opener in an animation frame; removing its closing content can finish first.
- **Error class:** A visual dismissal signal is mistaken for completion of asynchronous focus restoration.
- **Guard:** The shared `waitForCellFocus` browser-test helper waits for the expected cell to match `:focus`. Both Notebook phone-sheet cases use it after Done, then retain their active-cell and unchanged-document assertions. A missing or incorrect focus return still fails within the existing test deadline; no sleeps, retries, or larger budgets are used.
