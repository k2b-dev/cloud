import { renderNotebookBook } from "../../../../lib/book-renderer";
import { extractHeadingLines } from "../../../../lib/note-insights";
import type { NoteHeadData } from "../../../../service/note-head";
import { noteHeadOf } from "../head/note-head.fixture";

/** A page of Book with what stands under its title, whose headings lead to their places in the page. */
export const bookNote = (markdown: string, data: Partial<NoteHeadData> = {}) => {
  const { html, headings } = renderNotebookBook({ markdown, notebookId: "book01", noteId: "note01", locale: "de" });
  const anchors = new Map(headings.map(({ id, line }) => [line, id]));
  const lines = extractHeadingLines(markdown);
  const head = noteHeadOf(markdown, data);
  return { html, head: { ...head, tocItems: head.tocItems.map((item, index) => ({ ...item, anchor: anchors.get(lines[index]!.line) })) } };
};
