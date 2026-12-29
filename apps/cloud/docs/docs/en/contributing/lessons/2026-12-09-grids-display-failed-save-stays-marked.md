### A failed save of the Grids display tab stays marked until a save succeeds

- **What happened:** The display tab of a Grids table saves each change a moment after it is made. When a save failed,
  only a toast said so. The tab went on showing the unsaved settings as if they were stored, and a reload brought back
  the old ones. The same fault was reported for the column changes of the old Grids (#4763), whose code is gone (#6015).
- **Root cause:** `DisplayEditor` caught the error to show the toast and kept no record of what was stored, so nothing
  could tell the shown settings from the stored ones.
- **Error class:** A screen that saves on its own shows a change as done before the server confirms it. A failure that
  only says so once leaves the screen and the stored state apart, with no way back.
- **Guard:** `DisplayEditor` keeps what is stored and, after a failed save, marks the difference with Cloud's
  `UnsavedBar`, which shows the reason (`changes.failure`); no toast repeats it. The typed words stay, "Erneut versuchen" sends the newest settings, "Verwerfen"
  goes back to what is stored, and the next save that succeeds takes the mark away. `config/settings-b.browser.test.ts`
  covers the failed save without a toast, the retry, a later save and Verwerfen. `views/views.browser.test.ts` now also covers a refused move in the
  calendar, which puts the entry back where it was.
