import { ObjectWriteError, sql, storage } from "@k2b/cloud";
import { coreSettings, logger } from "@k2b/cloud/services";
import {
  type DirectoryOptions,
  type DirectURL,
  type DownloadOptions,
  FilegateError,
  type Keep,
  type ListingOptions,
  type Metadata,
  type Node,
  type Page,
  type RootInfo,
  type Session,
  type SessionCreated,
  type SessionCreateOptions,
  type SessionLease,
  type SessionLeaseRequest,
  type SessionSegmentPage,
  type TransferOptions,
  type TransferResult,
  type Version,
  type VersionCopyOptions,
  type WriteOptions,
} from "@k2b/filegate";
import { type S3Objects, scheduleObjectDeletions } from "./s3-objects";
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
  retired_at: Date | null;
};
type PublishedObject = {
  revisionId: string;
  objectKey: string;
  size: number;
  sha256: string | null;
  type?: string;
  metadata?: Record<string, unknown> | null;
};

/** Filegate's default version policy: a replaced revision becomes a version unless one was kept in the last minute. */
export const VERSION_KEEP: Keep = { last: 10, hourly: 0, daily: 30, weekly: 0, monthly: 12 };
const VERSION_COOLDOWN_MS = 60_000;
/** Filegate's bound for one tree copy. */
const TREE_COPY_ENTRIES = 100_000;
const METADATA_BYTES = 8192;

const utcBucket: Record<Exclude<keyof Keep, "last">, (at: Date) => string> = {
  hourly: (at) => at.toISOString().slice(0, 13),
  daily: (at) => at.toISOString().slice(0, 10),
  // Weeks start on Monday (UTC).
  weekly: (at) =>
    new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - ((at.getUTCDay() + 6) % 7))).toISOString().slice(0, 10),
  monthly: (at) => at.toISOString().slice(0, 7),
};

/**
 * The versions a keep policy drops, as Filegate prunes them: the newest `last` stay, and each tier keeps the newest
 * version of each of its newest UTC buckets. Tiers add up; pinned versions are never passed in and count for no tier.
 */
export function versionsToPrune(versions: readonly { id: string; at: Date }[], keep: Keep): string[] {
  const newest = [...versions].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));
  const kept = new Set(newest.slice(0, Math.max(0, keep.last)).map((version) => version.id));
  for (const tier of ["hourly", "daily", "weekly", "monthly"] as const) {
    const seen = new Set<string>();
    for (const version of newest) {
      if (seen.size >= keep[tier]) break;
      const bucket = utcBucket[tier](version.at);
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      kept.add(version.id);
    }
  }
  return newest.filter((version) => !kept.has(version.id)).map((version) => version.id);
}

const log = logger("filesv2:s3");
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
/** The `LIKE` pattern of everything below a path. */
const below = (path: string) => `${path.replace(/[\\%_]/g, "\\$&")}/%`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Filegate's metadata contract: one JSON object of at most 8 KiB. */
const checkedMetadata = (metadata: Metadata | undefined): Metadata | undefined => {
  if (metadata === undefined) return undefined;
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata))
    throw fail(400, "invalid_argument", "Invalid metadata.");
  if (Buffer.byteLength(JSON.stringify(metadata)) > METADATA_BYTES) throw fail(400, "invalid_argument", "Metadata is too large.");
  return metadata;
};
/** A replaced revision as a Filegate version: its time is when it was replaced. */
const version = (row: RevisionRow): Version => ({
  id: row.id,
  fileId: row.entry_id,
  created: new Date(row.retired_at!).toISOString(),
  size: Number(row.size),
  pinned: row.pinned,
  ...(row.metadata ? { metadata: row.metadata } : {}),
  copyMode: "reflink",
});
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
    const keyType = sort === "size" ? "number" : "string";
    if (typeof cursor.path !== "string" || typeof cursor.key !== keyType) throw new Error("cursor");
    return cursor;
  } catch {
    throw fail(409, "cursor_invalid", "Listing cursor is invalid.");
  }
};

