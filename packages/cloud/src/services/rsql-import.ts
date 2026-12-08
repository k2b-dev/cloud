import type { RsqlResult } from "@k2b/rsql";
import { z } from "zod";

/** Invalid successful responses are transport failures; upstream errors retain the ordinary SDK result shape. */
export async function readRsqlImportResult(response: Response): Promise<RsqlResult<{ imported: boolean; type: string }> | null> {
  const text = await response.text();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const metadata = { status: response.status, headers: response.headers };
  if (response.ok) {
    const parsed = z.object({ imported: z.boolean(), type: z.string() }).safeParse(value);
    return parsed.success ? { ok: true, ...metadata, data: parsed.data } : null;
  }
  const parsed = z.object({ error: z.string(), message: z.string() }).safeParse(value);
  return {
    ok: false,
    ...metadata,
    error: parsed.success ? parsed.data : { error: "unknown_error", message: text || response.statusText || "Unknown error" },
  };
}

/** The upload exceeds the target database's configured storage quota. */
export class RsqlImportLimitError extends Error {}

/** Multipart framing around a SQLite stream, with backpressure and no whole-file buffering. */
export function rsqlImportBody(source: ReadableStream<Uint8Array>, maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new TypeError("Import needs a positive database storage quota.");
  const boundary = `rsql-${crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let bytes = 0;
  let opened = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!opened) {
          opened = true;
          controller.enqueue(
            encoder.encode(
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="database.sqlite"\r\nContent-Type: application/vnd.sqlite3\r\n\r\n`,
            ),
          );
          return;
        }
        reader ??= source.getReader();
        const chunk = await reader.read();
        if (chunk.done) {
          reader.releaseLock();
          reader = undefined;
          controller.enqueue(encoder.encode(`\r\n--${boundary}--\r\n`));
          controller.close();
          return;
        }
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) throw new RsqlImportLimitError("SQLite upload exceeds the database storage quota.");
        controller.enqueue(chunk.value);
      } catch (error) {
        await reader?.cancel(error).catch(() => {});
        reader?.releaseLock();
        reader = undefined;
        controller.error(error);
      }
    },
    async cancel(reason) {
      if (reader) {
        await reader.cancel(reason);
        reader.releaseLock();
      } else await source.cancel(reason);
    },
  });
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
