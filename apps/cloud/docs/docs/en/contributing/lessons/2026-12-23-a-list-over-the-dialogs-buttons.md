### A list below the last field covered the dialog's buttons

- **What happened:** On a phone, the search for people is the last field of the dialog that edits a task. Its list, or the line "Nobody found", lay half over "Cancel" and "Save". When two people were chosen, the new line of chips pushed the field half under the same buttons.
- **Root cause:** The placement of a popup knows only the window. There was room in the window, but that room belonged to the dialog's own bar. The field also grew after it had come into view, and nothing brought it back.
- **Error class:** A popup measures its room in the window, although its anchor scrolls in a smaller place.
- **Guard:** `select-foot.browser.test.ts` opens the list of the last field in a long dialog at 390 and 1440 px, with matches and without. It expects the list clear of the buttons and of its own field, and the field in view as a whole after three more choices.
