### A form put back what someone else had changed

- **What happened:** The form that edits a task or an event in Spaces sent every field with each save. When someone else changed the description or the priority while it was open, saving another due date put the old values back, and nobody was told. It also cleared fields that it does not show, such as the due date of a planned event.
- **Root cause:** `saveItemFormData` sent the state of the form, and the server cannot tell a value that a person chose from one that the form only loaded.
- **Error class:** A save sends loaded values as if the person had chosen them.
- **Guard:** `saveItemFormData` takes only the changes, and `changes` in `item-form/draft.ts` compares every field with the value the form opened with. `openEditItemDialog` gives the form a copy of the item, because the page may show it from a store that a live change writes into. `item-form-changes.browser.test.ts` changes every field of a task, an event, and a series as a second person, on the server and in the page behind the form, saves one field in the form, and compares the whole item. A field that the form gets later needs its line in both.
