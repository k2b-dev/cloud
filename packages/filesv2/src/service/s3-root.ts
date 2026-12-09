import { ObjectWriteError, sql, storage } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import {
  type DirectoryOptions,
  type DirectURL,
  type DownloadOptions,
  FilegateError,
  type ListingOptions,
  type Node,
  type Page,
  type RootInfo,
  type Session,
  type SessionCreated,
  type SessionCreateOptions,
  type SessionLease,
  type SessionLeaseRequest,
  type SessionSegmentPage,
  type Version,
  type WriteOptions,
} from "@k2b/filegate";
import { lockObjects, type S3Objects, scheduleObjectDeletions } from "./s3-objects";
import { abortS3Session, commitS3Session, createS3Session, s3Session, s3SessionLease, s3SessionSegments } from "./s3-sessions";

/** Largest file Files stores: Filegate's default `max_file_size`, which Files promised so far. */
export const S3_MAX_FILE_BYTES = 10 * 1024 ** 3;
const LIST_LIMIT = { default: 100, max: 1000 };
const DOWNLOAD_EXPIRY = { default: 60, max: 900 };

type EntryRow = {
  id: string;
  path: string;
  directory: boolean;
  size: string | number;
  revision_id: string | null;
  modified: Date;
};
type RevisionRow = {
  id: string;
  entry_id: string;
  object_key: string;
  size: string | number;
  sha256: string;
  media_type: string | null;
  created_at: Date;
  pinned: boolean;
  metadata: Record<string, unknown> | null;
};

const fail = (status: number, code: string, message: string) => new FilegateError(status, code, message);
const notFound = () => fail(404, "not_found", "Entry does not exist.");

/** Paths are relative, without empty, `.` or `..` segments; `""` is the root directory. */
export function checkedPath(path: string, allowRoot = true): string {
  if (typeof path !== "string" || (!allowRoot && path === "")) throw fail(400, "invalid_argument", "Invalid path.");
  if (path === "") return path;
  if (!path.isWellFormed() || /\p{Cc}/u.test(path) || path.split("/").some((segment) => !segment || segment === "." || segment === ".."))
    throw fail(400, "invalid_argument", "Invalid path.");
  if (Buffer.byteLength(path) > 4096) throw fail(400, "invalid_argument", "Path is too long.");
  return path;
}
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const nameOf = (path: string) => path.split("/").at(-1) ?? "";
/**
 * The exclusive end of everything below a folder: in the C collation `path/…` sorts before `path0` ("0" follows "/").
 * `path > 'p/' AND path < 'p0'` uses the `(root, path)` index also in a generic plan, where `LIKE $1` cannot. An entry
 * with its subtree is `path >= 'p' AND path < 'p0'` as the index range, filtered to `path = 'p' OR path > 'p/'`: an
 * `OR` around the range would leave only `root` as the index condition.
 */
const subtreeEnd = (path: string) => `${path}0`;
/** Every folder above a path, outermost first. */
const ancestorsOf = (path: string) => {
  const parts = path.split("/");
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
};
/** Timestamps keep millisecond precision, so a listing cursor round-trips through JavaScript exactly. */
const now = () => new Date(Math.floor(Date.now()));

const node = (root: string, row: EntryRow): Node => ({
  root,
  path: row.path,
  id: row.id,
  directory: row.directory,
  size: Number(row.size),
  modified: row.modified.toISOString(),
  mode: "0700",
  uid: 0,
  gid: 0,
  ...(row.revision_id ? { revision: row.revision_id } : {}),
});
const rootNode = (root: string): Node => ({
  root,
  path: "",
  directory: true,
  size: 0,
  modified: new Date(0).toISOString(),
  mode: "0700",
  uid: 0,
  gid: 0,
});

type SortKey = "path" | "size" | "modified";
type Cursor = { key: string | number; path: string };
const encodeCursor = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const decodeCursor = (value: string, sort: SortKey): Cursor => {
  try {
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Cursor;
    const validKey =
      sort === "size"
        ? Number.isSafeInteger(cursor.key) && (cursor.key as number) >= 0
        : typeof cursor.key === "string" && (sort !== "modified" || !Number.isNaN(Date.parse(cursor.key)));
    if (typeof cursor.path !== "string" || !validKey) throw new Error("cursor");
    return cursor;
  } catch {
    throw fail(409, "cursor_invalid", "Listing cursor is invalid.");
  }
};

