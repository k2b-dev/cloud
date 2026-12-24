/** Keep the editor out of the first render. The workspace owns the inline error and retry. */
export const loadNoteEditor = async () => (await import("./NoteEditor")).default;
