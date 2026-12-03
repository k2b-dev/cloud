import { createHash } from "node:crypto";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { app } from "../config";
import type { GridsBase } from "../engine/base";
import type { BaseStore } from "../engine/store";
import { GridsDbError } from "../engine/store";
import type { BaseCaller } from "./access";
import { openBase } from "./bases";
import { actorIdOf } from "./people";

/**
 * Files of Grids v2 live in the base itself (decided 03.12.), so an export, a restore and the base's quota take them
 * along. rsql passes only scalar parameters and takes at most 1 MiB per request (`MaxSQLRequestBytes`) and answers at
 * most 4 MiB (`MaxSQLResultBytes`), so the bytes travel as hex in blocks of `FILE_CHUNK`: hex doubles them, and one
 * block stays well inside one request and one answer. A file is stored once per base by its sha256; the record's
 * file field holds the reference `file:<sha256>:<name>`, so the same bytes under two names are one file.
 *
 * Writing a file needs Write on the base, reading one needs Read and goes through the record that names it: a file
 * no record of the caller's base points to cannot be read by its hash.
 */

/** Bytes per stored block: 384 KiB become 768 KiB of hex, inside rsql's 1 MiB request. */
export const FILE_CHUNK = 384 * 1024;
const REF = /^file:([0-9a-f]{64}):(.+)$/;
const NAME_MAX = 200;
/** What the browser may say about a file's type; anything else is stored as plain bytes. */
const TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

export type V2File = { ref: string; name: string; type: string; size: number };
export type V2FileRead = V2File & { stream: () => ReadableStream<Uint8Array> };

// UNTIL GR'S ENGINE DDL LANDS (grids_files, grids_file_chunks with the lock on finalised records): the tables are made
// here when missing. Remove this block and its call once the engine creates them with every base.
const fileTables = [
  {
    sql: "CREATE TABLE IF NOT EXISTS grids_files (sha256 TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL) STRICT",
  },
  {
    sql: "CREATE TABLE IF NOT EXISTS grids_file_chunks (sha256 TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (sha256, n)) STRICT, WITHOUT ROWID",
  },
];
// END UNTIL

/** A file's name as the record keeps it: no path, no control characters, at most 200 characters. */
export const cleanFileName = (name: string) =>
  [
    ...(name.split(/[\\/]/).pop() ?? "")
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, NAME_MAX)
    .join("");

const fileField = (base: GridsBase, table: string, field: string) =>
  base.schema.tables.find((t) => t.name === table)?.fields.find((f) => f.name === field && f.type === "file");

const unavailable = (error: unknown): Result<never> => {
  if (!(error instanceof GridsDbError)) throw error;
  // UNTIL GR'S ENGINE DDL LANDS: a base that never stored a file has no file tables yet
  if (/no such table: grids_file/.test(error.message)) return fail(err.notFound("File"));
  if (error.code === "quota_exceeded" || /quota/i.test(error.message))
    return fail({ code: "BASE_FULL", message: "The base has no room for this file.", status: 413 });
  return fail(err.unavailable("The base cannot store or read files right now."));
};

/** The largest file the installation takes, from the admin setting `grids.max_file_size_mb`. */
export const maxFileBytes = async () => Number(await app.settings.get("grids.max_file_size_mb")) * 1024 * 1024;

/**
 * Stores a file for a file field of `table` and answers its reference, which a record write then sets. The blocks are
 * written first, each in a transaction of its own, the file's row last and only when every block is there: a file row
 * always has all its blocks. An upload cut off in between leaves blocks without a row, which a later upload of the
 * same bytes completes.
 */
export async function uploadFile(
  baseId: string,
  input: { table: string; field: string; name: string; type: string; bytes: Uint8Array },
  caller: BaseCaller,
): Promise<Result<V2File>> {
  const name = cleanFileName(input.name);
  if (!name) return fail(err.badInput("A file needs a name."));
  const limit = await maxFileBytes();
  if (input.bytes.byteLength > limit)
    return fail({ code: "FILE_TOO_LARGE", message: `A file has at most ${Math.round(limit / 1024 / 1024)} MB.`, status: 413 });
  const opened = await openBase(baseId, caller, "write");
  if (!opened.ok) return opened;
  return storeFile(opened.data, { ...input, name }, actorIdOf(caller.accessSubject));
}

