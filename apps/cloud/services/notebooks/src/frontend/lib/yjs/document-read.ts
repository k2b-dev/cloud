import { apiClient } from "../../../api/client";

type NoteDocument = { notebookId: string; noteId: string; userId: string };

const request = ({ notebookId, noteId, userId }: NoteDocument, generation: string | undefined, signal?: AbortSignal) =>
  apiClient[":id"].notes[":noteId"].document.$get(
    { param: { id: notebookId, noteId }, query: { expectedUserId: userId, generation } },
    { init: { cache: "no-store", signal } },
  );

let ahead: { note: NoteDocument; response: ReturnType<typeof request> } | null = null;

/** Asks for the note's document while the editor's code still loads. The editor's first read takes the answer. */
export const readDocumentAhead = (note: NoteDocument) => {
  const response = request(note, undefined);
  // The editor asks again when this one fails.
  response.catch(() => {});
  ahead = { note, response };
};

export const readDocument = async (note: NoteDocument, generation: string | undefined, signal: AbortSignal) => {
  const asked = ahead;
  ahead = null;
  if (generation === undefined && asked?.note.noteId === note.noteId && asked.note.userId === note.userId) {
    const response = await asked.response.catch(() => null);
    signal.throwIfAborted();
    if (response?.ok) return response;
  }
  return request(note, generation, signal);
};
