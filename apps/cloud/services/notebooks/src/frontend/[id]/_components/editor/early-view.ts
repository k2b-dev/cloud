/**
 * The first view of a note as HTML, drawn on the server from the editor's own decorations (`note-blocks.ts`), so nothing
 * moves when the editor takes over. It holds what the highest screen shows and ends between two blocks.
 */
import { syntaxTree } from "@codemirror/language";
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
import { earlyText } from "./early-text";
import { earlyViewClasses } from "./early-view-styles";
import { lineStyle } from "./line-style";
import { type EarlyView, editorAnnotations, editorText } from "./note-preview";
import { propertiesEnd, propertyLinesDrawn } from "./property-lines";
import { titleLineExtension } from "./title-line";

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
  /** What a writer can add behind the title (`titleOffersHtml`). */
  offers?: string | null;
  annotations: AnnotationProjection | null;
  /** The reader's user ID, whose own comments read as "you". */
  me: string;
  /** The note's query, contents, chart and map blocks as this person may see them. */
  blocks?: BlockPreviewResult;
  imageSize?: MarkdownUrlOptions["imageSize"];
};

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
  input: Pick<Input, "notebookId" | "locale" | "editable" | "head" | "offers" | "imageSize"> & { blocks?: BlockPreviewResult },
): Extension => {
  const locale = () => input.locale;
  return [
    staticHighlighting(earlyViewClasses),
    propertyLinesDrawn,
    titleLineExtension(input.head, { rich: true, offers: input.offers }),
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

/** Only the check of the tables reads the whole note, so its time grows with the note. */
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
  // Where the caret stands at first: the title, not the lines above it that hold the properties.
  const first = rich ? state.update({ selection: { anchor: propertiesEnd(state.doc) } }).state : state;
  return {
    parts,
    lastNumber: "9".repeat(String(text.split("\n").length).length),
    style: lineStyle(first, syntaxTree(first)),
    check: tableCheck(text, input.locale),
  };
};
