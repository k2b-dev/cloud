import type { NoteTask, OutlineItem } from "../../../../lib/note-insights";

/** Editor → line and contents: what the note's text says now, after each pause and at once after a task was checked. */
export const NOTE_HEAD_EVENT = "notebooks.head.updated";
export type NoteHeadEventDetail = {
  noteId: string;
  outline: OutlineItem[];
  ownContents: boolean;
  tasks: NoteTask[];
  /** The tags of the text, lowercased, in its order. */
  tags: string[];
  words: number;
  /** The size of the text in bytes. */
  textBytes: number;
  /** The files of the text, by their short ids, in its order. */
  files: string[];
  /** The notes the text names, by their short ids, in its order. */
  links: string[];
  /** The text can be changed here; null while the editor still prepares to write. */
  writable: boolean | null;
};

/**
 * Task panel → editor: checks or unchecks a task as a press in the text does. `index` counts the tasks the editor sent
 * last; the editor knows where each stands now, also while someone types in its line. It takes the event with
 * `preventDefault`; before it can, the panel keeps the press.
 */
export const TASK_TOGGLE_EVENT = "notebooks.head.toggleTask";
export type TaskToggleEventDetail = { index: number };

/**
 * Files panel → editor or Book: bring this file's place in the text into view. The editor takes it with `preventDefault`,
 * as it takes a heading of the contents (`TOC_SCROLL_EVENT`); one pressed before the editor is there goes to it later.
 */
export const SHOW_FILE_EVENT = "notebooks.head.showFile";
export type ShowFileEventDetail = { id: string };
