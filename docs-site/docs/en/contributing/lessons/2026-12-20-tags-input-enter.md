### Retyping a tag removed its chip

- **What happened:** With `Archiv` already in `TagsInput`, typing `Früh`, replacing it with `ARCHIV` and pressing Enter sent an empty list to `onChange`.
- **Root cause:** The field included existing chips in the suggestions. The multi-select combo box matched the typed text to a selected option and toggled it off.
- **Error class:** A control that adds values also exposes the underlying selection toggle.
- **Guard:** `form-controls.browser.test.ts` repeats the edit at 390 and 1440 pixels and checks both the chip and the callback. It also covers partial matches, explicit picks and Enter during input method composition.
