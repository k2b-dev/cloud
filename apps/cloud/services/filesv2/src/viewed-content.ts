import { MARKDOWN_LIMIT } from "./document-assets";
import { FilesError } from "./service/errors";

const MEBIBYTE = 1024 * 1024;
const OPAQUE = "application/octet-stream";
const TEXT = "text/plain; charset=utf-8";
/** The most bytes a viewer of @k2b/ui draws from each kind; everything else is read as text. */
const TYPES: Record<string, { type: string; limit?: number }> = {
  pdf: { type: "application/pdf", limit: 50 * MEBIBYTE },
  xlsx: { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", limit: 64 * MEBIBYTE },
  md: { type: "text/markdown; charset=utf-8" },
  markdown: { type: "text/markdown; charset=utf-8" },
  csv: { type: "text/csv; charset=utf-8" },
  tsv: { type: "text/tab-separated-values; charset=utf-8" },
  json: { type: "application/json" },
};
/** Markup and scripts stay plain text here, so an answer can never run as a page of Cloud. */
const TEXTS = /\.(txt|log|ini|conf|env|toml|ya?ml|xml|html?|css|m?js|jsx|tsx?|c|h|cpp|go|rs|rb|py|php|java|sh|sql)$/i;

/** The content type and byte bound of a stored file as a viewer reads it, by its name; Files keeps no other type. */
export function viewedType(name: string): { type: string; limit: number } {
  const known = TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
  return { type: known?.type ?? (TEXTS.test(name) ? TEXT : OPAQUE), limit: known?.limit ?? MARKDOWN_LIMIT };
}

export type ViewedContent = {
  type: string;
  length: string | null;
  /** The version of the bytes, as the storage names it; an editor saves against it. */
  revision: string | null;
  body: ReadableStream<Uint8Array>;
};

/** Streams a stored file to its viewer within the bound, even when the storage announces no length or a wrong one. */
export async function viewedContent(response: Response, type: string, limit: number): Promise<ViewedContent> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new FilesError("unavailable", 503);
  }
  const length = response.headers.get("content-length");
  if (length !== null && Number(length) > limit) {
    await response.body.cancel();
    throw new FilesError("preview_too_large", 400);
  }
  let size = 0;
  return {
    type,
    length,
    revision: response.headers.get("etag"),
    body: response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > limit) controller.error(new FilesError("preview_too_large", 400));
          else controller.enqueue(chunk);
        },
      }),
    ),
  };
}
