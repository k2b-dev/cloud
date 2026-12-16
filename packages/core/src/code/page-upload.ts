import { CODE_REQUEST_LIMITS, type CodeRouteRequest } from "@k2b/cloud/code";
import { requestCodeFile, subscribeCodeFile } from "@k2b/cloud/code/file-transport";
import { z } from "zod";

type Upload = NonNullable<CodeRouteRequest["upload"]>;
const pull = z.strictObject({
  uploadId: z.uuid(),
  size: z.number().int().positive(),
  transferId: z.uuid(),
  offset: z.number().int().nonnegative(),
});
const chunk = z.strictObject({ data: z.string().base64() });
const channel = (runId: string) => `upload-${runId}`;

/** The HTTP request owns the bytes. A replica handling the approved HTTP call pulls a bounded chunk at a time.
 * The subscription exists before the run commits. A second consumer cannot restart a transfer. */
export function offerPageUpload(runId: string, upload: Upload, body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  let closed = false,
    reading = false,
    offset = 0;
  let transferId: string | undefined;
  let remainder: Uint8Array = new Uint8Array();
  let unsubscribe: (() => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    void reader.cancel().catch(() => undefined);
  };
  const read = async () => {
    const bytes = Buffer.alloc(Math.min(CODE_REQUEST_LIMITS.fileChunkBytes, upload.size - offset));
    let written = 0;
    while (written < bytes.length) {
      if (!remainder.length) {
        const part = await reader.read();
        if (part.done) throw new Error("code_upload_incomplete");
        remainder = part.value;
      }
      const n = Math.min(remainder.length, bytes.length - written);
      bytes.set(remainder.subarray(0, n), written);
      written += n;
      remainder = remainder.subarray(n);
    }
    offset += written;
    if (offset === upload.size && (remainder.length || !(await reader.read()).done)) throw new Error("code_upload_size");
    return bytes;
  };
  try {
    unsubscribe = subscribeCodeFile(
      channel(runId),
      (value, reply) => {
        const request = pull.safeParse(value);
        if (
          closed ||
          reading ||
          !request.success ||
          request.data.uploadId !== upload.uploadId ||
          request.data.size !== upload.size ||
          request.data.offset !== offset ||
          (transferId !== undefined && request.data.transferId !== transferId)
        ) {
          reply({ ok: false });
          return;
        }
        transferId = request.data.transferId;
        reading = true;
        void read()
          .then((bytes) => {
            if (closed) return;
            reading = false;
            reply({ data: bytes.toString("base64") });
            if (offset === upload.size) close();
          })
          .catch(() => {
            close();
            reply({ ok: false });
          });
      },
      signal,
      close,
    );
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

/** Supply the exact request entity to the bounded public HTTPS transport. No bytes enter the run input or call log. */
export async function takePageUpload(runId: string, upload: Upload, signal: AbortSignal) {
  const transferId = crypto.randomUUID();
  let bytes: Buffer | undefined;
  for (let offset = 0; offset < upload.size; offset += CODE_REQUEST_LIMITS.fileChunkBytes) {
    const value = await requestCodeFile(channel(runId), { ...upload, transferId, offset }, signal);
    const part = Buffer.from(chunk.parse(value).data, "base64");
    if (part.length !== Math.min(upload.size - offset, CODE_REQUEST_LIMITS.fileChunkBytes)) throw new Error("code_upload_size");
    bytes ??= Buffer.alloc(upload.size);
    bytes.set(part, offset);
  }
  if (!bytes) throw new Error("code_upload_size");
  signal.throwIfAborted();
  return bytes;
}
