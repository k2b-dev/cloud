import { ObjectWriteError, sql } from "@k2b/cloud";
import { type ContentStore, contentKey } from "./contents";

/** An object storage in memory that keeps what it gets, for tests about everything except the storage itself. */
export const memoryStore = () => {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const store: ContentStore = {
    file: (key) => ({
      async write(data, options = {}) {
        if (!(data instanceof ReadableStream)) throw new TypeError("Files writes streams");
        const bytes = new Uint8Array(await new Response(data).arrayBuffer());
        options.signal?.throwIfAborted();
        if (options.maxBytes !== undefined && bytes.byteLength > options.maxBytes)
          throw new ObjectWriteError("not_written", "storage_write_too_large", {});
        objects.set(key, bytes);
        return bytes.byteLength;
      },
      async stat() {
        const bytes = objects.get(key);
        if (!bytes) throw new Error("NoSuchKey");
        return { size: bytes.byteLength, lastModified: new Date(0), etag: "", type: "" };
      },
      stream({ range } = {}) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error("NoSuchKey");
        return new Blob([bytes.slice(range?.start, range?.endExclusive)]).stream();
      },
      async delete() {
        objects.delete(key);
      },
    }),
  };
  return { objects, store, has: (contentId: string) => objects.has(contentKey(contentId)) };
};

export const incomingOf = (content: string | Uint8Array<ArrayBuffer>) => {
  const body = new Blob([content]);
  return { body: body.stream(), length: body.size };
};

export const contentsOf = async (entryId: string): Promise<string[]> =>
  (
    await sql<{ content_id: string }[]>`SELECT content_id FROM files.versions WHERE entry_id = ${entryId}::uuid ORDER BY created_at, id`
  ).map((row) => row.content_id);
export const queued = async () => [
  ...(await sql<{ content_id: string; due_at: Date | null; attempts: number; last_error: string | null }[]>`
    SELECT content_id, due_at, attempts, last_error FROM files.content_deletions ORDER BY id`),
];
/** Lets time pass for everything in the queue. */
export const wait = (days: number) => sql`
  UPDATE files.content_deletions SET queued_at = queued_at - make_interval(days => ${days}::int), due_at = due_at - make_interval(days => ${days}::int)`;
