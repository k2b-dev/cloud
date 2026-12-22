import { randomUUID } from "node:crypto";
import { sql, storage } from "@k2b/cloud";
import { type FileObjects, GridsDbError } from "../engine/store";

/** Generations and backups are in the same base. Neither names nor caller-provided hashes select a key. */
export function attachmentArea(namespace: string) {
  const base = namespace.split(":", 1)[0];
  if (!base || !/^[a-zA-Z0-9_-]+$/.test(base)) throw new GridsDbError("Invalid attachment base.", "file");
  return base;
}

export const attachmentPrefix = (namespace: string) => `attachments/${attachmentArea(namespace)}/`;

export const fileObjects = (namespace: string, available: () => Promise<number>, budget?: AbortSignal): FileObjects => {
  const prefix = attachmentPrefix(namespace);
  const object = (id: string) => {
    if (!/^[0-9a-f]{32}$/.test(id)) throw new GridsDbError("Invalid attachment location.", "file_incomplete");
    return storage.file(prefix + id);
  };
  const cancel = (signal?: AbortSignal) => (signal && budget ? AbortSignal.any([signal, budget]) : (signal ?? budget));
  return {
    available,
    async put(bytes, size, signal) {
      // A failure or a lost acknowledgement leaves an unreferenced key. Only the sweep can know it is safe to remove.
      const id = randomUUID().replaceAll("-", "");
      signal?.throwIfAborted();
      await sql`INSERT INTO grids.attachment_areas(area) VALUES (${attachmentArea(namespace)})
        ON CONFLICT (area) DO UPDATE SET touched_at = now()`;
      const count = await object(id).write(bytes, { maxBytes: Math.max(1, size), signal: cancel(signal) });
      if (count !== size) throw new GridsDbError("The attachment was not stored in full.", "file_incomplete");
      return id;
    },
    stream(id, size, signal) {
      return object(id).stream({ maxBytes: Math.max(1, size), signal: cancel(signal) });
    },
  };
};

/** Only a committed base purge calls this, after the last RSQL generation has gone. Preserve the
 * area receipt through the grace window so even a late PUT or lost S3 reply can be collected. */
export async function purgeAttachments(id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const [area] = await sql`SELECT 1 FROM grids.attachment_areas WHERE area=${id}`;
  if (!area) return true;
  try {
    const prefix = attachmentPrefix(id);
    const page = await storage.list({ prefix, maxKeys: 20 });
    for (const { key } of page.contents ?? []) {
      signal.throwIfAborted();
      if (!/^[0-9a-f]{32}$/.test(key.slice(prefix.length))) throw new GridsDbError("Unknown Grids attachment.", "unavailable");
      await storage.file(key).delete();
    }
    return !page.isTruncated;
  } catch {
    throw new GridsDbError("Could not complete private attachment cleanup. Retry the purge.", "unavailable");
  }
}
