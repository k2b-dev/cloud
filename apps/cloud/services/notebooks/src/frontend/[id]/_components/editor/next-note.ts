import { drawDiagramsAhead, loadCodeLanguages } from "@k2b/editor/markdown";
import type { NoteLook } from "../../../../lib/note-appearance";
import { buildAttachmentContentUrl, extractAttachmentIds } from "../../../lib/editor/attachment-url";
import { notebookMermaidOptions } from "../../../lib/editor/notebook-options";
import type { EarlyBlocks } from "./NoteEditor";

/** The lowest line of text the editor shows, in Markdown. */
const LINE_PX = 19;
/** So many lines may show above the one that a link opens. */
const LINES_ABOVE = 10;
/** A picture or a font that takes longer comes into the note after it opened, in the place kept for it. */
const PREPARE_MS = 4_000;
/** The faces of nearly every formula. */
const FORMULA_FONTS = ["16px KaTeX_Main", "bold 16px KaTeX_Main", "italic 16px KaTeX_Math", "16px KaTeX_Size1", "16px KaTeX_Size2"];

/** The pictures of the note that opens: held until the next one, so that they are there when its editor asks for them. */
let pictures: HTMLImageElement[] = [];

const loadPicture = async (url: string) => {
  const image = new Image();
  image.src = url;
  pictures.push(image);
  await image.decode();
};

/**
 * Loads what the first screen of a note shows beside its text, while the note before it still stands: the colours of its
 * code, its diagrams, its pictures and the fonts of its formulas. A part that fails is left to the editor, which draws
 * it later and says so if it fails there, too.
 */
export const prepareNote = async (
  note: {
    notebookId: string;
    text: string;
    /** The line that the note opens at, from 1. */
    line: number;
    formatted: boolean;
    early: EarlyBlocks | null;
    look?: NoteLook;
  },
  signal: AbortSignal,
): Promise<void> => {
  const range = { from: Math.max(1, note.line - LINES_ABOVE), to: note.line + Math.ceil(window.innerHeight / LINE_PX) };
  const screen = note.text
    .split("\n")
    .slice(range.from - 1, range.to)
    .join("\n");
  const sizes = note.early?.imageSizes ?? {};
  const cover = note.look?.cover;
  pictures = [];
  const urls = [
    ...(cover?.kind === "image" ? [buildAttachmentContentUrl(note.notebookId, cover.value)] : []),
    // Files are links in the text; only an image has a size.
    ...extractAttachmentIds(note.formatted ? screen : "")
      .map((id) => buildAttachmentContentUrl(note.notebookId, id))
      .filter((url) => url in sizes),
  ];
  const fonts = [
    ...(note.formatted && /\$|\\[([]|(?:`{3,}|~{3,})[ \t]*math/.test(screen) ? FORMULA_FONTS : []),
    ...(note.formatted && screen.includes("`") ? ['16px "Geist Mono"'] : []),
  ];
  await Promise.race([
    Promise.allSettled([
      loadCodeLanguages(screen),
      ...(note.formatted ? [drawDiagramsAhead(note.text, notebookMermaidOptions, range)] : []),
      ...urls.map(loadPicture),
      ...fonts.map((font) => document.fonts.load(font)),
    ]),
    new Promise((resolve) => setTimeout(resolve, PREPARE_MS)),
    new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
  ]);
};
