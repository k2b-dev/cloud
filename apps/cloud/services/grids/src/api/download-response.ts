import { contentDisposition } from "@k2b/cloud/server";

/** A name that every file system accepts. */
const safeFileName = (filename: string): string =>
  filename
    .replace(/[\r\n]/g, " ")
    .replace(/[/:*?"<>|\\]/g, "-")
    .replace(/\s+/g, " ")
    .trim() || "document";

/** Content read in bounded slices; `sizeBytes` is set when the length is known up front. */
export type StreamedFileBody = { stream: () => ReadableStream<Uint8Array>; sizeBytes?: number };

export const fileResponse = (
  body: Uint8Array | StreamedFileBody,
  filename: string,
  contentType: string,
  headers: Record<string, string> = {},
  disposition: "attachment" | "inline" = "attachment",
) =>
  new Response(body instanceof Uint8Array ? new Blob([Uint8Array.from(body)], { type: contentType }) : body.stream(), {
    headers: {
      "Content-Type": contentType,
      ...(body instanceof Uint8Array || body.sizeBytes === undefined ? {} : { "Content-Length": String(body.sizeBytes) }),
      "Content-Disposition": contentDisposition(safeFileName(filename), disposition),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });

export const pdfResponse = (
  pdf: Uint8Array,
  filename: string,
  headers: Record<string, string> = {},
  disposition: "attachment" | "inline" = "attachment",
) => fileResponse(pdf, filename, "application/pdf", headers, disposition);
