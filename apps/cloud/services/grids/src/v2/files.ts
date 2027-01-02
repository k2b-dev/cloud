import { createHash } from "node:crypto";
import { createRedis } from "@k2b/cloud";
import type { RequestAuthority } from "@k2b/cloud/server";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { RedisClient } from "bun";
import { app } from "../config";
import type { GridsBase, Row } from "../engine/base";
import { verifiedBlocks } from "../engine/file-objects";
import { FILE_CHUNK } from "../engine/files";
import type { Table } from "../engine/model";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, baseCaller, requireBase } from "./access";
import { openBase, openEngine } from "./bases";
import { actorIdOf } from "./people";

/**
 * Each installed base keeps references, metadata, claims and locks. Its private S3 objects are shared by its own
 * retained generations. A reference is still file:<sha256>:<name>, so renaming a file never copies its contents.
 * Portable SQLite exports carry verified bytes and can be imported without access to the source installation.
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
/** Blocks under the file's hash that are not its bytes: never published, and taken away so the next upload stores it. */
const conflict: ServiceError = {
  code: "FILE_CONFLICT",
  message: "The file's blocks in the base do not match the file. Upload it again.",
  status: 409,
};
const nameless: ServiceError = { code: "FILE_NAME", message: "A file needs a name.", status: 400 };
/** The same bytes were uploaded or cleaned up at the same time, again and again: the person tries once more. */
const changed: ServiceError = { code: "FILE_CHANGED", message: "The file changed while it was stored. Try again.", status: 409 };
/** How often an upload starts again when its blocks changed before the publish (`file_changed`). */
const UPLOAD_ATTEMPTS = 3;