/**
 * The Filegate root operations Files uses, over Postgres rows and S3 objects. Same paths, nodes, pages and error
 * statuses as Filegate, so the Files service keeps one set of rules for both backends.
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
      versioning: { enabled: true, keep: VERSION_KEEP },
      cooldown: "1m",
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
    if (!UUID.test(id)) throw notFound();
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

  /** The current bytes as a streamed response, with the revision as ETag. */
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
      SELECT id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata, retired_at
      FROM filesv2.s3_revisions WHERE entry_id = ${entry.id} AND retired_at IS NOT NULL ORDER BY retired_at DESC, id DESC`;
    return rows.map(version);
  }

  /** One version of the file at `path`, with the file's row locked for the rest of the transaction. */
  async #version(tx: typeof sql, path: string, id: string, lock: "share" | "update"): Promise<RevisionRow> {
    checkedPath(path, false);
    if (!UUID.test(id)) throw fail(404, "not_found", "Version does not exist.");
    const [row] =
      lock === "share"
        ? await tx<RevisionRow[]>`
            SELECT r.id, r.entry_id, r.object_key, r.size, r.sha256, r.media_type, r.created_at, r.pinned, r.metadata, r.retired_at
            FROM filesv2.s3_entries e JOIN filesv2.s3_revisions r ON r.entry_id = e.id
            WHERE e.root = ${this.name} AND e.path = ${path} AND NOT e.directory AND r.id = ${id} AND r.retired_at IS NOT NULL
            FOR SHARE OF e`
        : await tx<RevisionRow[]>`
            SELECT r.id, r.entry_id, r.object_key, r.size, r.sha256, r.media_type, r.created_at, r.pinned, r.metadata, r.retired_at
            FROM filesv2.s3_entries e JOIN filesv2.s3_revisions r ON r.entry_id = e.id
            WHERE e.root = ${this.name} AND e.path = ${path} AND NOT e.directory AND r.id = ${id} AND r.retired_at IS NOT NULL
            FOR UPDATE OF e`;
    if (!row) throw fail(404, "not_found", "Version does not exist.");
    return row;
  }

  async updateVersion(path: string, id: string, options: { pinned: boolean; metadata?: Metadata }): Promise<Version> {
    if (typeof options.pinned !== "boolean") throw fail(400, "invalid_argument", "Invalid pin.");
    const metadata = checkedMetadata(options.metadata);
    return sql.begin(async (tx) => {
      const current = await this.#version(tx, path, id, "update");
      const [row] = await tx<RevisionRow[]>`
        UPDATE filesv2.s3_revisions SET pinned = ${options.pinned}, metadata = ${metadata === undefined ? current.metadata : metadata}
        WHERE id = ${current.id}
        RETURNING id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata, retired_at`;
      return version(row!);
    });
  }

  /** Delete one version; its object waits out the deletion delay unless another revision still names it. */
  async deleteVersion(path: string, id: string): Promise<void> {
    await sql.begin(async (tx) => {
      const current = await this.#version(tx, path, id, "update");
      await tx`DELETE FROM filesv2.s3_revisions WHERE id = ${current.id}`;
      await scheduleObjectDeletions(tx, [current.object_key]);
    });
  }

  /** Make a version the current content. The file keeps its identity; the replaced content becomes a version. */
  async restore(path: string, id: string): Promise<Node> {
    const revisionId = crypto.randomUUID();
    return this.publish(
      path,
      async (tx) => {
        const source = await this.#version(tx, path, id, "update");
        return {
          revisionId,
          objectKey: source.object_key,
          size: Number(source.size),
          sha256: source.sha256,
          type: source.media_type ?? undefined,
        };
      },
      { onConflict: "overwrite", snapshot: "always" },
    );
  }

  /** A version's bytes as a new file elsewhere in S3 storage; the new revision names the same object. */
  async copyVersion(path: string, id: string, targetRoot: string, targetPath: string, options: VersionCopyOptions = {}): Promise<Node> {
    this.#sameRoot(targetRoot);
    checkedPath(targetPath, false);
    if (targetPath === path) throw fail(400, "invalid_argument", "A version copy needs another path.");
    const metadata = checkedMetadata(options.metadata);
    const revisionId = crypto.randomUUID();
    return this.publish(
      targetPath,
      async (tx) => {
        const source = await this.#version(tx, path, id, "share");
        return {
          revisionId,
          objectKey: source.object_key,
          size: Number(source.size),
          sha256: source.sha256,
          type: source.media_type ?? undefined,
          metadata: metadata ?? null,
        };
      },
      { onConflict: options.onConflict, precondition: options.precondition },
    );
  }

  /** A signed S3 GET for one version, named like the current file. */
  async directVersionDownload(path: string, id: string, options: DownloadOptions = {}): Promise<DirectURL> {
    const revision = await sql.begin((tx) => this.#version(tx, path, id, "share"));
    return this.#lease(revision, options.fileName ?? nameOf(path), options.expiresIn);
  }

  /** Every S3 storage shares one root name; a transfer to another backend is the Files service's job. */
  #sameRoot(targetRoot: string) {
    if (targetRoot !== this.name) throw fail(400, "invalid_argument", "S3 storage transfers only within S3 storage.");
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
      if (parent !== "") {
        const [owner] = await tx<{ directory: boolean }[]>`
          SELECT directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${parent} FOR SHARE`;
        if (!owner) throw notFound();
        if (!owner.directory) throw fail(409, "path_conflict", "Parent is not a directory.");
      }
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
   * Store one file. The bytes go to a new object first; then one transaction checks the precondition and makes that
   * object the current revision. A failed check leaves an unreferenced object, which waits for deletion.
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
    try {
      await this.objects.file(objectKey).write(hashed, { type, signal, maxBytes: Math.max(1, body.size) });
    } catch (error) {
      // An unanswered write may still have landed; deleting a missing object is harmless.
      await this.#forget([objectKey]);
      // The operator's object size setting is the ceiling, also below Files' own limit.
      if (error instanceof ObjectWriteError && error.code === "storage_write_too_large")
        throw fail(413, "limit_exceeded", "File is larger than this installation stores.");
      throw error;
    }
    const sha256 = `sha256:${hash.digest("hex")}`;
    try {
      return await this.publish(path, { revisionId, objectKey, size: body.size, sha256, type, metadata: options.metadata }, options);
    } catch (error) {
      await this.#forget([objectKey]);
      throw error;
    }
  }

  /**
   * Make an object the file's current revision, honoring Filegate's precondition and conflict options. `object` may be
   * read inside the transaction, after the target is locked. A replaced revision becomes a version, unless another
   * version was kept within the last minute (Filegate's cooldown; `snapshot: "always"` skips it, as restore does).
   */
  async publish(
    path: string,
    object: PublishedObject | ((tx: typeof sql) => Promise<PublishedObject>),
    options: Pick<WriteOptions, "precondition" | "onConflict"> & { snapshot?: "always" } = {},
    published?: (tx: typeof sql, node: Node) => Promise<void>,
  ): Promise<Node> {
    const parent = parentOf(path);
    return sql.begin(async (tx) => {
      if (parent !== "") {
        const [owner] = await tx<{ directory: boolean }[]>`
          SELECT directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${parent} FOR SHARE`;
        if (!owner) throw notFound();
        if (!owner.directory) throw fail(409, "path_conflict", "Parent is not a directory.");
      }
      let target = path;
      const [existing] = await tx<EntryRow[]>`
        SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries
        WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
      const precondition = options.precondition;
      if (precondition?.ifNoneMatch && existing) throw fail(412, "precondition_failed", "Entry already exists.");
      if (precondition?.ifMatch !== undefined && existing?.revision_id !== precondition.ifMatch.replaceAll('"', ""))
        throw fail(412, "precondition_failed", "Entry changed.");
      if (existing?.directory) throw fail(409, "path_conflict", "A directory has this name.");
      if (existing && !precondition?.ifMatch) {
        if ((options.onConflict ?? "error") === "error") throw fail(409, "path_conflict", "Entry already exists.");
        if (options.onConflict === "rename") target = await this.#freeName(tx, path);
      }
      const source = typeof object === "function" ? await object(tx) : object;
      const modified = now();
      const reuse = existing && target === path;
      const [row] = reuse
        ? await tx<EntryRow[]>`
            UPDATE filesv2.s3_entries SET size = ${source.size}, revision_id = ${source.revisionId}, modified = ${modified}
            WHERE id = ${existing.id} RETURNING id, path, directory, size, revision_id, modified`
        : await tx<EntryRow[]>`
            INSERT INTO filesv2.s3_entries (root, path, parent, directory, size, revision_id, modified)
            VALUES (${this.name}, ${target}, ${parentOf(target)}, false, ${source.size}, ${source.revisionId}, ${modified})
            RETURNING id, path, directory, size, revision_id, modified`;
      await tx`INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at, metadata)
        VALUES (${source.revisionId}, ${row!.id}, ${source.objectKey}, ${source.size}, ${source.sha256}, ${source.type ?? null},
          ${modified}, ${source.metadata ?? null})`;
      if (reuse && existing.revision_id) await this.#retire(tx, existing.id, existing.revision_id, modified, options.snapshot === "always");
      const result = node(this.name, row!);
      await published?.(tx, result);
      return result;
    });
  }

  /** Keep a replaced revision as a version, or drop it inside the cooldown; then apply the keep policy. */
  async #retire(tx: typeof sql, entryId: string, revisionId: string, at: Date, always: boolean) {
    if (!always) {
      const [recent] = await tx`
        SELECT 1 FROM filesv2.s3_revisions
        WHERE entry_id = ${entryId} AND retired_at > ${new Date(at.getTime() - VERSION_COOLDOWN_MS)} LIMIT 1`;
      if (recent) {
        const gone = await tx<{ object_key: string }[]>`DELETE FROM filesv2.s3_revisions WHERE id = ${revisionId} RETURNING object_key`;
        await scheduleObjectDeletions(
          tx,
          gone.map((row) => row.object_key),
        );
        return;
      }
    }
    await tx`UPDATE filesv2.s3_revisions SET retired_at = ${at} WHERE id = ${revisionId}`;
    const versions = await tx<{ id: string; retired_at: Date }[]>`
      SELECT id, retired_at FROM filesv2.s3_revisions WHERE entry_id = ${entryId} AND retired_at IS NOT NULL AND NOT pinned`;
    const drop = versionsToPrune(
      versions.map((row) => ({ id: row.id, at: new Date(row.retired_at) })),
      VERSION_KEEP,
    );
    if (drop.length === 0) return;
    const gone = await tx<
      { object_key: string }[]
    >`DELETE FROM filesv2.s3_revisions WHERE id = ANY(${sql.array(drop, "uuid")}::uuid[]) RETURNING object_key`;
    await scheduleObjectDeletions(
      tx,
      gone.map((row) => row.object_key),
    );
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

  /**
   * Copy or move inside S3 storage, in one transaction. A move renames the subtree's paths and keeps every identity and
   * version; a copy adds new entries whose revisions name the same objects, so no bytes move. Like Filegate, a move
   * takes only `onConflict`, overwrite replaces only a file with a file, and a target inside the source is refused.
   */
  async transfer(path: string, targetRoot: string, targetPath: string, options: TransferOptions = {}): Promise<TransferResult> {
    this.#sameRoot(targetRoot);
    checkedPath(path, false);
    checkedPath(targetPath, false);
    const conflict = options.onConflict ?? "error";
    if (targetPath.startsWith(`${path}/`)) throw fail(400, "invalid_argument", "The target is inside the source.");
    if (targetPath === path && conflict !== "rename") throw fail(409, "path_conflict", "The target is the source.");
    if (options.move) {
      if (options.precondition || options.metadata) throw fail(400, "invalid_argument", "A move takes only onConflict.");
      return { state: "completed", node: await this.#move(path, targetPath, conflict) };
    }
    const metadata = checkedMetadata(options.metadata);
    const source = await this.stat(path);
    if (!source.directory) {
      const revisionId = crypto.randomUUID();
      const node = await this.publish(
        targetPath,
        async (tx) => {
          const [row] = await tx<RevisionRow[]>`
            SELECT r.id, r.entry_id, r.object_key, r.size, r.sha256, r.media_type, r.created_at, r.pinned, r.metadata, r.retired_at
            FROM filesv2.s3_entries e JOIN filesv2.s3_revisions r ON r.id = e.revision_id
            WHERE e.root = ${this.name} AND e.path = ${path} FOR SHARE OF e`;
          if (!row) throw notFound();
          return {
            revisionId,
            objectKey: row.object_key,
            size: Number(row.size),
            sha256: row.sha256,
            type: row.media_type ?? undefined,
            metadata: metadata ?? null,
          };
        },
        { onConflict: conflict, precondition: options.precondition },
      );
      return { state: "completed", node };
    }
    if (options.precondition) throw fail(400, "invalid_argument", "A folder copy takes no precondition.");
    return { state: "completed", node: await this.#copyTree(path, targetPath, conflict) };
  }

  /**
   * Lock the target's parent and resolve the target name. Returns the path to use and, for a file overwritten by a file,
   * the entry it replaces.
   */
  async #target(tx: typeof sql, path: string, conflict: "error" | "overwrite" | "rename", directory: boolean) {
    const parent = parentOf(path);
    if (parent !== "") {
      const [owner] = await tx<{ directory: boolean }[]>`
        SELECT directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${parent} FOR SHARE`;
      if (!owner) throw notFound();
      if (!owner.directory) throw fail(409, "path_conflict", "Parent is not a directory.");
    }
    const [existing] = await tx<{ id: string; directory: boolean }[]>`
      SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
    if (!existing) return { path };
    if (conflict === "rename") return { path: await this.#freeName(tx, path) };
    if (conflict === "overwrite" && !existing.directory && !directory) return { path, replaces: existing.id };
    throw fail(409, "path_conflict", "Entry already exists.");
  }

  async #move(path: string, targetPath: string, conflict: "error" | "overwrite" | "rename"): Promise<Node> {
    return sql.begin(async (tx) => {
      const [source] = await tx<{ id: string; directory: boolean }[]>`
        SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
      if (!source) throw notFound();
      const target = await this.#target(tx, targetPath, conflict, source.directory);
      if (target.replaces) {
        // A file moved over a file replaces it with its history, as a native rename does.
        const keys = await tx<{ object_key: string }[]>`
          WITH gone AS (DELETE FROM filesv2.s3_entries WHERE id = ${target.replaces} RETURNING id)
          SELECT DISTINCT r.object_key FROM filesv2.s3_revisions r WHERE r.entry_id IN (SELECT id FROM gone)`;
        await scheduleObjectDeletions(
          tx,
          keys.map((row) => row.object_key),
        );
      }
      // Path lengths count in characters on both sides, so a name beyond the BMP moves correctly.
      await tx`
        UPDATE filesv2.s3_entries SET
          path = ${target.path} || substr(path, char_length(${path}::text) + 1),
          parent = CASE WHEN path = ${path} THEN ${parentOf(target.path)}
            ELSE ${target.path} || substr(parent, char_length(${path}::text) + 1) END
        WHERE root = ${this.name} AND (path = ${path} OR path LIKE ${below(path)})`;
      const [row] = await tx<EntryRow[]>`
        SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries WHERE id = ${source.id}`;
      return node(this.name, row!);
    });
  }

  /** Copy a folder with everything below it; the copy appears whole or not at all. */
  async #copyTree(path: string, targetPath: string, conflict: "error" | "overwrite" | "rename"): Promise<Node> {
    return sql.begin(async (tx) => {
      const [source] = await tx<{ directory: boolean }[]>`
        SELECT directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR SHARE`;
      if (!source) throw notFound();
      if (!source.directory) throw fail(409, "conflict", "The source changed.");
      const [count] = await tx<{ entries: number }[]>`
        SELECT count(*)::int AS entries FROM filesv2.s3_entries WHERE root = ${this.name} AND path LIKE ${below(path)}`;
      if (count!.entries + 1 > TREE_COPY_ENTRIES) throw fail(413, "limit_exceeded", "A folder copy holds at most 100,000 entries.");
      const target = await this.#target(tx, targetPath, conflict, true);
      const modified = now();
      // Locking the source rows keeps each named revision, and with it each object, alive until the copy commits.
      await tx`
        WITH source AS (
          SELECT id, path, parent, directory, size, revision_id, gen_random_uuid() AS entry_copy,
            CASE WHEN directory THEN NULL ELSE gen_random_uuid() END AS revision_copy
          FROM filesv2.s3_entries WHERE root = ${this.name} AND (path = ${path} OR path LIKE ${below(path)})
          FOR SHARE
        ), copied AS (
          INSERT INTO filesv2.s3_entries (id, root, path, parent, directory, size, revision_id, modified)
          SELECT entry_copy, ${this.name}, ${target.path} || substr(path, char_length(${path}::text) + 1),
            CASE WHEN path = ${path} THEN ${parentOf(target.path)}
              ELSE ${target.path} || substr(parent, char_length(${path}::text) + 1) END,
            directory, size, revision_copy, ${modified}
          FROM source
        )
        INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at)
        SELECT s.revision_copy, s.entry_copy, r.object_key, r.size, r.sha256, r.media_type, ${modified}
        FROM source s JOIN filesv2.s3_revisions r ON r.id = s.revision_id`;
      const [row] = await tx<EntryRow[]>`
        SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries
        WHERE root = ${this.name} AND path = ${target.path}`;
      return node(this.name, row!);
    });
  }

  /** Delete an entry, and with `recursive` its subtree. Their objects wait out the deletion delay. */
  async remove(path: string, recursive = false): Promise<void> {
    checkedPath(path, false);
    await sql.begin(async (tx) => {
      const [entry] = await tx<{ id: string; directory: boolean }[]>`
        SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
      if (!entry) throw notFound();
      if (entry.directory && !recursive) {
        const [child] = await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${this.name} AND parent = ${path} LIMIT 1`;
        if (child) throw fail(409, "not_empty", "Directory is not empty.");
      }
      const keys = await tx<{ object_key: string }[]>`
        WITH gone AS (
          DELETE FROM filesv2.s3_entries WHERE root = ${this.name} AND (path = ${path} OR path LIKE ${below(path)})
          RETURNING id
        )
        SELECT DISTINCT r.object_key FROM filesv2.s3_revisions r WHERE r.entry_id IN (SELECT id FROM gone)`;
      await scheduleObjectDeletions(
        tx,
        keys.map((row) => row.object_key),
      );
    });
  }

  /** Called while another error is on its way to the caller; a failure here is logged, not thrown over it. */
  async #forget(keys: string[]) {
    await scheduleObjectDeletions(sql, keys).catch((error: unknown) => {
      log.error("Files could not queue an unused object for deletion", { error: String(error), objects: keys.length });
    });
  }
}