/** Stores a file in an open base, for a caller already checked (`uploadFile`, tests). */
export async function storeFile(
  base: GridsBase,
  input: { table: string; field: string; name: string; type: string; bytes: Uint8Array },
  actor: string,
): Promise<Result<V2File>> {
  if (!fileField(base, input.table, input.field)) return fail(err.notFound("File field"));
  const name = cleanFileName(input.name);
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const type = TYPE.test(input.type) ? input.type.toLowerCase() : "application/octet-stream";
  const file = { ref: `file:${sha256}:${name}`, name, type, size: input.bytes.byteLength };
  try {
    await base.store.transaction(fileTables);
    const [known] = await base.store.query("SELECT 1 AS known FROM grids_files WHERE sha256 = ?", [sha256]);
    if (known) return ok(file);
    const chunks = Math.max(1, Math.ceil(input.bytes.byteLength / FILE_CHUNK));
    for (let n = 0; n < chunks; n++) await writeChunk(base.store, sha256, n, input.bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK));
    await base.store.transaction([
      {
        sql: `INSERT INTO grids_files (sha256, type, size, chunks, created_at, created_by)
          SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM grids_file_chunks WHERE sha256 = ?) = ?
          ON CONFLICT (sha256) DO NOTHING`,
        params: [sha256, type, input.bytes.byteLength, chunks, new Date().toISOString(), actor, sha256, chunks],
      },
    ]);
    return ok(file);
  } catch (error) {
    return unavailable(error);
  }
}

const writeChunk = (store: BaseStore, sha256: string, n: number, bytes: Uint8Array) =>
  store.transaction([
    {
      sql: "INSERT INTO grids_file_chunks (sha256, n, data) VALUES (?, ?, unhex(?)) ON CONFLICT (sha256, n) DO NOTHING",
      params: [sha256, n, Buffer.from(bytes).toString("hex")],
    },
  ]);

/**
 * The file a record's file field names, for a caller who may read the base: its name, type and size, and its bytes as
 * a stream that reads one block per request while the answer is sent.
 */
export async function readFile(
  baseId: string,
  input: { table: string; record: string; field: string },
  caller: BaseCaller,
): Promise<Result<V2FileRead>> {
  if (!/^[1-9][0-9]{0,15}$/.test(input.record)) return fail(err.notFound("Record"));
  const opened = await openBase(baseId, caller, "read");
  if (!opened.ok) return opened;
  return fileOfRecord(opened.data, input);
}

/** The file a record's field names in an open base, for a caller already checked (`readFile`, tests). */
export async function fileOfRecord(base: GridsBase, input: { table: string; record: string; field: string }): Promise<Result<V2FileRead>> {
  if (!fileField(base, input.table, input.field)) return fail(err.notFound("File field"));
  try {
    const row = await base.get(input.table, Number(input.record));
    const parts = typeof row?.[input.field] === "string" ? REF.exec(row[input.field] as string) : null;
    if (!parts) return fail(err.notFound("File"));
    const [, sha256 = "", name = ""] = parts;
    const [stored] = await base.store.query("SELECT type, size, chunks FROM grids_files WHERE sha256 = ?", [sha256]);
    if (!stored) return fail(err.notFound("File"));
    const chunks = Number(stored.chunks);
    let n = 0;
    return ok({
      ref: parts[0],
      name,
      type: String(stored.type),
      size: Number(stored.size),
      stream: () =>
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (n >= chunks) return controller.close();
            const [block] = await base.store.query("SELECT hex(data) AS data FROM grids_file_chunks WHERE sha256 = ? AND n = ?", [
              sha256,
              n,
            ]);
            n++;
            if (!block) return controller.error(new Error("a block of the file is missing"));
            controller.enqueue(new Uint8Array(Buffer.from(String(block.data), "hex")));
          },
        }),
    });
  } catch (error) {
    return unavailable(error);
  }
}
