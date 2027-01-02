import { type DecorateBody, escapeHtml, mapHtmlText } from "@k2b/editor/markdown";
import { shownHashWords, tagsIn } from "@k2b/editor/markdown/lib/note-tags";
import { hashWords, type Tag } from "@k2b/editor/markdown/lib/tags";
import type { TableHost } from "@k2b/ui/text-editor";
import type { Table } from "@k2b/ui/text-editor/model";
import type { Tree } from "@lezer/common";
import { tagLabelHtml } from "../../../lib/tag-label";
import { notebookWorkspaceMessages } from "../../[id]/messages";

export type TagOccurrence = Tag & { group?: string[] };

/** The last tag of a run on one line carries the names of the run. A word, a sign or the edge of a cell ends it. */
const withGroups = (text: string, tags: readonly Tag[]): TagOccurrence[] => {
  const found: TagOccurrence[] = [];
  let group: string[] = [];
  for (const tag of tags) {
    const last = found.at(-1);
    if (!last || !/^[ \t]+$/.test(text.slice(last.to, tag.from))) group = [];
    else last.group = undefined;
    group.push(tag.name);
    found.push({ ...tag, group: group.length > 1 ? group : undefined });
  }
  return found;
};

export const tagOccurrences = (text: string, tree?: Tree): TagOccurrence[] => withGroups(text, tagsIn(text, tree));

/**
 * Where a tag inside a rendered block stands: from the start of the block's text, and how long that text is. A notice is
 * drawn again when it moves, so it also says where it starts in the note. A table cell stays drawn and is looked up.
 */
type TagSource = { offset: number; length: number; start?: number };

const messages = (locale: string) => notebookWorkspaceMessages.resolve([locale]).t;
const placeOf = ({ offset, length, start }: TagSource) =>
  `${start === undefined ? "" : ` data-from="${start + offset}"`} data-offset="${offset}" data-length="${length}"`;

/** The button behind a run of tags for one more. It says what stands in the run. */
export const addTagHtml = (locale: string, group: readonly string[], source?: TagSource) => {
  const t = messages(locale);
  return `<button type="button" contenteditable="false" aria-label="${escapeHtml(t.addInlineTag)}" title="${escapeHtml(t.addInlineTag)}" class="k2-ui cm-tag-add" data-group="${escapeHtml(group.join(" "))}"${source ? placeOf(source) : ""}><i aria-hidden="true" class="ti ti-plus"></i>${escapeHtml(t.inlineTag)}</button>`;
};

/** What a press on the tag finds by: its name for assistive technology, in the editor and in the early view. */
export const tagButtonName = (tag: string, locale: string) => messages(locale).tagButton({ tag });

export const inlineTagHtml = (tag: string, locale: string, source?: TagSource) =>
  tagLabelHtml(
    tag,
    "button",
    ` type="button" contenteditable="false" aria-haspopup="menu" aria-label="${escapeHtml(tagButtonName(tag, locale))}" data-tag="${escapeHtml(tag)}"${source ? placeOf(source) : ""}`,
    "cm-tag",
  );

// A notice and an unfocused cell are block widgets. Work on the already rendered text, keeping formatting, links and code
// intact. The source, not the displayed width of an escaped pipe or a bold span, gives the offsets.
const drawTags = (locale: string, body: string, raw: string, start?: number): string => {
  if (!raw.includes("#")) return body;
  const words = shownHashWords(raw);
  const tags = withGroups(
    raw,
    words.filter(({ starts }) => starts),
  );
  if (!tags.length) return body;
  const byPlace = new Map(tags.map((tag) => [tag.from, tag]));
  let at = 0;
  let same = true;
  const html = mapHtmlText(body, /^<(?:code|a|math)[\s>]/, (text) => {
    let drawn = "";
    let last = 0;
    for (const word of hashWords(text)) {
      // Every "#" with a name stands in the source and in the drawing in the same order, whether it is a tag or not.
      const source = words[at++];
      if (source?.name !== word.name) same = false;
      const tag = source && byPlace.get(source.from);
      if (!tag) continue;
      const place = (offset: number) => ({ offset, length: raw.length, start });
      drawn += escapeHtml(text.slice(last, word.from)) + inlineTagHtml(tag.name, locale, place(tag.from));
      if (tag.group) drawn += addTagHtml(locale, tag.group, place(tag.to));
      last = word.to;
    }
    return last ? drawn + escapeHtml(text.slice(last)) : null;
  });
  // An unsupported rendering must never edit a different occurrence.
  return same && at === words.length ? html : body;
};

export const tagBody = (locale: () => string): DecorateBody => ({
  html: (body, raw, start) => drawTags(locale(), body, raw, start),
  connect: () => {},
});

type CellPresentation = {
  cellHtml: (raw: string, table: Table, row: number, column: number) => string;
  connectCell: (element: HTMLElement) => void;
};

export const cellIn = (table: Table, row: number, column: number) => table.lines[row === 0 ? 0 : row + 1]?.cells[column];

/** A table's cells with the note's tags, as HTML and as the grid's `renderCell`. */
export const taggedCells = (locale: () => string, cells: CellPresentation) => {
  const cellHtml = (raw: string, table: Table, row: number, column: number) => {
    const html = cells.cellHtml(raw, table, row, column);
    return !raw.startsWith("=") && cellIn(table, row, column) ? drawTags(locale(), html, raw) : html;
  };
  const renderCell: NonNullable<TableHost["renderCell"]> = (element, raw, table, row, column) => {
    element.innerHTML = cellHtml(raw, table, row, column);
    cells.connectCell(element);
  };
  return { cellHtml, renderCell };
};
