/**
 * The first view of a note as HTML, drawn on the server from the editor's own decorations (`note-blocks.ts`), so nothing
 * moves when the editor takes over. It holds what the highest screen shows and ends between two blocks.
 */
import { type Extension, Text } from "@codemirror/state";
import {
  type BlockPreviewResult,
  type MarkdownUrlOptions,
  notebookSourceFormulasExtension,
  renderStaticRows,
  staticHighlighting,
  staticSpecialChars,
  staticState,
} from "@k2b/editor/markdown";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import { createNotebookTablePresentation } from "@k2b/editor/markdown/shared-tables";
import { personColor } from "@k2b/ui";
import { tableCheck } from "@k2b/ui/text-editor";
import type { AnnotationProjection } from "../../../../lib/annotation-contracts";
import { notebookTableOptions } from "../../../../lib/table-options";
import { type AnnotationMark, staticAnnotations } from "../../../lib/editor/annotations";
import { pageNoteBlocks } from "../../../lib/editor/note-blocks";
import { changesBetween } from "../../../lib/yjs/lazy-collab";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import { earlyViewClasses } from "./early-view-styles";
import { type EarlyView, editorAnnotations, editorText } from "./note-preview";
import { titleLineExtension } from "./title-line";

/** Lines for a 2160 px viewport plus the 1000 px CodeMirror draws beyond it, at Source mode's 19.6 px a line. */
export const EARLY_VIEW_BUDGET = { lines: Math.ceil((2160 + 1000) / 19.6), characters: 16 * 1024 };
/** A block that begins inside the budget may end up to here. */
const LONGEST_CHARACTERS = 2 * EARLY_VIEW_BUDGET.characters;
/** So many rows fill a common screen. The later ones stand in groups of as many, which cost nothing until they come near the screen. */
const GROUP_ROWS = 40;
/** Wide tables and long answers of a query take far more HTML than text. */
const LONGEST_HTML = 192 * 1024;
const HEAD_ROW = 'class="nb-title-meta-block"';

type Input = {
  text: string;
  mode: "rich" | "source";
  notebookId: string;
  locale: string;
  /** The person may write: tables and tags keep the room of their buttons. */
  editable: boolean;
  /** What stands under the title (`noteHeadHtml`). */
  head: string | null;
  annotations: AnnotationProjection | null;
  /** The reader's user ID, whose own comments read as "you". */
  me: string;
  /** The note's query, contents, chart and map blocks as this person may see them. */
  blocks?: BlockPreviewResult;
  imageSize?: MarkdownUrlOptions["imageSize"];
};

