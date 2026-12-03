import { createHash } from "node:crypto";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { app } from "../config";
import type { GridsBase, Row } from "../engine/base";
import { FILE_CHUNK } from "../engine/files";
import type { Table } from "../engine/model";
import { GridsDbError } from "../engine/store";
import type { BaseCaller } from "./access";
import { openBase } from "./bases";
import { actorIdOf } from "./people";

/**
 * Files of Grids v2 live in the base itself (decided 03.12.), so an export, a restore and the base's quota take them
 * along. The engine owns their tables and writes (`engine/files.ts`: blocks of `FILE_CHUNK` staged first, the file's
 * header published only when every block is there, both inside the base's restore and schema fences); this service
 * owns who may write and read, the limit, names and types, and the HTTP answers. A file is stored once per base by its
 * sha256; a record's file field holds the reference `file:<sha256>:<name>`, so the same bytes under two names are one
 * stored file.
 *
 * Writing a file needs Write on the base, checked before a byte of it is read; reading one needs Read and goes through
 * the record that names it: a file no record of the caller's base points to cannot be read by its hash.
 */

export { FILE_CHUNK };
const REF = /^file:([0-9a-f]{64}):(.+)$/;
const NAME_MAX = 200;
/** What the browser may say about a file's type (at most 129 characters); anything else is stored as plain bytes. */
const TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

export type V2File = { ref: string; name: string; type: string; size: number };
export type V2FileRead = V2File & { stream: () => ReadableStream<Uint8Array> };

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

const fileFieldOf = (table: Table | undefined, field: string) => table?.fields.find((f) => f.name === field && f.type === "file");
const tableOf = (base: GridsBase, table: string) => base.schema.tables.find((t) => t.name === table);
const incomplete: ServiceError = { code: "FILE_INCOMPLETE", message: "The file did not arrive completely. Try again.", status: 409 };

/** Engine refusals of a file's write or read as answers; what a person can do something about is not a 503. */
function refused(error: unknown): Result<never> {
  if (!(error instanceof GridsDbError)) throw error;
  switch (error.code) {
    case "file":
      return fail(err.badInput("The file cannot be stored like this."));
    case "file_incomplete":
      return fail(incomplete);
    case "file_locked":
      return fail({ code: "FILE_LOCKED", message: "The file belongs to a finalised record.", status: 409 });
    case "restoring":
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    case "schema_changed":
      return fail({ code: "SCHEMA_CHANGED", message: "The table's fields changed meanwhile. Reload and try again.", status: 409 });
    default:
      if (/quota/i.test(error.message)) return fail({ code: "BASE_FULL", message: "The base has no room for this file.", status: 413 });
      return fail(err.unavailable("The base cannot store or read files right now."));
  }
}

/** The largest file the installation takes, from the admin setting `grids.max_file_size_mb`. */
export const maxFileBytes = async () => Number(await app.settings.get("grids.max_file_size_mb")) * 1024 * 1024;

/** A file larger than the installation takes, before the base sees a byte of it. */
const tooLarge = (limit: number): ServiceError => ({
  code: "FILE_TOO_LARGE",
  message: `A file has at most ${Math.round(limit / 1024 / 1024)} MB.`,
  status: 413,
});

/**
 * Reads an upload's body as it arrives: at most `limit` bytes, hashed on the way. A body that grows past the limit is
 * cancelled at once, so a large upload costs no more than the limit.
 */
export async function readUpload(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Result<{ bytes: Uint8Array; sha256: string }>> {
  const hash = createHash("sha256");
  const parts: Uint8Array[] = [];
  let size = 0;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return fail(tooLarge(limit));
      }
      hash.update(value);
      parts.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return ok({ bytes, sha256: hash.digest("hex") });
}

/**
 * Stores a file for a file field: Write and the field are checked before the body is read, then the body is read up to
 * the installation's limit, then stored.
 */
