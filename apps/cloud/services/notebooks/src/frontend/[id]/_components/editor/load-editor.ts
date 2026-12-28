import { isServer } from "solid-js/web";
import { readDocumentAhead } from "../../../lib/yjs/document-read";

const editorCode = () => import("./NoteEditor");
// The code comes over the network while the page around the note is still being drawn.
if (!isServer) editorCode().catch(() => {});

/** The early view ends here at the latest (`early-view.ts`). */
const EARLY_CHARACTERS = 32 * 1024;

/**
 * Keeps the editor out of the first render. The workspace owns the inline error and retry. The early view shows the code
 * in `text` with its colours, so the editor brings the same languages and nothing loses its colours in between.
 */
export const loadNoteEditor = async (
  note: {
    notebookId: string;
    noteId: string;
    userId: string;
    canWrite: boolean;
    readOnly?: boolean;
  },
  text: string,
) => {
  if (note.canWrite && !note.readOnly) readDocumentAhead(note);
  const { default: NoteEditor, loadCodeLanguages } = await editorCode();
  await loadCodeLanguages(text.slice(0, EARLY_CHARACTERS));
  return NoteEditor;
};
