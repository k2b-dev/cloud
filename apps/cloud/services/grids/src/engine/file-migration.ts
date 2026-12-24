import type { Database } from "bun:sqlite";
import { checkAttachment, incompleteFile, putVerified, verifiedBlocks } from "./file-objects";
import { archiveGuards, archivePayload, FILE_CHUNK, objectGuards, objectPayload } from "./files";
import { type BaseStore, type FileObjects, GridsDbError } from "./store";

type Source = Pick<BaseStore, "query" | "transaction">;
type Header = { sha256: string; size: number; chunks: number };

function header(row: Record<string, unknown>): Header {
  const { sha256, size, chunks } = row;
  if (typeof sha256 !== "string" || typeof size !== "number" || chunks !== Math.max(1, Math.ceil(size / FILE_CHUNK)))
    throw incompleteFile();
  checkAttachment({ sha256, size });
  return { sha256, size, chunks };
}

/** The old transport fits a single hex-encoded block in an rsql response. Never select a whole file. */
function embedded(store: Source, file: Header, signal?: AbortSignal) {
  let n = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        signal?.throwIfAborted();
        const [row] = await store.query("SELECT hex(data) AS data FROM grids_file_chunks WHERE sha256 = ? AND n = ?", [file.sha256, n]);
        const size = n === file.chunks - 1 ? file.size - n * FILE_CHUNK : FILE_CHUNK;
        if (typeof row?.data !== "string" || row.data.length !== size * 2) throw incompleteFile();
        controller.enqueue(Buffer.from(row.data, "hex"));
        if (++n === file.chunks) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

const layout = async (store: Source) => (await store.query("SELECT value FROM grids_meta WHERE key = 'files'"))[0]?.value;

/**
 * Convert a v3 base or a rebuilt import. Old blocks remain authoritative through a failed copy.
 * A resumed copy verifies its checkpoints. One transaction proves that every published header still has
 * a verified object, then switches both the guards and the layout. A concurrent opener can win this race.
 */
export async function externalizeFiles(store: Source, objects: FileObjects, signal?: AbortSignal, heartbeat?: () => Promise<void>) {
  signal?.throwIfAborted();
  try {
    const original = await layout(store);
    if (original === "4") return;
    if (original !== "3") throw new GridsDbError("Unknown attachment layout.", "unavailable");
    await store.transaction([{ sql: objectPayload.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ") }]);
    let after = "";
    for (;;) {
      signal?.throwIfAborted();
      const page = await store.query(
        `SELECT f.sha256, f.size, f.chunks, o.object_id
        FROM grids_files f LEFT JOIN grids_file_objects o ON f.sha256=o.sha256 AND f.size=o.size
        WHERE f.sha256>? ORDER BY f.sha256 LIMIT 100`,
        [after],
      );
      if (!page.length) break;
      for (const row of page) {
        const file = header(row);
        const id = row.object_id;
        let copied = false;
        if (typeof id === "string") {
          try {
            for await (const _ of verifiedBlocks(objects, id, file, signal)) {
              // Checkpoint reads must reach the digest check before this copy can replace the source.
            }
            copied = true;
          } catch {
            // A missing or damaged checkpoint can be replaced only from the authoritative old blocks.
            signal?.throwIfAborted();
          }
        }
        if (!copied) {
          const object = await putVerified(objects, file, embedded(store, file, signal), signal);
          await store.transaction([
            {
              sql: `INSERT INTO grids_file_objects(sha256, object_id, size) VALUES (?,?,?)
                ON CONFLICT(sha256) DO UPDATE SET object_id=excluded.object_id, size=excluded.size
                WHERE object_id=?`,
              params: [file.sha256, object, file.size, typeof id === "string" ? id : null],
            },
          ]);
        }
        after = file.sha256;
        await heartbeat?.();
      }
    }
    signal?.throwIfAborted();
    await store.transaction([
      // A duplicate key aborts the switch if a stale opener is installing the old triggers, or if a file
      // appeared during the copy. Never leave layout 4 with an unfinished layout 3 installation.
      {
        sql: `INSERT INTO grids_meta(key,value) SELECT 'files','incomplete'
        WHERE EXISTS (SELECT 1 FROM grids_meta WHERE key='file_install') OR EXISTS (
        SELECT 1 FROM grids_files f WHERE NOT EXISTS (SELECT 1 FROM grids_file_objects o WHERE o.sha256=f.sha256 AND o.size=f.size))`,
      },
      { sql: "DELETE FROM grids_file_objects WHERE NOT EXISTS (SELECT 1 FROM grids_files f WHERE f.sha256=grids_file_objects.sha256)" },
      // A partial upload without a published header cannot have a record or a valid attachment claim.
      { sql: "DELETE FROM grids_file_uploads" },
      { sql: "DROP TRIGGER grids_files_insert" },
      { sql: "DROP TRIGGER grids_files_cleanup" },
      { sql: "DROP TABLE grids_file_chunks" },
      ...objectGuards.map((sql) => ({ sql })),
      { sql: "UPDATE grids_meta SET value='4' WHERE key='files'" },
    ]);
  } catch (error) {
    signal?.throwIfAborted();
    if ((await layout(store)) === "4") return;
    if (error instanceof GridsDbError && error.code === "file_incomplete") throw error;
    throw new GridsDbError("Attachment migration stopped before switching storage. Retry when the store is available.", "unavailable");
  }
}

/** Only an unpublished, trusted SQLite snapshot may be converted back to a portable file. */
export async function embedFiles(db: Database, objects: FileObjects, signal?: AbortSignal, heartbeat?: () => Promise<void>) {
  signal?.throwIfAborted();
  const version = db.query<{ value: string }, []>("SELECT value FROM grids_meta WHERE key='files'").get()?.value;
  if (version !== "4") {
    // An export taken during an incomplete copy must not include checkpoints from another installation.
    db.run("DROP TABLE IF EXISTS grids_file_objects");
    return;
  }
  db.run(archivePayload);
  const write = db.query("INSERT INTO grids_file_chunks(sha256,n,data) VALUES(?,?,?)");
  const headers = db.query<Record<string, unknown>, [string]>(`SELECT f.sha256,f.size,f.chunks,o.object_id
    FROM grids_files f LEFT JOIN grids_file_objects o ON o.sha256=f.sha256 AND o.size=f.size
    WHERE f.sha256>? ORDER BY f.sha256 LIMIT 100`);
  let after = "";
  for (;;) {
    const page = headers.all(after);
    if (!page.length) break;
    for (const row of page) {
      const file = header(row);
      if (typeof row.object_id !== "string") throw incompleteFile();
      let n = 0;
      for await (const part of verifiedBlocks(objects, row.object_id, file, signal)) write.run(file.sha256, n++, part);
      if (n !== file.chunks) throw incompleteFile();
      after = file.sha256;
      await heartbeat?.();
    }
  }
  db.transaction(() => {
    db.run("DELETE FROM grids_file_uploads");
    db.run("DROP TRIGGER grids_files_insert");
    db.run("DROP TRIGGER grids_files_cleanup");
    db.run("DROP TRIGGER IF EXISTS grids_object_layout");
    db.run("DROP TABLE grids_file_objects");
    for (const sql of archiveGuards) db.run(sql);
    db.run("UPDATE grids_meta SET value='3' WHERE key='files'");
  })();
}
