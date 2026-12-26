import { isServer } from "solid-js/web";
import { readDocumentAhead } from "../../../lib/yjs/document-read";

const editorCode = () => import("./NoteEditor");
// The code comes over the network while the page around the note is still being drawn.
if (!isServer) editorCode().catch(() => {});

/** Keeps the editor out of the first render. The workspace owns the inline error and retry. */
export const loadNoteEditor = async (note: {
  notebookId: string;
  noteId: string;
  userId: string;
  canWrite: boolean;
  readOnly?: boolean;
}) => {
  if (note.canWrite && !note.readOnly) readDocumentAhead(note);
  return (await editorCode()).default;
};
