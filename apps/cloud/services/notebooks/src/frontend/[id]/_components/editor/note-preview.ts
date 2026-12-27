import type { BlockPreviewResult } from "@k2b/editor/markdown";

/** Lets `NoteEditor` find and remove the early view without importing its component. */
export const NOTE_PREVIEW_ID = "notebook-note-preview";

/** The first view of a note as the server drew it (`early-view.ts`). */
export type EarlyView = {
  /** The rows' HTML. A number stands for the drawing of that block in `BlockPreviewResult.blocks`, which the editor gets too. */
  parts: (string | number)[];
  /** Hidden in Markdown: CodeMirror sizes the gutter for the note's last line number, which can lie past the early view. */
  lastNumber: string;
  /** What the bar above the text says when a table of the note needs a look, and what its button offers. */
  check?: { text: string; detail: string; action: string } | null;
};

/**
 * A stored text as the editor shows it. A note opened for writing holds every character of the saved document at its own
 * place, so each of the two signs of a Windows line end is a line break there. For reading they are one.
 */
export const editorText = (stored: string, readOnly: boolean): string => stored.replace(readOnly ? /\r\n?/g : /\r/g, "\n");

/** The early view's HTML, with the blocks' drawings in their places. */
export const earlyViewHtml = ({ parts }: EarlyView, blocks: BlockPreviewResult["blocks"] | undefined): string =>
  parts.map((part) => (typeof part === "string" ? part : (blocks?.[part]?.html ?? ""))).join("");
