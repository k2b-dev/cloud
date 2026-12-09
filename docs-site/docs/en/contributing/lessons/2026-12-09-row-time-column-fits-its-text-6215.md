### A row's time in the wide list form cut a long date

- **What happened:** Mail's conversation list showed "28. Sept. 202" at its right edge. Where no conversation was open
  and the list stood on one line per row (1440, 1000 and 834 px), every date of another year lost its last digit.
- **Root cause:** The one-line form of a three-line `Row` in `v2.css` gave the time a fixed column of 64 px. That
  fits "09:42", "gestern" or "Mi.", but not a German date with its year, and the time does not wrap, so its text ran
  past the row's end.
- **Error class:** A fixed column width that fits only the short values a mockup shows, for text whose length depends
  on the data and the language.
- **Guard:** The time column is `minmax(64px, max-content)`: it keeps its 64 px for short times and grows to its whole
  text. `packages/ui/src/v2/detail-widen.browser.test.ts` checks that a long time stands inside its row in the wide
  form, and `packages/mail/src/frontend/mail-v2.browser.test.ts` checks every row's date with `?aged=1` at 1440, 1000,
  834 and 390 px, measured on the text itself.
