import { sql, storage } from "@k2b/cloud";
import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { coreSettings, logger } from "@k2b/cloud/services";
import { stripImageMetadata } from "@k2b/cloud/services/image-metadata";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { contactBook } from "../permissions";
import type { SqlExecutor } from "./shared";

const log = logger("contacts:photos");
// ImageInput produces a 512px square. Allow one uncompressed RGBA frame plus PNG overhead.
const MAX_BYTES = 1152 * 1024;
export const MAX_PHOTO_LENGTH = 4 * Math.ceil(MAX_BYTES / 3) + 32;
const file = (id: string) => storage.file(`photos/${id}.webp`);

export async function decodePhoto(value: string): Promise<Uint8Array | null> {
  if (value.length > MAX_PHOTO_LENGTH) return null;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const input = Buffer.from(match[2]!, "base64");
  if (input.length > MAX_BYTES || input.toString("base64") !== match[2]) return null;
  try {
    const image = new Bun.Image(input, { maxPixels: 512 * 512 });
    const metadata = await image.metadata();
    if (metadata.format !== match[1] || metadata.width > 512 || metadata.height > 512) return null;
    const bytes = await image.resize(192, 192, { fit: "inside", withoutEnlargement: true }).webp().bytes();
    return stripImageMetadata(bytes);
  } catch {
    return null;
  }
}

// Called only in the authorized create/update path. A reservation survives crashes, failed writes and conflicts.
export async function preparePhoto(value: string | null | undefined): Promise<Result<string | null | undefined>> {
  if (value == null) return ok(value);
  const bytes = await decodePhoto(value);
  if (!bytes) return fail(err.badInput("Invalid contact photo"));
  const id = crypto.randomUUID();
  await sql`INSERT INTO contacts.photos(id, unlinked_at) VALUES (${id}, now() + interval '1 hour')`;
  try {
    await file(id).write(bytes, { type: "image/webp", maxBytes: MAX_BYTES, signal: AbortSignal.timeout(8000) });
    return ok(id);
  } catch {
    log.error("Contact photo write failed");
    return fail(err.internal("Could not save contact photo"));
  }
}

export async function attachPhoto(tx: SqlExecutor, contactId: string, id: string | null | undefined) {
  if (id === undefined) return;
  await tx`UPDATE contacts.photos SET contact_id=NULL, unlinked_at=now() WHERE contact_id=${contactId}`;
  if (!id) return;
  const linked =
    await tx`UPDATE contacts.photos SET contact_id=${contactId}, unlinked_at=NULL WHERE id=${id} AND unlinked_at>now() RETURNING id`;
  if (!linked.length) throw new Error("Contact photo reservation expired");
}

export async function readPhoto(proof: Authorized<typeof contactBook, "read">, contactId: string) {
  const bookId = authorizedId(proof, contactBook, "read");
  const [row] = await sql<{ id: string }[]>`SELECT p.id FROM contacts.photos p JOIN contacts.contacts c ON c.id=p.contact_id
    WHERE c.book_id=${bookId} AND c.short_id=${contactId}`;
  if (!row) return fail(err.notFound("Photo"));
  try {
    return ok(await file(row.id).bytes());
  } catch {
    log.error("Contact photo read failed");
    return fail(err.internal("Could not read contact photo"));
  }
}

export async function cleanPhotos(signal: AbortSignal) {
  // A contact/book deletion (also bulk delete) releases the FK. Start the restore window on discovery.
  await sql`UPDATE contacts.photos SET unlinked_at=now() WHERE id IN
    (SELECT id FROM contacts.photos WHERE contact_id IS NULL AND unlinked_at IS NULL LIMIT 1000)`;
  const days = await coreSettings.get<number>("storage.deleted_object_retention_days");
  const due = await sql<
    { id: string }[]
  >`SELECT id FROM contacts.photos WHERE contact_id IS NULL AND unlinked_at < now() - ${days} * interval '1 day'
    ORDER BY unlinked_at, id LIMIT 100`;
  for (const { id } of due) {
    signal.throwIfAborted();
    await file(id).delete();
    await sql`DELETE FROM contacts.photos WHERE id=${id} AND contact_id IS NULL`;
  }
}
