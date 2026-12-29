import type { OutlineItem } from "../../../../lib/note-insights";

/** Editor → line and contents: what the note's text says now, after each pause. */
export const NOTE_HEAD_EVENT = "notebooks.head.updated";
export type NoteHeadEventDetail = {
  noteId: string;
  outline: OutlineItem[];
  ownContents: boolean;
  words: number;
};
