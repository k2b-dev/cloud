### TagsInput values must leave room for their remove button

- **What happened:** Grids' display settings let long field names extend past their TagsInput chips at 390 px, pushing the remove buttons outside the field after phone text grew to 16 px. The same containment assertion failed in unit, WebKit and Grids certification tests.
- **Root cause:** A chip's maximum width constrained its box, but its plain text stayed on one line and its remove button could shrink. The Grids port used the shared control without a size override.
- **Error class:** A flex container's maximum width does not contain unbreakable text or reserve room for its action.
- **Guard:** `form-controls.browser.test.ts` checks long multilingual and unbroken TagsInput values at 390 and 1440 px, including every text rectangle, the field boundary, the remove button's full width and successful removal. Grids' existing worst-case display-settings containment assertions stay unchanged.
