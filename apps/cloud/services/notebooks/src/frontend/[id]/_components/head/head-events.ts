import type { PropertyValue } from "@k2b/editor/markdown/lib/property-block";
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
  /** The values of the note's properties as the text holds them. */
  properties: PropertyValue[];
  words: number;
  /** The size of the text in bytes. */
  textBytes: number;
  /** The files of the text, by their short ids, in its order. */
  files: string[];
  /** The notes the text names, by their short ids, in its order; without those in its properties. */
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

/**
 * Properties → editor: writes a value (`writtenInput`) into the text, or takes it out with "". The editor takes it with
 * `preventDefault` as soon as it can write; until then the page keeps the value and shows it.
 */
export const PROPERTY_WRITE_EVENT = "notebooks.head.writeProperty";
export type PropertyWriteEventDetail =
  | { key: string; written: string }
  /** People, tags or links that go into a property and out of it; the others in it stay. */
  | { key: string; add: readonly string[]; remove: readonly string[] };

/** Properties → editor: the focus goes on from the rows into the title above them or the text below. */
export const PROPERTIES_LEFT_EVENT = "notebooks.head.propertiesLeft";
export type PropertiesLeftEventDetail = { to: "title" | "text" };

/** Properties → editor: undo or redo from a row, as the same keys do in the text. */
export const HEAD_HISTORY_EVENT = "notebooks.head.history";
export type HeadHistoryEventDetail = { direction: "undo" | "redo" };

/** The note's page → properties: offer a property, beside the element that was pressed. */
export const PROPERTY_ADD_EVENT = "notebooks.head.addProperty";
export type PropertyAddEventDetail = { from?: HTMLElement };
