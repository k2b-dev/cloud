import { Database } from "bun:sqlite";
import { open } from "node:fs/promises";
import { embedFiles, externalizeFiles } from "../engine/file-migration";
import { SQLiteStatements } from "../engine/memory-store";
import { type FileObjects, GridsDbError } from "../engine/store";
import { withTransferFiles } from "./transfer-scratch";

/** A private, bounded snapshot. Never interpolate caller paths or run SQL on an unvalidated import. */
export async function withFileSnapshot<T>(
  source: ReadableStream<Uint8Array>,
  budget: number,
  attachments: FileObjects,
  direction: "install" | "export",
  consume: (file: Blob) => Promise<T>,
  signal?: AbortSignal,
  heartbeat?: () => Promise<void>,
) {
  try {
    return await withTransferFiles(async ({ input }) => {
      const file = await open(input, "r+");
      const reader = source.getReader();
      let size = 0;
      try {
        for (;;) {
          signal?.throwIfAborted();
          const item = await reader.read();
          if (item.done) break;
          size += item.value.byteLength;
          if (!Number.isSafeInteger(budget) || size > budget)
            throw new GridsDbError("The snapshot exceeds the storage budget.", "too_large");
          await file.writeFile(item.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        await file.close();
      }
      signal?.throwIfAborted();
      const db = new Database(input, { readwrite: true });
      try {
        db.run("PRAGMA trusted_schema = OFF");
        if (direction === "install") {
          // The rebuild worker has already verified every chunk, rejected foreign triggers and rebuilt the schema.
          if (
            db.query<{ value: string }, []>("SELECT value FROM grids_meta WHERE key='files'").get()?.value !== "3" ||
            db.query("SELECT name FROM sqlite_master WHERE name='grids_file_objects'").get()
          )
            throw new GridsDbError("Only a self-contained archive can be installed.", "import");
          await externalizeFiles(new SQLiteStatements(db), attachments, signal, heartbeat);
        } else {
          await embedFiles(db, attachments, signal, heartbeat);
        }
        // Rebuild the pages before they leave the scratch area. Dropping a table alone leaves its old pages behind.
        db.run("VACUUM");
      } finally {
        db.close();
      }
      signal?.throwIfAborted();
      const snapshot = Bun.file(input);
      if (snapshot.size > budget) throw new GridsDbError("The snapshot exceeds the storage budget.", "too_large");
      return consume(snapshot);
    });
  } finally {
    if (!source.locked) await source.cancel().catch(() => undefined);
  }
}
