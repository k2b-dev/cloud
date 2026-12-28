import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { drawDiagramsAhead, loadCodeLanguages, markdownExtension } from "@k2b/editor/markdown";
import type { NoteLook } from "../../../../lib/note-appearance";
import { buildAttachmentContentUrl } from "../../../lib/editor/attachment-url";
import { notebookMermaidOptions, notebookUrlOptions } from "../../../lib/editor/notebook-options";

/** The lowest line of text the editor shows, in Markdown. */
const LINE_PX = 19;
/** So many lines may show above the one that a link opens. */
const LINES_ABOVE = 10;
/** A picture or a font that takes longer comes into the note after it opened, in the place kept for it. */
const PREPARE_MS = 4_000;
/** One screen of text parses in a few milliseconds. */
const PARSE_MS = 100;
/** The faces of nearly every formula. */
const FORMULA_FONTS = ["16px KaTeX_Main", "bold 16px KaTeX_Main", "italic 16px KaTeX_Math", "16px KaTeX_Size1", "16px KaTeX_Size2"];

/** The pictures of the note that opens, one for each place that shows one: held until its editor asks for them. */
let pictures: { url: string; image: HTMLImageElement }[] = [];

const loadPicture = async (url: string) => {
  const image = new Image();
  image.src = url;
  pictures.push({ url, image });
  await image.decode();
};

/** The picture that was loaded for this place, also one that is missing: a new element would find that out a second time. */
export const takePicture = (url: string): HTMLImageElement | undefined => {
  const at = pictures.findIndex((picture) => picture.url === url && picture.image.complete);
  return at < 0 ? undefined : pictures.splice(at, 1)[0]!.image;
};

/** The addresses of the images in `text`, as the editor reads it. */
const imagesIn = (text: string, notebookId: string): string[] => {
  const urls: string[] = [];
  const state = EditorState.create({ doc: text, extensions: markdownExtension() });
  const { resolveUrl } = notebookUrlOptions(notebookId);
  ensureSyntaxTree(state, text.length, PARSE_MS)?.iterate({
    enter: ({ name, node }) => {
      const address = name === "Image" && node.getChild("URL");
      if (!address) return;
      const url = resolveUrl?.("image", state.sliceDoc(address.from, address.to)) ?? "";
      if (/^(https?:\/\/|\/(?!\/))/i.test(url)) urls.push(url);
    },
  });
  return urls;
};

/**
 * Loads what the first screen of a note shows beside its text, while the note before it still stands: the colours of its
 * code, its diagrams, its pictures and the fonts of its formulas. A picture that is missing and a diagram that cannot be
 * drawn are known then as well, so the first picture of the note already says so.
 */
export const prepareNote = async (
  note: {
    notebookId: string;
    text: string;
    /** The line that the note opens at, from 1. */
    line: number;
    formatted: boolean;
    look?: NoteLook;
  },
  signal: AbortSignal,
): Promise<void> => {
  const range = { from: Math.max(1, note.line - LINES_ABOVE), to: note.line + Math.ceil(window.innerHeight / LINE_PX) };
  const screen = note.text
    .split("\n")
    .slice(range.from - 1, range.to)
    .join("\n");
  const cover = note.look?.cover;
  pictures = [];
  const urls = [
    ...(cover?.kind === "image" ? [buildAttachmentContentUrl(note.notebookId, cover.value)] : []),
    ...(note.formatted ? imagesIn(screen, note.notebookId) : []),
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