/**
 * The Filegate root operations Files uses, over Postgres rows and S3 objects. Same paths, nodes, pages and error
 * statuses as Filegate, so the Files service keeps one set of rules for both backends. One root name may serve several
 * Files storages under their own paths: like a Filegate root, `resolve(id)` answers any entry of the root, and the caller
 * checks that the path lies in the storage it authorized.
 */
export class S3RootClient {
  constructor(
    readonly name: string,
    private readonly objects: S3Objects = storage,
  ) {}

  /** S3 has no Unix identity; access is Cloud's grants alone. */
  as(): S3RootClient {
    return this;
  }

  /**
   * Constant cost: Files reads this on ordinary requests, and one name serves every S3 base, so totals would grow with
   * the installation. Usage per base comes from its own path range instead.
   */
  async info(): Promise<RootInfo> {
    return {
      name: this.name,
      stableIds: true,
      managed: true,
      execution: false,
      index: { enabled: false, rebuilding: false, scanned: 0, lastBuilt: null, durationMs: 0 },
      stats: null,
      versioning: { enabled: true, keep: { last: 0, hourly: 0, daily: 0, weekly: 0, monthly: 0 } },
      cooldown: "0s",
      versions: 0,
      versionBytes: 0,
      filesystem: "s3",
      capacity: 0,
      // S3 reports no free space; the per-object budget bounds each write.
      available: Number.MAX_SAFE_INTEGER,
      activeUploads: 0,
      stagingBytes: 0,
    };
  }

