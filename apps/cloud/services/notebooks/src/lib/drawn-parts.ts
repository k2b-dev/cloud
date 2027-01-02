/**
 * The links, files and tasks of a note, as its text draws them. The editor's own widgets say what they draw
 * (`drawnParts` in `@k2b/editor`), Book says it while it writes its page (`renderNotebookBook`). The line under the title,
 * its panels and "Linked by" take their lists from here, so no one reads the text a second time to guess what it shows.
 */
import { type Extension, Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { parseNoteLink } from "@k2b/editor/markdown/lib/heading-anchors";
import { extractDataBlocks } from "@k2b/editor/markdown/lib/named-blocks";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import {
  createNotebookTablePresentation,
  type DrawnPart,
  dataBlocksExtension,
  drawnParts,
  imageExtension,
  infoBlocksExtension,
  katexExtension,
  linkedPicturesExtension,
  linksExtension,
  listsExtension,
  staticState,
  staticTables,
  textPieces,
} from "@k2b/editor/markdown/static";
import { extractAttachmentId, type MarkdownUrlOptions } from "@k2b/editor/markdown/urls";
import type { NoteParts, NoteTask } from "./note-insights";
import { normalizeNoteTitle } from "./note-title";
import { notebookTableOptions } from "./table-options";

const readExcludedRanges = (markdown: string) => [
  ...extractDataBlocks(markdown).map((block) => ({ from: block.blockStart, to: block.blockEnd })),
  ...extractNotebookDirectiveRanges(markdown),
];
/** The last note and its blocks: lists, quotes and headings ask for the same text after each key. */
let lastExcluded: { markdown: string; ranges: ReturnType<typeof readExcludedRanges> } | undefined;
/** Data and query blocks keep their text literal, also a line that looks like an entry of a list. */
export const notebookExcludedRanges = (markdown: string) => {
  if (lastExcluded?.markdown !== markdown) lastExcluded = { markdown, ranges: readExcludedRanges(markdown) };
  return lastExcluded.ranges;
};

/** The parts of a note with the first place of each in the source, whose lines end with "\n". */
export type PlacedParts = {
  links: ReadonlyMap<string, number>;
  files: ReadonlyMap<string, number>;
  tasks: (NoteTask & { at: number })[];
};

/** A note and a file have an address in every notebook, so any stands for all. */
const urls: MarkdownUrlOptions = {
  resolveUrl: (kind, ref) => ((kind === "link" && parseNoteLink(ref)) || extractAttachmentId(ref) ? "/" : ref),
};

/** The kinds of `NOTE_BLOCKS` that draw a link, a file or a box, or cover one. The others change only how words look. */
const drawing = (): Extension => [
  staticTables({
    editable: false,
    locale: "en",
    ...createNotebookTablePresentation({ resolveUrl: notebookTableOptions("note").resolveUrl }),
  }),
  imageExtension(urls),
  listsExtension({ excludedRanges: notebookExcludedRanges }),
  infoBlocksExtension("en", undefined, urls),
  dataBlocksExtension("en"),
  // A query, contents, chart or map block draws its result in place of its text.
  EditorView.decorations.compute(["doc"], (state) =>
    Decoration.set(
      extractNotebookDirectiveRanges(state.doc.toString()).map(({ from, to }) => Decoration.replace({ block: true }).range(from, to)),
      true,
    ),
  ),
  linksExtension(urls),
  linkedPicturesExtension(urls),
  katexExtension("en"),
];

let extensions: Extension | undefined;

/** Nothing of a text without one of these is a part. */
const MAY_DRAW = /note:\/\/|attach:\/\/|\[[ xX]\]/;

const placeParts = (doc: Text, parts: readonly DrawnPart[]): PlacedParts => {
  const links = new Map<string, number>();
  const files = new Map<string, number>();
  const tasks: PlacedParts["tasks"] = [];
  for (const part of parts) {
    if (part.kind === "task") {
      const line = doc.lineAt(part.from);
      tasks.push({
        line: line.number,
        text: normalizeNoteTitle(line.text.slice(part.from + 3 - line.from), ""),
        done: part.done,
        at: part.from,
      });
      continue;
    }
    const note = parseNoteLink(part.url)?.noteId;
    const file = extractAttachmentId(part.url);
    if (note && !links.has(note)) links.set(note, part.from);
    if (file && !files.has(file)) files.set(file, part.from);
  }
  return { links, files, tasks };
};

/** What the editor draws of a text, from its start to its end, also where no screen has been yet. */
export const drawnInEditor = (md: string | null): PlacedParts => {
  if (!md || !MAY_DRAW.test(md)) return { links: new Map(), files: new Map(), tasks: [] };
  extensions ??= drawing();
  const doc = Text.of(md.split(/\r\n?|\n/));
  return placeParts(doc, drawnParts(staticState(doc, extensions)));
};

/** The blocks that show something else in place of their text. */
const DIRECTIVE = /^ {0,3}:::(?:query|toc|data|chart|map)/m;

/** A longer note is never drawn as a whole for the words around a link: that takes longer than others should wait. */
const LONGEST = 50_000;
/** The part of a note's length that its pieces may have together; behind it, all of the note is drawn, once. */
const PIECES_SHARE = 1 / 4;
/** To draw a piece costs as much as this many signs before its first one. */
const PIECE_START = 1_000;

/**
 * The first link to `noteId` that the editor draws of a text whose lines end with "\n": the piece of the text around it,
 * and its place there. A list asks for a hundred notes at once, and to draw all of them takes seconds. So it draws the
 * pieces around the addresses until one shows a link. Where many of them show none, it draws the whole note, once, and gives up
 * on a very long one (`null`).
 */
export const firstLinkInEditor = (text: string, noteId: string): { text: string; at: number; from: number } | null => {
  const name = `note://${noteId}`;
  const covers = DIRECTIVE.test(text) ? notebookExcludedRanges(text) : [];
  const pieceAt = textPieces(text, covers);
  let address = text.indexOf(name);
  const hidden = covers.toSorted((a, b) => a.from - b.from);
  let next = 0;
  let left = text.length > LONGEST ? LONGEST : text.length * PIECES_SHARE;
  while (address >= 0) {
    while (next < hidden.length && hidden[next]!.to <= address) next++;
    const piece = next < hidden.length && hidden[next]!.from <= address ? null : pieceAt(address);
    if (piece) {
      left -= PIECE_START + piece.text.length;
      if (left < 0) break;
      const at = drawnInEditor(piece.text).links.get(noteId);
      if (at !== undefined) return { text: piece.text, at, from: piece.placeOf(at) };
    }
    address = text.indexOf(name, piece ? piece.to : address + name.length);
  }
  const at = address < 0 || text.length > LONGEST ? undefined : drawnInEditor(text).links.get(noteId);
  return at === undefined ? null : { text, at, from: at };
};

export const partsOf = ({ links, files, tasks }: PlacedParts): NoteParts => ({
  links: [...links.keys()],
  files: [...files.keys()],
  tasks: tasks.map(({ line, text, done }) => ({ line, text, done })),
});
