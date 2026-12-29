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
  linksExtension,
  listsExtension,
  staticState,
  staticTables,
} from "@k2b/editor/markdown/static";
import { extractAttachmentId, type MarkdownUrlOptions } from "@k2b/editor/markdown/urls";
import type { NoteParts, NoteTask } from "./note-insights";
import { normalizeNoteTitle } from "./note-title";
import { notebookTableOptions } from "./table-options";

/** Data and query blocks keep their text literal, also a line that looks like an entry of a list. */
export const notebookExcludedRanges = (markdown: string) => [
  ...extractDataBlocks(markdown).map((block) => ({ from: block.blockStart, to: block.blockEnd })),
  ...extractNotebookDirectiveRanges(markdown),
];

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
  dataBlocksExtension(),
  // A query, contents, chart or map block draws its result in place of its text.
  EditorView.decorations.compute(["doc"], (state) =>
    Decoration.set(
      extractNotebookDirectiveRanges(state.doc.toString()).map(({ from, to }) => Decoration.replace({ block: true }).range(from, to)),
      true,
    ),
  ),
  linksExtension(urls),
  katexExtension(),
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

export const partsOf = ({ links, files, tasks }: PlacedParts): NoteParts => ({
  links: [...links.keys()],
  files: [...files.keys()],
  tasks: tasks.map(({ line, text, done }) => ({ line, text, done })),
});
