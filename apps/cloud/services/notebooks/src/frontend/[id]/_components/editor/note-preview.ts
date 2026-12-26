import type { BlockPreviewResult } from "@k2b/editor/markdown";

/** Lets `NoteEditor` find and remove the early view without importing its component. */
export const NOTE_PREVIEW_ID = "notebook-note-preview";

/** The first view of a note as the server drew it (`early-view.ts`). */
export type EarlyView = {
  /** The rows' HTML. A number stands for the drawing of that block in `BlockPreviewResult.blocks`, which the editor gets too. */
  parts: (string | number)[];
  /** Hidden in Markdown: CodeMirror sizes the gutter for the note's last line number, which can lie past the early view. */
  lastNumber: string;
};

/** The early view's HTML, with the blocks' drawings in their places. */
export const earlyViewHtml = ({ parts }: EarlyView, blocks: BlockPreviewResult["blocks"] | undefined): string =>
  parts.map((part) => (typeof part === "string" ? part : (blocks?.[part]?.html ?? ""))).join("");
