import type { Authorized } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { earlyText, needsBlocks } from "../frontend/[id]/_components/editor/early-text";
import type { EarlyBlocks } from "../frontend/[id]/_components/editor/NoteEditor";
import { buildAttachmentContentUrl, extractAttachmentIds } from "../frontend/lib/editor/attachment-url";
import type { NotebookPermissions } from "../permissions";
import * as attachments from "./attachments";
import { loadEarlyBlocks } from "./book";

const log = logger("notebooks:first-view");
/** Images whose sizes a view may bring; the size of each is read from its file. */
const EARLY_IMAGES = 40;
const WHOLE_IMAGES = 200;

/**
 * What the first view of a note needs beside its text: the blocks as Book draws them for this reader, and the sizes of
 * the images. A drawing that fails or takes longer than `waitMs` is left to the editor, which asks for it and says so if
 * it fails.
 */
export const readEarlyBlocks = async ({
  proof,
  rule,
  notebookId,
  text,
  part = "top",
  waitMs,
  ...note
}: Omit<Parameters<typeof loadEarlyBlocks>[2], "early" | "markdown" | "pages"> & {
  proof: Authorized<NotebookPermissions["rule"], "read">;
  rule: NotebookPermissions["rule"];
  notebookId: string;
  text: string;
  /**
   * `whole` where the note opens further down than its first screen, so nothing above that place may still change its
   * height; `headings` where a link names one of them, so their places come with it.
   */
  part?: "top" | "whole" | "headings";
  waitMs: number;
}): Promise<EarlyBlocks> => {
  const whole = part !== "top";
  const early = whole ? text : earlyText(text);
  const images = extractAttachmentIds(early).slice(0, whole ? WHOLE_IMAGES : EARLY_IMAGES);
  const failed = (error: unknown) => {
    log.warn("First view without its blocks or image sizes", { noteId: note.noteId, error });
    return null;
  };
  const [drawn, sizes] = await Promise.all([
    part === "headings" || needsBlocks(early)
      ? Promise.race([
          loadEarlyBlocks(proof, rule, { ...note, early, markdown: text, pages: new Map() }).catch(failed),
          Bun.sleep(waitMs).then(() => null),
        ])
      : null,
    attachments.imageSizes({ notebookId, shortIds: images }).catch(failed),
  ]);
  return {
    blocks: drawn?.preview ?? null,
    complete: drawn?.complete ?? false,
    imageSizes: Object.fromEntries([...(sizes ?? [])].map(([id, size]) => [buildAttachmentContentUrl(note.notebookShortId, id), size])),
  };
};