  /**
   * Hold every folder above a path until the transaction ends, outermost first. A writer below a folder and a delete
   * (or move) of that folder then run one after the other: without it, a delete that started before a write commits
   * misses the new row, which stays behind without a parent.
   */
  async #lockAncestors(tx: typeof sql, path: string): Promise<void> {
    const ancestors = ancestorsOf(path);
    if (ancestors.length === 0) return;
    const rows = await tx<{ directory: boolean }[]>`
      SELECT directory FROM filesv2.s3_entries
      WHERE root = ${this.name} AND path = ANY(${sql.array(ancestors, "text")}::text[])
      ORDER BY path FOR SHARE`;
    if (rows.some((row) => !row.directory)) throw fail(409, "path_conflict", "Parent is not a directory.");
    if (rows.length !== ancestors.length) throw notFound();
  }

  async #entry(path: string): Promise<EntryRow | undefined> {
    const [row] = await sql<EntryRow[]>`
      SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path}`;
    return row;
  }

  async stat(path: string): Promise<Node> {
    if (checkedPath(path) === "") return rootNode(this.name);
    const row = await this.#entry(path);
    if (!row) throw notFound();
    return node(this.name, row);
  }

  async resolve(id: string): Promise<Node> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw notFound();
    const [row] = await sql<EntryRow[]>`
      SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries WHERE root = ${this.name} AND id = ${id}`;
    if (!row) throw notFound();
    return node(this.name, row);
  }

  async list(path = "", options: ListingOptions = {}): Promise<Page> {
    checkedPath(path);
    if (path !== "") {
      const parent = await this.#entry(path);
      if (!parent) throw notFound();
      if (!parent.directory) throw fail(400, "not_directory", "Entry is not a directory.");
    }
    const limit = options.limit ?? LIST_LIMIT.default;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT.max) throw fail(400, "invalid_argument", "Invalid limit.");
    if (options.sort !== undefined && !["path", "name", "size", "modified"].includes(options.sort))
      throw fail(400, "invalid_argument", "Invalid sort.");
    // Children of one directory share a parent, so name order is path order.
    const sort: SortKey = options.sort === "size" ? "size" : options.sort === "modified" ? "modified" : "path";
    const descending = options.order === "desc";
    const column = sql.unsafe(sort);
    const direction = sql.unsafe(descending ? "DESC" : "ASC");
    const cursor = options.after === undefined ? undefined : decodeCursor(options.after, sort);
    const key = cursor && (sort === "modified" ? new Date(cursor.key) : cursor.key);
    const after = !cursor
      ? sql``
      : sort === "path"
        ? descending
          ? sql`AND path < ${cursor.path}`
          : sql`AND path > ${cursor.path}`
        : descending
          ? sql`AND (${column}, path) < (${key}, ${cursor.path})`
          : sql`AND (${column}, path) > (${key}, ${cursor.path})`;
    const type = options.type === "files" ? sql`AND NOT directory` : options.type === "directories" ? sql`AND directory` : sql``;
    const rows = await sql<EntryRow[]>`
      SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries
      WHERE root = ${this.name} AND parent = ${path} ${type} ${after}
      ORDER BY ${column} ${direction}${sort === "path" ? sql`` : sql`, path ${direction}`}
      LIMIT ${limit + 1}`;
    const items = rows.slice(0, limit).map((row) => node(this.name, row));
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      items,
      ...(last
        ? {
            next: encodeCursor({
              key: sort === "size" ? Number(last.size) : sort === "modified" ? last.modified.toISOString() : last.path,
              path: last.path,
            }),
          }
        : {}),
    };
  }

  async #current(path: string): Promise<{ entry: EntryRow; revision: RevisionRow }> {
    checkedPath(path, false);
    const [row] = await sql<(EntryRow & { revision: RevisionRow | null })[]>`
      SELECT e.id, e.path, e.directory, e.size, e.revision_id, e.modified, to_jsonb(r) AS revision
      FROM filesv2.s3_entries e LEFT JOIN filesv2.s3_revisions r ON r.id = e.revision_id
      WHERE e.root = ${this.name} AND e.path = ${path}`;
    if (!row) throw notFound();
    if (row.directory || !row.revision) throw fail(400, "not_file", "Entry is not a file.");
    const { revision, ...entry } = row;
    return { entry, revision: { ...revision, created_at: new Date(revision.created_at) } };
  }

  /**
   * The current bytes as a streamed response, with the revision as ETag. The content type is what the uploader sent:
   * like Filegate's raw content, this is for the backend, which serves it to browsers only with its own download headers.
   */
  async contentRaw(path: string, signal?: AbortSignal): Promise<Response> {
    const { revision } = await this.#current(path);
    const body = this.objects.file(revision.object_key).stream({ maxBytes: Math.max(1, Number(revision.size)), signal });
    return new Response(body, {
      headers: {
        "content-type": revision.media_type ?? "application/octet-stream",
        "content-length": String(revision.size),
        etag: `"${revision.id}"`,
      },
    });
  }

  /** A signed S3 GET for the current bytes; like a Filegate lease, it expires and names the file. */
  async directDownload(path: string, options: DownloadOptions = {}): Promise<DirectURL> {
    const { revision } = await this.#current(path);
    return this.#lease(revision, options.fileName ?? nameOf(path), options.expiresIn);
  }

  async #lease(revision: RevisionRow, fileName: string, expiresIn = DOWNLOAD_EXPIRY.default): Promise<DirectURL> {
    if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > DOWNLOAD_EXPIRY.max)
      throw fail(400, "invalid_argument", "Invalid lease expiry.");
    const url = await this.objects.file(revision.object_key).presign({
      expiresIn,
      fileName,
      type: revision.media_type ?? "application/octet-stream",
    });
    return { url, method: "GET", expires: new Date(Date.now() + expiresIn * 1000).toISOString() };
  }

  /** Earlier revisions, newest first; the current revision is the file itself. */
  async versions(path: string): Promise<Version[]> {
    const { entry } = await this.#current(path);
    const rows = await sql<RevisionRow[]>`
      SELECT id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata FROM filesv2.s3_revisions
      WHERE entry_id = ${entry.id} AND id <> ${entry.revision_id} ORDER BY created_at DESC, id DESC`;
    return rows.map((row) => ({
      id: row.id,
      fileId: entry.id,
      created: row.created_at.toISOString(),
      size: Number(row.size),
      pinned: row.pinned,
      ...(row.metadata ? { metadata: row.metadata } : {}),
      copyMode: "reflink",
    }));
  }

  /** A browser upload in parts; the lease URL points at Cloud's session route. */
  async createSession(path: string, size: number, options: SessionCreateOptions = {}): Promise<SessionCreated> {
    checkedPath(path, false);
    // The operator's object size setting is the ceiling below Files' own limit; refuse before any part arrives.
    const limit = Math.min(S3_MAX_FILE_BYTES, await coreSettings.get<number>("storage.max_object_bytes"));
    return createS3Session(this.name, this.objects, path, size, limit, options);
  }

  session(id: string): Promise<Session> {
    return s3Session(this.name, id);
  }

  sessionSegments(id: string, after?: number, limit?: number): Promise<SessionSegmentPage> {
    return s3SessionSegments(this.name, id, after, limit);
  }

  sessionLease(id: string, options?: SessionLeaseRequest): Promise<SessionLease> {
    return s3SessionLease(this.name, id, options);
  }

  commitSession(id: string): Promise<Node> {
    return commitS3Session(this.name, id, this.objects, (path, object, options, published) =>
      this.publish(path, object, options, published),
    );
  }

  abortSession(id: string): Promise<void> {
    return abortS3Session(this.name, id, this.objects);
  }

  /** S3 has no ownership or modes; `_options` exists for the Filegate signature. */
  async mkdir(path: string, _options?: DirectoryOptions): Promise<Node> {
    checkedPath(path, false);
    const parent = parentOf(path);
    return sql.begin(async (tx) => {
      await this.#lockAncestors(tx, path);
      const [row] = await tx<EntryRow[]>`
        INSERT INTO filesv2.s3_entries (root, path, parent, directory, modified)
        VALUES (${this.name}, ${path}, ${parent}, true, ${now()})
        ON CONFLICT (root, path) DO NOTHING
        RETURNING id, path, directory, size, revision_id, modified`;
      if (!row) throw fail(409, "path_conflict", "Entry already exists.");
      return node(this.name, row);
    });
  }

  /**
   * Store one file. The new object is queued for deletion before its first byte is written, so a crash before or during
   * publication cannot leave it behind for good; publication takes it off the queue again. Then the bytes go to S3,
   * and one transaction checks the precondition and makes that object the current revision.
   */
  async put(path: string, body: Blob, options: WriteOptions = {}, signal?: AbortSignal): Promise<Node> {
    checkedPath(path, false);
    if (body.size > S3_MAX_FILE_BYTES) throw fail(413, "limit_exceeded", "File is too large.");
    const revisionId = crypto.randomUUID();
    const objectKey = `objects/${revisionId}`;
    const hash = new Bun.CryptoHasher("sha256");
    const hashed = body.stream().pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          hash.update(chunk);
          controller.enqueue(chunk);
        },
      }),
    );
    const type = body.type || undefined;
    await scheduleObjectDeletions(sql, [objectKey]);
    try {
      await this.objects.file(objectKey).write(hashed, { type, signal, maxBytes: Math.max(1, body.size) });
    } catch (error) {
      // The operator's object size setting is the ceiling, also below Files' own limit.
      if (error instanceof ObjectWriteError && error.code === "storage_write_too_large")
        throw fail(413, "limit_exceeded", "File is larger than this installation stores.");
      throw error;
    }
    const sha256 = `sha256:${hash.digest("hex")}`;
    return this.publish(path, { revisionId, objectKey, size: body.size, sha256, type, metadata: options.metadata }, options);
  }

  /**
   * Make a written object the file's current revision, honoring Filegate's precondition and conflict options. It holds
   * the object's lock until it commits, so the deletion sweep cannot remove an object a new revision is about to name.
   */
  async publish(
    path: string,
    object: {
      revisionId: string;
      objectKey: string;
      size: number;
      sha256: string | null;
      type?: string;
      metadata?: Record<string, unknown>;
    },
    options: Pick<WriteOptions, "precondition" | "onConflict"> = {},
    published?: (tx: typeof sql, node: Node) => Promise<void>,
  ): Promise<Node> {
    return sql.begin(async (tx) => {
      await this.#lockAncestors(tx, path);
      await lockObjects(tx, [object.objectKey]);
      const precondition = options.precondition;
      // A writer that creates the same name concurrently commits first: the insert then finds the name taken, and the
      // rules run once more against the entry it created, as they would for a writer that came later. Renaming writers
      // can lose the next free name to each other again, so they get up to ten rounds.
      const rounds = options.onConflict === "rename" ? 10 : 2;
      for (let attempt = 0; ; attempt++) {
        let target = path;
        const [existing] = await tx<EntryRow[]>`
          SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries
          WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
        if (precondition?.ifNoneMatch && existing) throw fail(412, "precondition_failed", "Entry already exists.");
        if (precondition?.ifMatch !== undefined && existing?.revision_id !== precondition.ifMatch.replaceAll('"', ""))
          throw fail(412, "precondition_failed", "Entry changed.");
        if (existing?.directory) throw fail(409, "path_conflict", "A directory has this name.");
        if (existing && !precondition?.ifMatch) {
          if ((options.onConflict ?? "error") === "error") throw fail(409, "path_conflict", "Entry already exists.");
          if (options.onConflict === "rename") target = await this.#freeName(tx, path);
        }
        const modified = now();
        const reuse = existing && target === path;
        const [row] = reuse
          ? await tx<EntryRow[]>`
              UPDATE filesv2.s3_entries SET size = ${object.size}, revision_id = ${object.revisionId}, modified = ${modified}
              WHERE id = ${existing.id} RETURNING id, path, directory, size, revision_id, modified`
          : await tx<EntryRow[]>`
              INSERT INTO filesv2.s3_entries (root, path, parent, directory, size, revision_id, modified)
              VALUES (${this.name}, ${target}, ${parentOf(target)}, false, ${object.size}, ${object.revisionId}, ${modified})
              ON CONFLICT (root, path) DO NOTHING
              RETURNING id, path, directory, size, revision_id, modified`;
        if (!row) {
          if (attempt + 1 < rounds) continue;
          throw fail(409, "path_conflict", "Entry already exists.");
        }
        // The revision names the object now, so its crash guard in the deletion queue goes in the same statement.
        await tx`
          WITH named AS (DELETE FROM filesv2.s3_object_deletions WHERE object_key = ${object.objectKey})
          INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at, metadata)
          VALUES (${object.revisionId}, ${row.id}, ${object.objectKey}, ${object.size}, ${object.sha256}, ${object.type ?? null},
            ${modified}, ${object.metadata ?? null})`;
        const result = node(this.name, row);
        await published?.(tx, result);
        return result;
      }
    });
  }

  async #freeName(tx: typeof sql, path: string): Promise<string> {
    const parent = parentOf(path);
    const name = nameOf(path);
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    // One query reads every taken candidate, so a crowded folder still costs one statement.
    const taken = new Set(
      (
        await tx<{ path: string }[]>`
          SELECT path FROM filesv2.s3_entries WHERE root = ${this.name} AND parent = ${parent}
            AND path LIKE ${`${parent ? `${parent}/` : ""}${stem.replace(/[\\%_]/g, "\\$&")} (%)${extension.replace(/[\\%_]/g, "\\$&")}`}`
      ).map((row) => row.path),
    );
    for (let counter = 1; counter <= 10_000; counter++) {
      const candidate = `${parent ? `${parent}/` : ""}${stem} (${counter})${extension}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw fail(409, "path_conflict", "No free name.");
  }

  /** Delete an entry, and with `recursive` its subtree. Their objects wait out the deletion delay. */
  async remove(path: string, recursive = false): Promise<void> {
    checkedPath(path, false);
    await sql.begin(async (tx) => {
      await this.#lockAncestors(tx, path);
      // A writer below holds this folder shared until it commits; the delete below then sees its rows.
      const [entry] = await tx<{ id: string; directory: boolean }[]>`
        SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
      if (!entry) throw notFound();
      if (entry.directory && !recursive) {
        const [child] = await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${this.name} AND parent = ${path} LIMIT 1`;
        if (child) throw fail(409, "not_empty", "Directory is not empty.");
      }
      const keys = await tx<{ object_key: string }[]>`
        WITH gone AS (
          DELETE FROM filesv2.s3_entries
          WHERE root = ${this.name} AND path >= ${path} AND path < ${subtreeEnd(path)} AND (path = ${path} OR path > ${`${path}/`})
          RETURNING id
        )
        SELECT DISTINCT r.object_key FROM filesv2.s3_revisions r WHERE r.entry_id IN (SELECT id FROM gone)`;
      await scheduleObjectDeletions(
        tx,
        keys.map((row) => row.object_key),
      );
    });
  }
}
