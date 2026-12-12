### A screen drifts from its mockup where a shared primitive lacks the mockup's form

- **What happened:** The v2 Grids screens differed from the approved mockup v3 in small ways. The base switcher ended in a chevron instead of ⇕. The finalising rules showed the required fields as chips in a field instead of one line of words. On the phone, the record had no foot with Speichern and Finalisieren, so Finalisieren could not be the primary action without a second primary button on the page.
- **Root cause:** `@k2b/ui` had no switcher form of `Menu` and no `Select` with several values. The app took the nearest control (`Menu`, `TagsInput`), and the phone foot was not built because `Pane foot` and `footPhoneOnly` were not used for a record.
- **Error class:** A mockup detail that no shared primitive can express gets the nearest control instead of a gap that someone reports.
- **Guard:** `Menu switches` and `Select multiple` are public `@k2b/ui` forms. `switcher-and-multiple.render.test.tsx` and `select-lazy.browser.test.ts` pin both. The Grids rules and record browser tests check the one-line words, the number format, and the record's foot with its single primary action at each width.