/** Engine refusals of a file's write or read as answers; what a person can do something about is not a 503. */
function refused(error: unknown): Result<never> {
  if (!(error instanceof GridsDbError)) throw error;
  switch (error.code) {
    case "file":
      return fail(err.badInput("The file cannot be stored like this."));
    case "file_incomplete":
      return fail(incomplete);
    case "file_conflict":
      return fail(conflict);
    case "file_changed":
      return fail(changed);
    case "file_budget":
      return fail({ code: "FILE_BUDGET", message: "The base takes no more files right now.", status: 413 });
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
  signal?: AbortSignal,
): Promise<Result<{ bytes: Uint8Array; sha256: string }>> {
  signal?.throwIfAborted();
  const hash = createHash("sha256");
  const parts: Uint8Array[] = [];
  let size = 0;
  if (body) {
    const reader = body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      signal?.throwIfAborted();
      for (;;) {
        // a body the sender broke off ends the upload as such, never as a server error
        const next = await reader.read().catch(() => undefined);
        signal?.throwIfAborted();
        if (!next) return fail({ code: "UPLOAD_ABORTED", message: "The upload was broken off.", status: 400 });
        const { done, value } = next;
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel();
          return fail(tooLarge(limit));
        }
        hash.update(value);
        parts.push(value);
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
      reader.releaseLock();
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
  claims?: UploadClaims,
): Promise<Result<V2File>> {
  const opened = await openBase(baseId, caller, "write");
  if (!opened.ok) return opened;
  if (!cleanFileName(input.name)) return fail(nameless);
  if (!fileFieldOf(tableOf(opened.data, input.table), input.field)) return fail(err.notFound("File field"));
  const maxBytes = await maxFileBytes();
  const read = await readUpload(input.body, maxBytes);
  if (!read.ok) return read;
  if (!("authority" in caller)) return fail(err.notFound("Base"));
  const current = await requireBase(baseId, baseCaller(caller.authority), "write");
  if (!current) return fail(err.notFound("Base"));
  if (!current.id) return fail(err.forbidden("This needs Write."));
  return storeUploadedFile(current.id, opened.data, { ...input, ...read.data, maxBytes }, caller, claims);
}

/** Already authorized and fully received: store the bytes, then grant the normal record-write claim. */
export async function storeUploadedFile(
  baseId: string,
  base: GridsBase,
  input: Parameters<typeof storeFile>[1],
  caller: BaseCaller,
  claims?: UploadClaims,
): Promise<Result<V2File>> {
  const actor = actorIdOf(caller.actor);
  const stored = await storeFile(base, input, actor);
  if (!stored.ok) return stored;
  input.signal?.throwIfAborted();
  // the claim that lets this person set this file in this table's field
  const granted = await (claims ?? valkeyClaims)
    .grant(claimKey({ baseId, actor, table: input.table, field: input.field, sha256: stored.data.ref.split(":")[1]! }), CLAIM_SECONDS)
    .then(() => true)
    .catch(() => false);
  return granted ? stored : fail(err.unavailable("The file was stored but cannot be set right now. Try again."));
}

/**
 * Store for an already authorised caller. A retry of identical content claims the existing file. Only a
 * verified, published object can give a draft a reference, even if a concurrent uploader completed it.
 */
export async function storeFile(
  base: GridsBase,
  input: {
    table: string;
    field: string;
    name: string;
    type: string;
    bytes: Uint8Array;
    sha256?: string;
    /** The installation's limit, which the engine holds every block to. */
    maxBytes: number;
    signal?: AbortSignal;
  },
  actor: string,
): Promise<Result<V2File>> {
  input.signal?.throwIfAborted();
  if (!fileFieldOf(tableOf(base, input.table), input.field)) return fail(err.notFound("File field"));
  const name = cleanFileName(input.name);
  if (!name) return fail(nameless);
  const sha256 = input.sha256 ?? createHash("sha256").update(input.bytes).digest("hex");
  const type = TYPE.test(input.type) ? input.type.toLowerCase() : "application/octet-stream";
  const stored = async (recheck = false) => {
    input.signal?.throwIfAborted();
    const header = await base.readFile(sha256);
    if (recheck && header?.objectId && base.store.objects) {
      // A receipt for an inaccessible or damaged object must not invite the caller to discard its original.
      for await (const _ of verifiedBlocks(base.store.objects, header.objectId, header, input.signal)) {
        // The last block certifies the complete content.
      }
    }
    return header ? { ref: `file:${sha256}:${name}`, name, type: header.type, size: header.size } : undefined;
  };
  /** The bytes are in the base already: claimed for this upload's save window, they are this upload's file. */
  const reused = async () => {
    const known = await stored(true);
    return known && (await base.claimFile({ id: actor }, sha256)) ? known : undefined;
  };
  try {
    // the same bytes in the base are one file (the caller may write the base, so it may read its files)
    const known = await reused();
    if (known) return ok(known);
    const chunks = Math.max(1, Math.ceil(input.bytes.byteLength / FILE_CHUNK));
    // a cleanup or another upload of the same bytes between the blocks and the publish changes the upload's marker: the
    // engine then refuses the publish (`file_changed`), and the upload starts again, a bounded number of times
    for (let attempt = 0; attempt < UPLOAD_ATTEMPTS; attempt++) {
      try {
        await base.stageFile({ id: actor }, { sha256, bytes: input.bytes, maxBytes: input.maxBytes, signal: input.signal });
      } catch (error) {
        if (!(error instanceof GridsDbError)) throw error;
        // another upload published the same bytes while these blocks were staged: the file is there, claimed for this one
        if (error.code === "file_immutable") {
          const there = await reused();
          if (there) return ok(there);
          continue;
        }
        if (error.code !== "file_conflict") throw error;
        await discard(base, actor, sha256, chunks);
        return fail(conflict);
      }
      // Publication is tied to this proof, even if a concurrent retry replaces the staged content.
      input.signal?.throwIfAborted();
      const marker = await base.readFileUpload(sha256);
      if (!marker) continue;
      // An object marker already certifies a complete read-back. Embedded archives stage one block at a time.
      const staged = base.store.objects ? "match" : await stagedMatch(base, sha256, chunks, input.signal);
      if (staged === "missing") continue;
      if (staged === "wrong") {
        await discard(base, actor, sha256, chunks);
        return fail(conflict);
      }
      try {
        input.signal?.throwIfAborted();
        await base.publishFile({ id: actor }, { sha256, type, size: input.bytes.byteLength, chunks, uploadId: marker.uploadId });
      } catch (error) {
        if (!(error instanceof GridsDbError)) throw error;
        if (error.code === "file_changed") continue;
        // the same bytes published meanwhile, or this publish committed and its answer was lost: the file is there
        if (error.code !== "file_immutable") throw error;
        const there = await reused();
        if (there) return ok(there);
        continue;
      }
      // only a published header is a file: a reference is never answered without one
      const published = await stored();
      return published ? ok(published) : fail(incomplete);
    }
    return fail(changed);
  } catch (error) {
    return refused(error);
  }
}

/** Whether the blocks staged under a hash are the bytes of that hash, read back one block per request. */
async function stagedMatch(base: GridsBase, sha256: string, chunks: number, signal?: AbortSignal): Promise<"match" | "missing" | "wrong"> {
  const hash = createHash("sha256");
  for (let n = 0; n < chunks; n++) {
    signal?.throwIfAborted();
    const block = await base.readStagedFileChunk(sha256, n);
    // a cleanup took blocks away meanwhile: the upload stages them again
    if (!block) return "missing";
    hash.update(block);
  }
  return hash.digest("hex") === sha256 ? "match" : "wrong";
}

/** Takes the unpublished blocks of a hash away, in the engine's bounded batches (a published file is never touched). */
async function discard(base: GridsBase, actor: string, sha256: string, chunks: number) {
  for (let round = 0; round <= chunks; round++) if (!(await base.discardFileChunks({ id: actor }, { sha256 }))) return;
}

/**
 * Who may set which file: an upload leaves a claim for its person, base, table, field and file, which the record write
 * that sets the file redeems. A claim lives a working day (`CLAIM_SECONDS`): an upload belongs to the draft it was
 * made for, and a later save uploads again. Kept in Valkey, which holds the platform's short-lived state.
 */
export type UploadClaims = {
  grant(key: string, seconds: number): Promise<void>;
  held(keys: readonly string[]): Promise<boolean[]>;
  redeem(keys: readonly string[]): Promise<void>;
};
const CLAIM_SECONDS = 24 * 60 * 60;
const claimKey = (input: { baseId: string; actor: string; table: string; field: string; sha256: string }) =>
  `grids:v2:upload:${input.baseId}:${input.actor}:${input.table}:${input.field}:${input.sha256}`;

let valkey: RedisClient | undefined;
const connected = async () => {
  valkey ??= createRedis({ enableOfflineQueue: false });
  if (!valkey.connected) await valkey.connect();
  return valkey;
};
/** The claims in Valkey; a claim that cannot be read is no claim (a write without one is refused, never let through). */
export const valkeyClaims: UploadClaims = {
  grant: async (key, seconds) => {
    await (await connected()).send("SET", [key, "1", "EX", String(seconds)]);
  },
  held: async (keys) => {
    const values = (await (await connected()).send("MGET", [...keys])) as (string | null)[];
    return keys.map((_, index) => values[index] === "1");
  },
  redeem: async (keys) => {
    await (await connected()).send("DEL", [...keys]);
  },
};

/**
 * The file references a record write sets: each names a file of this base, in a file field, and its origin is bound —
 * the file was uploaded by this person for this table and field (a claim the write redeems), or the same reference
 * stood in this record and field before. A known hash alone sets no file. Answers the claims to redeem once the write
 * committed; one read of the base and one of Valkey, and only when the write sets a file.
 */
export async function checkFileRefs(
  base: GridsBase,
  table: Table,
  values: Row,
  ctx: {
    baseId: string;
    actor: string;
    /** Every identity whose uploads this actor may set, read only when the actor uploaded nothing itself. */
    own?: () => Promise<string[]>;
    current?: () => Promise<Row | null>;
    claims?: UploadClaims;
  },
): Promise<Result<string[]>> {
  const refs = table.fields.flatMap((field) => {
    const value = values[field.name];
    return field.type === "file" && value !== null && value !== undefined ? [{ field: field.name, value }] : [];
  });
  if (!refs.length) return ok([]);
  const parsed: { field: string; ref: string; sha256: string }[] = [];
  for (const { field, value } of refs) {
    const parts = typeof value === "string" ? REF.exec(value) : null;
    if (!parts || cleanFileName(parts[2] ?? "") !== parts[2])
      return fail({ code: "FILE", message: `${field} holds no file reference of this base.`, status: 400 });
    parsed.push({ field, ref: parts[0], sha256: parts[1]! });
  }
  try {
    // a reference that stays where it stood needs no claim
    const before = ctx.current ? await ctx.current() : null;
    const fresh = parsed.filter((entry) => before?.[entry.field] !== entry.ref);
    if (!fresh.length) return ok([]);
    // one read per file field the write sets (a table has few)
    const headers = await Promise.all(fresh.map((entry) => base.readFile(entry.sha256)));
    const missing = fresh.find((_, index) => !headers[index]);
    if (missing) return fail({ code: "FILE_MISSING", message: `${missing.field} names a file this base does not have.`, status: 400 });
    const claims = ctx.claims ?? valkeyClaims;
    const keysOf = (entries: typeof fresh, actor: string) =>
      entries.map((entry) => claimKey({ baseId: ctx.baseId, actor, table: table.name, field: entry.field, sha256: entry.sha256 }));
    const heldOf = (keys: string[]) => claims.held(keys).catch(() => keys.map(() => false));
    const keys = keysOf(fresh, ctx.actor);
    const held = await heldOf(keys);
    const redeemed = keys.filter((_, index) => held[index]);
    let unclaimed = fresh.filter((_, index) => !held[index]);
    if (unclaimed.length && ctx.own) {
      // A person sets in the browser what their program uploaded, and the other way round. A field uses up one upload:
      // the same bytes from a second sign-in wait for another record.
      const others = (await ctx.own()).filter((id) => id !== ctx.actor);
      const theirs = unclaimed.map((entry) => others.flatMap((id) => keysOf([entry], id)));
      const wanted = theirs.flat();
      const answers = wanted.length ? await heldOf(wanted) : [];
      const found = new Set(wanted.filter((_, index) => answers[index]));
      const used = theirs.map((candidates) => candidates.find((key) => found.has(key)));
      redeemed.push(...used.filter((key) => key !== undefined));
      unclaimed = unclaimed.filter((_, index) => used[index] === undefined);
    }
    if (unclaimed[0])
      return fail({ code: "FILE_UNCLAIMED", message: `${unclaimed[0].field} names a file that was not uploaded for it.`, status: 403 });
    return ok(redeemed);
  } catch (error) {
    return refused(error);
  }
}

/** After the write committed: its claims are used up (best effort; they also expire). */
export const redeemFileClaims = (keys: readonly string[], claims: UploadClaims = valkeyClaims) =>
  keys.length ? claims.redeem(keys).catch(() => undefined) : Promise.resolve();

/**
 * The file a record's file field names, for a caller who may read the base: its name, type and size, and its bytes as
 * a stream with bounded permission checks and a verified final block.
 */
export async function readFile(
  baseId: string,
  input: { table: string; record: string; field: string },
  caller: BaseCaller,
): Promise<Result<V2FileRead>> {
  if (!/^[1-9][0-9]{0,15}$/.test(input.record)) return fail(err.notFound("Record"));
  if (!("authority" in caller)) return fail(err.notFound("Base"));
  const authority = structuredClone(caller.authority);
  const admitted = await requireBase(baseId, caller, "read");
  if (!admitted?.id) return fail(err.notFound("Base"));
  const opened = await openEngine(admitted.id);
  if (!opened.ok) return opened;
  return fileOfRecord(opened.data, input, { baseId: admitted.id, authority });
}

/** The file a record's field names in an open base, with fresh Read for each block. The in-memory preview has no directory. */
export async function fileOfRecord(
  base: GridsBase,
  input: { table: string; record: string; field: string },
  request?: { baseId: string; authority: RequestAuthority },
): Promise<Result<V2FileRead>> {
  if (!fileFieldOf(tableOf(base, input.table), input.field)) return fail(err.notFound("File field"));
  try {
    const row = await base.get(input.table, Number(input.record));
    const parts = typeof row?.[input.field] === "string" ? REF.exec(row[input.field] as string) : null;
    if (!parts) return fail(err.notFound("File"));
    const [, sha256 = "", name = ""] = parts;
    const stored = await base.readFile(sha256);
    if (!stored) return fail(err.notFound("File"));
    const chunks = stored.chunks;
    return ok({
      ref: parts[0],
      name,
      type: stored.type,
      size: stored.size,
      stream: () => {
        let n = 0;
        const stop = new AbortController();
        const blocks =
          base.store.objects && stored.objectId ? verifiedBlocks(base.store.objects, stored.objectId, stored, stop.signal) : undefined;
        const close = async () => {
          stop.abort();
          await blocks?.return(undefined);
        };
        return new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              try {
                if (request && !(await requireBase(request.baseId, baseCaller(request.authority), "read"))?.id)
                  throw new Error("File access revoked");
                const block = blocks ? (await blocks.next()).value : await base.readFileChunk(sha256, n);
                if (!block) throw new Error("A block of the file is missing");
                controller.enqueue(block);
                if (++n === chunks) {
                  await close();
                  controller.close();
                }
              } catch (error) {
                await close();
                controller.error(error);
              }
            },
            cancel: close,
          },
          { highWaterMark: 0 },
        );
      },
    });
  } catch (error) {
    return refused(error);
  }
}
