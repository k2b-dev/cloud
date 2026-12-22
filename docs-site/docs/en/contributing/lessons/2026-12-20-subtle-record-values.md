### Keep record values editable when empty

- **What happened:** A long note with no text had no clear target for editing. Other record values used local styles that resembled the shared inline field.
- **Root cause:** The record drew its own fields and let the width of the value determine the hit area.
- **Error class:** Interaction and layout drift across similar controls.
- **Guard:** The Grids record browser test edits a blank note at both widths, saves two lines and checks the value. The UI test checks the underline before and after the choice opens.
