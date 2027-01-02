/**
 * The kinds of blocks the formatted text of a note draws, in the order the editor adds them. The editor and the page's
 * early view (`early-view.ts`) both read this list, so a kind exists in both or in neither; the test note is made from it.
 */
import type { Extension } from "@codemirror/state";
import {
  type BlockPreviewResult,
  codeFontExtension,
  dataBlocksExtension,
  imageExtension,
  infoBlocksExtension,
  katexExtension,
  ligaturesExtension,
  linksExtension,
  listsExtension,
  type MarkdownUrlOptions,
  markExtension,
  markupExtension,
  mermaidExtension,
  namedBlocksExtension,
  staticBlockPreviews,
  staticLigatures,
  staticTables,
  subSupExtension,
} from "@k2b/editor/markdown";
import type { createNotebookTablePresentation } from "@k2b/editor/markdown/shared-tables";
import { drawsHeadingSign, noteSigns } from "./note-signs";
import { notebookListOptions, notebookMermaidOptions, notebookUrlOptions } from "./notebook-options";
import { notebookBlockDrawing } from "./query-block-drawing";
import { sectionFolding, staticSectionArrows } from "./section-folding";
import { tagBody, taggedCells } from "./tag-inline";
import { tagPillExtension } from "./tag-pill";

type Common = {
  notebookId: string;
  locale: string;
  labels: Parameters<typeof sectionFolding>[0] & { task: string };
  tables: ReturnType<typeof createNotebookTablePresentation>;
  imageSize?: MarkdownUrlOptions["imageSize"];
};
/** What only the running editor has. */
type EditorContext = Common & {
  loadedImage?: MarkdownUrlOptions["loadedImage"];
  /** Query, contents, chart and map blocks, kept up to date (`createQueryBlockPreviews`). */
  previews: Extension;
  settling: () => boolean;
};
/** What a page has: the drawing of the note's blocks, read once. */
type PageContext = Common & { editable: boolean; result: BlockPreviewResult | undefined };

type Kind = { editor: (context: EditorContext) => Extension; page: (context: PageContext) => Extension };
const same = (extension: (context: Common) => Extension): Kind => ({ editor: extension, page: extension });
const urls = ({ notebookId, locale, imageSize }: Common) => ({ ...notebookUrlOptions(notebookId), locale, imageSize });

export const NOTE_BLOCKS = {
  table: {
    // The shared engine adds the grid itself.
    editor: ({ tables }) => tables.extension,
    page: ({ editable, locale, notebookId, tables }) => [
      tables.cells,
      staticTables({ editable, locale, drawn: tables.drawn, cellHtml: taggedCells(notebookId, () => locale, tables).cellHtml }),
    ],
  },
  image: {
    editor: ({ loadedImage, ...context }) => imageExtension({ ...urls(context), loadedImage }),
    page: (context) => imageExtension(urls(context)),
  },
  list: same(({ labels }) => listsExtension({ ...notebookListOptions, taskLabel: labels.task })),
  notice: same((context) => infoBlocksExtension(context.locale, noticeTags(context.notebookId, context.locale), urls(context))),
  data: same(({ locale }) => dataBlocksExtension(locale)),
  preview: {
    editor: ({ previews }) => previews,
    page: ({ editable, locale, notebookId, result }) =>
      staticBlockPreviews({ ...notebookBlockDrawing(notebookId), readOnly: !editable, locale, result }),
  },
  anchor: same(() => namedBlocksExtension()),
  link: same((context) => linksExtension(urls(context))),
  markup: same(() => markupExtension({ headingDrawn: drawsHeadingSign })),
  signs: same(() => noteSigns()),
  section: { editor: ({ labels }) => sectionFolding(labels), page: ({ labels }) => staticSectionArrows(labels) },
  highlight: same(() => markExtension()),
  subSup: same(() => subSupExtension()),
  ligature: { editor: () => ligaturesExtension(notebookListOptions), page: () => staticLigatures(notebookListOptions) },
  mermaid: same(({ locale }) => mermaidExtension({ ...notebookMermaidOptions, locale })),
  math: same(({ locale }) => katexExtension(locale)),
  code: { editor: () => codeFontExtension(), page: () => codeFontExtension({ page: true }) },
  tag: {
    editor: ({ notebookId, locale, settling }) => tagPillExtension(notebookId, locale, settling),
    page: ({ notebookId, locale }) => tagPillExtension(notebookId, locale),
  },
} satisfies Record<string, Kind>;

export type NoteBlockKind = keyof typeof NOTE_BLOCKS;

/** A notice compares its decorator to know whether it changed, so a notebook keeps one for each language. */
const noticeDecorators = new Map<string, ReturnType<typeof tagBody>>();
const noticeTags = (notebookId: string, locale: string) => {
  const key = `${notebookId} ${locale}`;
  const known = noticeDecorators.get(key);
  if (known) return known;
  // One page shows few notebooks; the server sees many.
  if (noticeDecorators.size >= 50) noticeDecorators.clear();
  const decorator = tagBody(notebookId, () => locale);
  noticeDecorators.set(key, decorator);
  return decorator;
};

export const editorNoteBlocks = (context: EditorContext): Extension => Object.values(NOTE_BLOCKS).map(({ editor }) => editor(context));
export const pageNoteBlocks = (context: PageContext): Extension => Object.values(NOTE_BLOCKS).map(({ page }) => page(context));
