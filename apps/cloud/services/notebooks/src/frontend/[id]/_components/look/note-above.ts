import type { NoteAbove } from "../../../../lib/note-appearance";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import { buildNoteUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { noteLookMessages } from "./messages";

/** The way to the note above, as the note's page (`NoteLookHead`), Book and a version show it. */
export const noteAboveLink = (above: NoteAbove, place: { notebookId: string; locale: string; presentationMode?: PresentationMode }) => {
  const title = above.title || notebookWorkspaceMessages.resolve([place.locale]).t.untitled;
  return {
    ...above,
    title,
    href: buildNoteUrl(place.notebookId, above.id, place.presentationMode),
    label: noteLookMessages.resolve([place.locale]).t.above({ name: title }),
  };
};
export type NoteAboveLink = ReturnType<typeof noteAboveLink>;