export async function uploadFile(
  baseId: string,
  input: { table: string; field: string; name: string; type: string; body: ReadableStream<Uint8Array> | null },
  caller: BaseCaller,
): Promise<Result<V2File>> {
  if (!cleanFileName(input.name)) return fail(err.badInput("A file needs a name."));
  const opened = await openBase(baseId, caller, "write");
  if (!opened.ok) return opened;
  if (!fileFieldOf(tableOf(opened.data, input.table), input.field)) return fail(err.notFound("File field"));
  const read = await readUpload(input.body, await maxFileBytes());
  if (!read.ok) return read;
  return storeFile(opened.data, { ...input, ...read.data }, actorIdOf(caller.actor));
}

/**
 * Stores a file in an open base for a caller already checked (`uploadFile`, tests) and answers its reference, which a
 * record write then sets. A file the base has is not stored again; its stored type and size answer. The blocks go
 * first, each in a write of its own, then the header: an upload cut off in between leaves blocks without a header,
 * which are no file, and the same bytes complete them later.
 */
export async function storeFile(
  base: GridsBase,
  input: { table: string; field: string; name: string; type: string; bytes: Uint8Array; sha256?: string },
  actor: string,
): Promise<Result<V2File>> {
  if (!fileFieldOf(tableOf(base, input.table), input.field)) return fail(err.notFound("File field"));
  const name = cleanFileName(input.name);
  if (!name) return fail(err.badInput("A file needs a name."));
  const sha256 = input.sha256 ?? createHash("sha256").update(input.bytes).digest("hex");
  const type = TYPE.test(input.type) ? input.type.toLowerCase() : "application/octet-stream";
  const stored = async () => {
    const [header] = await base.store.query("SELECT type, size FROM grids_files WHERE sha256 = ?", [sha256]);
    return header ? { ref: `file:${sha256}:${name}`, name, type: String(header.type), size: Number(header.size) } : undefined;
  };
  try {
    const known = await stored();
    if (known) return ok(known);
    const chunks = Math.max(1, Math.ceil(input.bytes.byteLength / FILE_CHUNK));
    for (let n = 0; n < chunks; n++)
      await base.stageFileChunk({ id: actor }, { sha256, n, bytes: input.bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK) });
    try {
      await base.publishFile({ id: actor }, { sha256, name, type, size: input.bytes.byteLength, chunks });
    } catch (error) {
      // the same bytes published meanwhile by another upload are the same file
      if (!(error instanceof GridsDbError && error.code === "file_immutable")) throw error;
    }
    // only a published header is a file: a reference is never answered without one
    const published = await stored();
    return published ? ok(published) : fail(incomplete);
  } catch (error) {
    return refused(error);
  }
}

/**
 * The file references a record write sets must name files the base has, each in a file field: a write sets no file
 * it did not upload to this base. One read of the base, and only when the write sets a file.
 */
export async function checkFileRefs(base: GridsBase, table: Table, values: Row): Promise<Result<void>> {
  const refs = table.fields.flatMap((field) => {
    const value = values[field.name];
    return field.type === "file" && value !== null && value !== undefined ? [{ field: field.name, value }] : [];
  });
  if (!refs.length) return ok();
  const hashes: string[] = [];
  for (const { field, value } of refs) {
    const parts = typeof value === "string" ? REF.exec(value) : null;
    if (!parts || cleanFileName(parts[2] ?? "") !== parts[2])
      return fail({ code: "FILE", message: `${field} holds no file reference of this base.`, status: 400 });
    hashes.push(parts[1]!);
  }
  try {
    const found = await base.store.query(`SELECT sha256 FROM grids_files WHERE sha256 IN (${hashes.map(() => "?").join(", ")})`, hashes);
    const known = new Set(found.map((row) => String(row.sha256)));
    const missing = refs.find((_, index) => !known.has(hashes[index]!));
    return missing ? fail({ code: "FILE_MISSING", message: `${missing.field} names a file this base does not have.`, status: 400 }) : ok();
  } catch (error) {
    return refused(error);
  }
}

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
  if (!fileFieldOf(tableOf(base, input.table), input.field)) return fail(err.notFound("File field"));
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
            // a missing block ends the download visibly, never with a shorter file that looks whole
            if (!block) return controller.error(new Error("a block of the file is missing"));
            controller.enqueue(new Uint8Array(Buffer.from(String(block.data), "hex")));
          },
        }),
    });
  } catch (error) {
    return refused(error);
  }
}
