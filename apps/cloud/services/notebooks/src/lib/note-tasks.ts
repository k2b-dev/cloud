import { readNoteText } from "./note-code";
import { extractHeadingLines, type NoteTask, type OutlineItem, outlineSections } from "./note-insights";
import { normalizeNoteTitle } from "./note-title";

/** A task that begins its line. In a quote the text draws no box. */
const TASK_REGEX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+(.*)$/;

/** Every task the text draws a box for, in its order. */
export const extractTasks = (md: string | null, { text, boxes } = readNoteText(md)): NoteTask[] => {
  let line = 1;
  let start = 0;
  return boxes.flatMap((box) => {
    for (let end = text.indexOf("\n", start); end >= 0 && end < box; end = text.indexOf("\n", start)) {
      line++;
      start = end + 1;
    }
    const end = text.indexOf("\n", box);
    const task = text.slice(start, end < 0 ? undefined : end).match(TASK_REGEX);
    return task ? { line, text: normalizeNoteTitle(task[2]!, ""), done: task[1] !== " " } : [];
  });
};

/** The outline of a note with each section's tasks and digest; the contents under the title show it. */
export const extractOutline = (md: string | null): OutlineItem[] => outlineSections(md, extractHeadingLines(md), extractTasks(md));
