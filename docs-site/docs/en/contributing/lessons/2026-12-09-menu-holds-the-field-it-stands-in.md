### A filter at a head's search could not open on the phone

- **What happened:** On the phone, in Mail's head, a tap on the filter at the end of the search folded the field, and the field took the filter's sheet with it. The sheet was 0 px high, and the focus fell to the page (#6134). Mail had to offer the filter in the head's "…" instead (#6122).
- **Root cause:** On the phone the stylesheet folds every search in a head (`.k2-input[data-search]`) unless it has the focus, words, or `data-held`. Only `HeadSearch` set `data-held`, when a menu at its end opened. Mail's head search is a plain `Input type="search"` with a `Menu` in its `end`. When that menu opened as a sheet, it took the focus out of the field, and nothing held the field open.
- **Error class:** A style rule applies to every element of a kind. The state that suspends the rule comes from only one wrapper of that kind.
- **Guard:**
  - The `Menu` marks the field it stands in (`data-held`) while it is open, so every field with a menu at its end is held, whichever part drew it. The observer in `HeadSearch` is gone.
  - `phone-head-actions.browser.test.ts` opens the filter at a hosted head search at 390 px in Chromium and WebKit, both as a plain `Input` and as a `HeadSearch`. It checks the held field, the sheet's height, and the choice.
