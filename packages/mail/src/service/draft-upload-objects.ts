import { sql } from "@k2b/cloud";
import { type MailObject, objectFile } from "./blob-objects";

export type DraftPart = { partNumber: number; etag: string; size: number; hash: string };
export const partHash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function uploadId(object: MailObject) {
  const [reservation] = await sql<{ upload_id: string | null }[]>`
    SELECT upload_id FROM mail.object_cleanup WHERE object_id=${object.id}::uuid
    AND bucket_id=${object.bucket} AND attempts=0 AND retired_at IS NULL
  `;
  if (!reservation) throw new Error("Missing draft upload reservation");
  return reservation.upload_id;
}

async function startMultipart(object: MailObject, signal?: AbortSignal) {
  const existing = await uploadId(object);
  if (existing) return existing;
  const multipart = objectFile(object).upload;
  const started = await multipart.start({ type: "application/octet-stream", signal });
  // Two identical first parts may race. Record one session before sending either.
  const [claimed] = await sql`UPDATE mail.object_cleanup SET upload_id=${started}
    WHERE object_id=${object.id}::uuid AND upload_id IS NULL AND attempts=0 AND retired_at IS NULL RETURNING object_id`;
  if (claimed) return started;
  if ((await multipart.abort(started)) === "unknown") throw new Error("Extra draft upload abort unconfirmed");
  const winner = await uploadId(object);
  if (!winner) throw new Error("Lost draft upload reservation");
  return winner;
}

/** The pending hash was committed before this call, so a retry may only write identical bytes. */
export async function writeDraftPart(
  object: MailObject,
  part: { partNumber: number; hash: string; bytes: Uint8Array; multipart: boolean },
  signal?: AbortSignal,
): Promise<DraftPart> {
  const { partNumber, hash, bytes } = part;
  const file = objectFile(object);
  if (!part.multipart) {
    // A previous attempt can have lost the PUT response. Completion checks the full digest.
    if (!(await file.exists())) await file.write(bytes, { type: "application/octet-stream", signal });
    return { partNumber, hash, size: bytes.byteLength, etag: "" };
  }
  const id = await startMultipart(object, signal);
  const etag = await file.upload.part(id, partNumber, bytes, { signal });
  return { partNumber, hash, size: bytes.byteLength, etag };
}

/** A retry after complete can find the object even if the old upload ID no longer exists.
 * Verify every part against the bytes accepted by the HTTP endpoint, independently of ETags. */
export async function finishDraftObject(object: MailObject, parts: DraftPart[], expected: number, partBytes: number, signal?: AbortSignal) {
  const file = objectFile(object);
  if (
    parts.length !== Math.ceil(expected / partBytes) ||
    parts.some((part, i) => part.partNumber !== i + 1 || part.size !== Math.min(partBytes, expected - i * partBytes))
  )
    throw new Error("Missing draft part");
  signal?.throwIfAborted();
  const id = await uploadId(object);
  if (!(await file.exists())) {
    if (!expected) await file.write(new Uint8Array(), { type: "application/octet-stream", signal });
    else if (id && parts.length > 1) {
      try {
        await file.upload.complete(
          id,
          parts.map(({ partNumber, etag }) => ({ partNumber, etag })),
          { maxBytes: expected, signal },
        );
      } catch (error) {
        if (signal?.aborted || !(await file.exists())) throw error;
      }
    } else throw new Error("Incomplete draft upload");
  }
  const whole = new Bun.CryptoHasher("sha256");
  let hasher = new Bun.CryptoHasher("sha256");
  let index = 0,
    used = 0,
    total = 0;
  for await (const bytes of file.stream({ maxBytes: Math.max(1, expected), signal })) {
    whole.update(bytes);
    total += bytes.byteLength;
    for (let i = 0; i < bytes.byteLength; ) {
      const part = parts[index];
      if (!part) throw new Error("Draft attachment is longer than declared");
      const take = Math.min(part.size - used, bytes.byteLength - i);
      hasher.update(bytes.subarray(i, i + take));
      used += take;
      i += take;
      if (used === part.size) {
        if (hasher.digest("hex") !== part.hash) throw new Error("Draft part checksum mismatch");
        hasher = new Bun.CryptoHasher("sha256");
        used = 0;
        index++;
      }
    }
  }
  if (index !== parts.length || total !== expected) throw new Error("Draft attachment length mismatch");
  return whole.digest("hex");
}
