### The people picker's "Hinzufügen" ran past a narrow field

- **What happened:** On a 320 px phone, a Grids record's person field ("Zuständig") showed its chip and then "Hinzufügen", whose right half ran past the screen's edge and was cut.
- **Root cause:** Cloud's people picker (`PrincipalPickerV2`) puts its chips and its add button in an `Inline`. An `Inline` wraps only where it stands directly in a v2 column (a pane, a section, a group). In a field's control or a ported value, such as Grids' `dd`, it stays one line and cuts what does not fit.
- **Error class:** A line of things whose count grows with data (picked chips and the button that adds one), set in a primitive that wraps only in some places.
- **Guard:** `Inline wrap` wraps wherever the line stands, and the picker uses it. `packages/ui/src/v2/inline-wrap.browser.test.ts` checks that an `Inline wrap` in a narrow box that is no column wraps with its 8 px gap and stays inside, and that one with room stays one line. `packages/grids/src/frontend/v2/record/record.browser.test.ts` ("a person field keeps its add button inside its column") checks the record's person field at 390 and 320 px in Chromium and WebKit.