/** Where a construct begins that is open at the end of `text`: drawn from a part of it, it would look like something else. */
const openConstruct = (text: string): number | null => {
  const directive = [...text.matchAll(/^ {0,3}:::.*$/gm)].at(-1);
  if (directive && /^ {0,3}:::[ \t]*\S/.test(directive[0])) return directive.index;
  const fence = [...text.matchAll(/^ {0,3}(?:`{3,}|~{3,}).*$/gm)].at(-1);
  if (fence && /(?:mermaid|math)\s*$/.test(fence[0])) return fence.index;
  const math = [...text.matchAll(/^(?:\$\$|\\\[|\\\])/gm)];
  const last = math.at(-1);
  if (last && (last[0] === "\\[" || (last[0] === "$$" && math.filter(([mark]) => mark === "$$").length % 2))) return last.index;
  return null;
};

const TABLE_ROW = /^[ \t]*\|/;

/** The parser looks at every open bracket of a paragraph once for each link in it. More than so many take far too long. */
const MOST_BRACKETS = 2000;
/** What stands before the first paragraph with more open brackets than any text has. */
const beforeBrackets = (text: string): string => {
  let end = 0;
  for (const paragraph of text.split("\n\n")) {
    if (paragraph.split("[").length > MOST_BRACKETS) return text.slice(0, Math.max(0, end - 2));
    end += paragraph.length + 2;
  }
  return text;
};

/**
 * The first part of a note's text (`editorText`) that the early view draws, bounded however long the note is. Formatted,
 * it ends between two blocks. Only the check of the tables reads the whole note, so its time grows with the note.
 */
export const earlyText = (text: string, mode: "rich" | "source" = "rich"): string => {
  let end = 0;
  for (let line = 0; line < EARLY_VIEW_BUDGET.lines && end <= text.length; line++) {
    const next = text.indexOf("\n", end);
    if ((next < 0 ? text.length : next) > EARLY_VIEW_BUDGET.characters) break;
    end = (next < 0 ? text.length : next) + 1;
  }
  const lines = text.slice(0, Math.max(0, end - 1)).split("\n");
  if (mode === "source") return lines.join("\n");
  // The next empty line ends a paragraph, a list or a table.
  const blank = end > text.length ? -1 : text.indexOf("\n\n", Math.max(0, end - 2));
  const next = blank < 0 ? text.length : blank;
  // A list or a text without one ends at a line; the rows of a table are drawn together or not at all.
  if (next > LONGEST_CHARACTERS && TABLE_ROW.test(text.slice(end, end + 80))) while (TABLE_ROW.test(lines.at(-1) ?? "")) lines.pop();
  let part = beforeBrackets(next > LONGEST_CHARACTERS ? lines.join("\n") : text.slice(0, next));
  if (part === text) return text;
  for (let open = openConstruct(part); open !== null; open = openConstruct(part)) part = part.slice(0, Math.max(0, open - 1));
  return part;
};

/** Whether the early view needs the drawing of the note's blocks, which the server renders once for the whole note. */
export const earlyViewNeedsBlocks = (text: string): boolean => extractNotebookDirectiveRanges(earlyText(text)).length > 0;

/** The open comments' passages in the note's text, moved by any edit saved after the comments were read. */
const openMarks = (projection: AnnotationProjection | null, text: string, me: string, locale: string): AnnotationMark[] => {
  if (!projection?.items.length) return [];
  const t = commentMessages.resolve([locale]).t;
  const changes = projection.text === text ? null : changesBetween(projection.text, text);
  const map = (pos: number, assoc: 1 | -1) => (changes ? changes.mapPos(Math.min(pos, changes.length), assoc) : pos);
  return projection.items
    .filter((item) => item.state === "open")
    .map((item) => {
      const from = map(item.from, 1);
      const to = item.orphan ? from : Math.max(from, map(item.to, -1));
      const name = item.author.kind === "user" && item.author.id === me ? t.you : item.author.name;
      const orphan = item.orphan || to <= from;
      return {
        id: item.id,
        from,
        to,
        color: personColor(item.author.name),
        resolved: false,
        orphan,
        label: orphan ? t.deletedPassage({ name }) : t.commentedBy({ names: name }),
      };
    });
};

/** The extensions that draw the formatted text of a page, in the editor's order. */
export const earlyViewExtensions = (
  input: Pick<Input, "notebookId" | "locale" | "editable" | "head" | "imageSize"> & { blocks?: BlockPreviewResult },
): Extension => {
  const locale = () => input.locale;
  return [
    staticHighlighting(earlyViewClasses),
    titleLineExtension(input.head, { rich: true }),
    pageNoteBlocks({
      notebookId: input.notebookId,
      locale: input.locale,
      labels: notebookWorkspaceMessages.resolve([input.locale]).t,
      tables: createNotebookTablePresentation({ ...notebookTableOptions(input.notebookId), locale }),
      imageSize: input.imageSize,
      editable: input.editable,
      result: input.blocks,
    }),
  ];
};

export const drawEarlyView = (input: Input): EarlyView => {
  const text = editorText(input.text, !input.editable);
  const part = earlyText(text, input.mode);
  const rich = input.mode === "rich";
  const marks = openMarks(input.annotations && editorAnnotations(input.annotations, !input.editable), text, input.me, input.locale).filter(
    ({ from }) => from <= part.length,
  );
  // The blocks were drawn from the whole note; this state holds its beginning, where their lines are the same.
  const blocks = input.blocks?.markdown === text ? { ...input.blocks, markdown: part } : undefined;
  const state = staticState(Text.of(part.split("\n")), [
    staticAnnotations(marks),
    staticSpecialChars,
    rich
      ? earlyViewExtensions({ ...input, blocks })
      : [notebookSourceFormulasExtension({ locale: () => input.locale }), titleLineExtension(input.head, { rich: false })],
  ]);

  const parts: (string | number)[] = [""];
  const add = (html: string) => {
    const last = parts.at(-1);
    if (typeof last === "string") parts[parts.length - 1] = last + html;
    else parts.push(html);
  };
  let size = 0;
  let rows = 0;
  for (const row of renderStaticRows(state, part.length, "notebook-note-preview__line")) {
    size += row.html.length;
    if (size > LONGEST_HTML) break;
    // Markdown's rows stay cells of one grid.
    if (rich && rows > 0 && rows % GROUP_ROWS === 0) add(`${rows > GROUP_ROWS ? "</div>" : ""}<div class="notebook-note-preview__later">`);
    rows++;
    // The line under the title is no line of the text, so it has no number.
    if (!rich) add(`<div class="notebook-note-preview__number" aria-hidden="true">${row.html.includes(HEAD_ROW) ? "" : row.line}</div>`);
    const index = blocks?.blocks.findIndex((block) => block.line === row.line && block.html !== "" && row.html.includes(block.html)) ?? -1;
    if (index < 0) add(row.html);
    else {
      const { html } = blocks!.blocks[index]!;
      const at = row.html.indexOf(html);
      add(row.html.slice(0, at));
      parts.push(index);
      add(row.html.slice(at + html.length));
    }
  }
  if (rich && rows > GROUP_ROWS) add("</div>");
  return {
    parts,
    lastNumber: "9".repeat(String(text.split("\n").length).length),
    check: tableCheck(text, input.locale),
  };
};
