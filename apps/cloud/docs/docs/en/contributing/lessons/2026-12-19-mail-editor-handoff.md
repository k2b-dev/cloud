### Saving a Shared Draft Moved the Cursor

- **What happened:** The first save moved the cursor to the start of the reply or took focus from the subject field.
- **Root cause:** Mail disabled the fields while opening the shared document. Binding `Yjs` then replaced the local editor without transferring its selection.
- **Error class:** A background transition discards interaction state or takes focus from a different field.
- **Guard:** Mail browser tests bind a local draft to a `Yjs` snapshot with the cursor in the reply and with focus in the subject. They check the selection and the focused field after binding.
