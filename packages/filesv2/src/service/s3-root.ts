import { ObjectWriteError, sql, storage } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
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
  type Precondition,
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
/** The longest one tree copy may run, waits for locks included: the 10 minutes Files grants a Filegate tree operation. */
const TREE_COPY_MS = 10 * 60 * 1000;
/** Bounds of one client. Production uses the defaults; tests shrink them to reach a bound quickly. */
export type S3Tuning = { treeCopyMs?: number };
/** Runs before each statement of a step: a folder copy sets what is left of its time budget there. */
type BeforeStatement = () => Promise<void>;
const unbudgeted: BeforeStatement = async () => {};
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
 * The versions a keep policy drops: the newest `last` stay, and each tier keeps the newest version of each of its
 * newest UTC buckets that hold a version. Tiers add up; pinned versions are never passed in and count for no tier.
 *
 * Filegate counts a tier's buckets back from now instead (the last 30 days, the last 12 months), so its versions age
 * out. Here a tier keeps the newest buckets that have versions, and pruning runs only when a version is kept: a
 * rarely changed file keeps old versions longer. This keeps every version Filegate keeps and never drops more.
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

const fail = (status: number, code: string, message: string) => new FilegateError(status, code, message);
const notFound = () => fail(404, "not_found", "Entry does not exist.");
const overBudget = () => fail(413, "limit_exceeded", "The operation took longer than its budget.");
/** Bun.SQL carries the SQLSTATE in `errno`, postgres.js in `code`. */
const sqlState = (error: unknown) =>
  error && typeof error === "object"
    ? (("errno" in error ? error.errno : undefined) ?? ("code" in error ? error.code : undefined))
    : undefined;
/**
 * Writers that race answer as Filegate does: a name taken in between is `409 path_conflict`. Transfers that lock the
 * same entries in crossing order can deadlock; Postgres rolls one back, and it answers `409 conflict` (the caller may
 * retry). Two moves that each put their source into the other's folder do. A file copy locks its target before its
 * source and follows no common order with moves or other copies either; where such a pair deadlocks, the same holds. A
 * folder copy that outruns its budget, running or waiting for locks, is `413 limit_exceeded` like a Filegate tree copy
 * over its bounds; any other cancelled statement is `503 busy`, and the caller may retry.
 */
const raced = async <T>(run: () => Promise<T>, budgeted = false): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const state = sqlState(error);
    if (state === "23505") throw fail(409, "path_conflict", "Entry already exists.");
    if (state === "40P01") throw fail(409, "conflict", "A concurrent change collided; try again.");
    if (budgeted && (state === "57014" || state === "55P03")) throw overBudget();
    if (state === "57014") throw fail(503, "busy", "The storage is busy; try again.");
    throw error;
  }
};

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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Filegate's metadata contract: one JSON object of at most 8 KiB. */
const checkedMetadata = (metadata: Metadata | undefined): Metadata | undefined => {
  if (metadata === undefined) return undefined;
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata))
    throw fail(400, "invalid_argument", "Invalid metadata.");
  if (Buffer.byteLength(JSON.stringify(metadata)) > METADATA_BYTES) throw fail(400, "invalid_argument", "Metadata is too large.");
  return metadata;
};
/** Filegate's precondition rules: exactly one condition, never with rename, and `ifNoneMatch` never overwrites. */
const checkedPrecondition = (precondition: Precondition | undefined, conflict: "error" | "overwrite" | "rename") => {
  if (!precondition) return undefined;
  const none = !!precondition.ifNoneMatch;
  if ((precondition.ifMatch === undefined) === !none || conflict === "rename" || (none && conflict === "overwrite"))
    throw fail(400, "invalid_argument", "Choose one precondition; it cannot rename, and ifNoneMatch cannot overwrite.");
  return precondition;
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
    private readonly tuning: S3Tuning = {},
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

  /**
   * Hold every folder above a path until the transaction ends, outermost first. A writer below a folder and a delete
   * (or move) of that folder then run one after the other: without it, a delete that started before a write commits
   * misses the new row, which stays behind without a parent. A move or folder copy passes source and target: their
   * folders lock in one statement in path order, before either entry, so it does not hold its source while it waits
   * for a folder that a delete of that folder holds.
   */
  async #lockAncestors(tx: typeof sql, paths: string[], before = unbudgeted): Promise<void> {
    const ancestors = [...new Set(paths.flatMap(ancestorsOf))];
    if (ancestors.length === 0) return;
    await before();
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
      SELECT id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata, retired_at
      FROM filesv2.s3_revisions WHERE entry_id = ${entry.id} AND retired_at IS NOT NULL ORDER BY retired_at DESC, id DESC`;
    return rows.map(version);
  }

  /** One version of the file at `path`, with the file's row locked for the rest of the transaction. */
  async #version(tx: typeof sql, path: string, id: string, lock: "share" | "update"): Promise<RevisionRow> {
    checkedPath(path, false);
    if (!UUID.test(id)) throw fail(404, "not_found", "Version does not exist.");
    // Lock the file first, then read the version: a write that kept and pruned versions meanwhile has committed, and a
    // pruned version answers 404 instead of a row from before the lock.
    const [entry] =
      lock === "share"
        ? await tx<{ id: string }[]>`
            SELECT id FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} AND NOT directory FOR SHARE`
        : await tx<{ id: string }[]>`
            SELECT id FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} AND NOT directory FOR UPDATE`;
    if (!entry) throw fail(404, "not_found", "Version does not exist.");
    const [row] = await tx<RevisionRow[]>`
      SELECT id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata, retired_at
      FROM filesv2.s3_revisions WHERE id = ${id} AND entry_id = ${entry.id} AND retired_at IS NOT NULL`;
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
      if (!row) throw fail(404, "not_found", "Version does not exist.");
      return version(row);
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
          // Filegate restores a version with its metadata.
          metadata: source.metadata,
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
      await this.#lockAncestors(tx, [path]);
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
   * Make an object the file's current revision, honoring Filegate's precondition and conflict options. `object` may be
   * read inside the transaction, after the target is locked. A replaced revision becomes a version, unless another
   * version was kept within the last minute (Filegate's cooldown; `snapshot: "always"` skips it, as restore does). It
   * holds the object's lock until it commits, so the deletion sweep cannot remove an object a new revision names.
   */
  async publish(
    path: string,
    object: PublishedObject | ((tx: typeof sql) => Promise<PublishedObject>),
    options: Pick<WriteOptions, "precondition" | "onConflict"> & { snapshot?: "always" } = {},
    published?: (tx: typeof sql, node: Node) => Promise<void>,
  ): Promise<Node> {
    return raced(() => this.#publish(path, object, options, published));
  }

  #publish(
    path: string,
    object: PublishedObject | ((tx: typeof sql) => Promise<PublishedObject>),
    options: Pick<WriteOptions, "precondition" | "onConflict"> & { snapshot?: "always" },
    published?: (tx: typeof sql, node: Node) => Promise<void>,
  ): Promise<Node> {
    return sql.begin(async (tx) => {
      await this.#lockAncestors(tx, [path]);
      const precondition = options.precondition;
      let source: PublishedObject | undefined;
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
        if (!source) {
          source = typeof object === "function" ? await object(tx) : object;
          await lockObjects(tx, [source.objectKey]);
        }
        const modified = now();
        const reuse = existing && target === path;
        const [row] = reuse
          ? await tx<EntryRow[]>`
              UPDATE filesv2.s3_entries SET size = ${source.size}, revision_id = ${source.revisionId}, modified = ${modified}
              WHERE id = ${existing.id} RETURNING id, path, directory, size, revision_id, modified`
          : await tx<EntryRow[]>`
              INSERT INTO filesv2.s3_entries (root, path, parent, directory, size, revision_id, modified)
              VALUES (${this.name}, ${target}, ${parentOf(target)}, false, ${source.size}, ${source.revisionId}, ${modified})
              ON CONFLICT (root, path) DO NOTHING
              RETURNING id, path, directory, size, revision_id, modified`;
        if (!row) {
          if (attempt + 1 < rounds) continue;
          throw fail(409, "path_conflict", "Entry already exists.");
        }
        // The revision names the object now, so its crash guard in the deletion queue goes in the same statement.
        await tx`
          WITH named AS (DELETE FROM filesv2.s3_object_deletions WHERE object_key = ${source.objectKey})
          INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at, metadata)
          VALUES (${source.revisionId}, ${row.id}, ${source.objectKey}, ${source.size}, ${source.sha256}, ${source.type ?? null},
            ${modified}, ${source.metadata ?? null})`;
        if (reuse && existing.revision_id)
          await this.#retire(tx, existing.id, existing.revision_id, modified, options.snapshot === "always");
        const result = node(this.name, row);
        await published?.(tx, result);
        return result;
      }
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
    // Filegate: the same path is a conflict, and overwriting a file with itself is no transfer at all.
    if (targetPath === path && conflict !== "rename") {
      if (conflict === "overwrite") throw fail(400, "invalid_argument", "The target is the source.");
      throw fail(409, "path_conflict", "The target is the source.");
    }
    if (options.move) {
      if (options.precondition || options.metadata) throw fail(400, "invalid_argument", "A move takes only onConflict.");
      return { state: "completed", node: await raced(() => this.#move(path, targetPath, conflict)) };
    }
    const metadata = checkedMetadata(options.metadata);
    const precondition = checkedPrecondition(options.precondition, conflict);
    const source = await this.stat(path);
    if (!source.directory) {
      const revisionId = crypto.randomUUID();
      const node = await this.publish(
        targetPath,
        async (tx) => {
          // Lock the file first, then read its revision by id: a join under the lock would recheck the file row after
          // a concurrent overwrite but keep the old revision row, and miss the file.
          const [entry] = await tx<{ revision_id: string | null }[]>`
            SELECT revision_id FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR SHARE`;
          if (!entry?.revision_id) throw notFound();
          const [row] = await tx<RevisionRow[]>`
            SELECT id, entry_id, object_key, size, sha256, media_type, created_at, pinned, metadata, retired_at
            FROM filesv2.s3_revisions WHERE id = ${entry.revision_id}`;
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
        { onConflict: conflict, precondition },
      );
      return { state: "completed", node };
    }
    // A folder has no revision to match.
    if (precondition?.ifMatch !== undefined) throw fail(412, "precondition_failed", "A folder has no revision.");
    if (targetPath.startsWith(`${path}/`)) throw fail(400, "invalid_argument", "The target is inside the source.");
    return { state: "completed", node: await raced(() => this.#copyTree(path, targetPath, conflict, !!precondition?.ifNoneMatch), true) };
  }

  /**
   * Resolve the target name; the caller holds the folders above it. Returns the path to use and, for a file overwritten
   * by a file, the entry it replaces. A target that is the source or a folder above it is held by the caller already,
   * and it exists: a second, stronger lock on it would deadlock with any other holder, such as a writer below it.
   */
  async #target(
    tx: typeof sql,
    path: string,
    source: string,
    conflict: "error" | "overwrite" | "rename",
    directory: boolean,
    ifNoneMatch = false,
    before = unbudgeted,
  ) {
    if (path === source || source.startsWith(`${path}/`)) {
      if (ifNoneMatch) throw fail(412, "precondition_failed", "Entry already exists.");
      // The source itself is a target only with rename (transfer() checks that); a folder above it never takes a file.
      if (conflict !== "rename") throw fail(409, "path_conflict", "Entry already exists.");
      await before();
      return { path: await this.#freeName(tx, path) };
    }
    await before();
    const [existing] = await tx<{ id: string; directory: boolean }[]>`
      SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
    if (!existing) return { path };
    if (ifNoneMatch) throw fail(412, "precondition_failed", "Entry already exists.");
    if (conflict === "rename") {
      await before();
      return { path: await this.#freeName(tx, path) };
    }
    if (conflict === "overwrite" && !existing.directory && !directory) return { path, replaces: existing.id };
    throw fail(409, "path_conflict", "Entry already exists.");
  }

  async #move(path: string, targetPath: string, conflict: "error" | "overwrite" | "rename"): Promise<Node> {
    return sql.begin(async (tx) => {
      // The folders above source and target stay while the subtree moves; writers below the source wait for the move,
      // or it for them. Then the source, then the target. This order does not exclude every deadlock between two
      // transfers (see `raced`); Postgres rolls one back, and it answers 409 conflict.
      await this.#lockAncestors(tx, [path, targetPath]);
      const [source] = await tx<{ id: string; directory: boolean }[]>`
        SELECT id, directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR UPDATE`;
      if (!source) throw notFound();
      if (source.directory && targetPath.startsWith(`${path}/`)) throw fail(400, "invalid_argument", "The target is inside the source.");
      const target = await this.#target(tx, targetPath, path, conflict, source.directory);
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
        WHERE root = ${this.name} AND path >= ${path} AND path < ${subtreeEnd(path)} AND (path = ${path} OR path > ${`${path}/`})`;
      const [row] = await tx<EntryRow[]>`
        SELECT id, path, directory, size, revision_id, modified FROM filesv2.s3_entries WHERE id = ${source.id}`;
      return node(this.name, row!);
    });
  }

  /** Copy a folder with everything below it; the copy appears whole or not at all. */
  async #copyTree(path: string, targetPath: string, conflict: "error" | "overwrite" | "rename", ifNoneMatch: boolean): Promise<Node> {
    const end = performance.now() + (this.tuning.treeCopyMs ?? TREE_COPY_MS);
    return sql.begin(async (tx) => {
      // Files' budget for tree operations covers the whole copy: each statement gets what is left of it for running and
      // for waiting on locks, and a copy that runs longer is cancelled and rolls back. Time between statements is the
      // process's own; an idle timeout would end the pooled connection with it, so there is none.
      const budget = async () => {
        const left = Math.floor(end - performance.now());
        if (left < 1) throw overBudget();
        const timeout = `${left}ms`;
        await tx`SELECT set_config('statement_timeout', ${timeout}, true), set_config('lock_timeout', ${timeout}, true)`;
      };
      // The folders above source and target first, then the source, then the target, as a move locks.
      await this.#lockAncestors(tx, [path, targetPath], budget);
      await budget();
      const [source] = await tx<{ directory: boolean }[]>`
        SELECT directory FROM filesv2.s3_entries WHERE root = ${this.name} AND path = ${path} FOR SHARE`;
      if (!source) throw notFound();
      if (!source.directory) throw fail(409, "conflict", "The source changed.");
      // Lock the whole subtree before reading it: each named revision, and with it each object, then stays until the
      // copy commits, and the copy below reads every row after the last concurrent overwrite.
      await budget();
      const [locked] = await tx<{ entries: number }[]>`
        SELECT count(*)::int AS entries FROM (
          SELECT 1 FROM filesv2.s3_entries
          WHERE root = ${this.name} AND path > ${`${path}/`} AND path < ${subtreeEnd(path)}
          LIMIT ${TREE_COPY_ENTRIES} FOR SHARE
        ) subtree`;
      if (locked!.entries + 1 > TREE_COPY_ENTRIES) throw fail(413, "limit_exceeded", "A folder copy holds at most 100,000 entries.");
      const target = await this.#target(tx, targetPath, path, conflict, true, ifNoneMatch, budget);
      if (target.path.startsWith(`${path}/`)) throw fail(400, "invalid_argument", "The target is inside the source.");
      const modified = now();
      await budget();
      const [copied] = await tx<{ files: number; revisions: number }[]>`
        WITH source AS (
          SELECT id, path, parent, directory, size, revision_id, gen_random_uuid() AS entry_copy,
            CASE WHEN directory THEN NULL ELSE gen_random_uuid() END AS revision_copy
          FROM filesv2.s3_entries
          WHERE root = ${this.name} AND path >= ${path} AND path < ${subtreeEnd(path)} AND (path = ${path} OR path > ${`${path}/`})
        ), entries AS (
          INSERT INTO filesv2.s3_entries (id, root, path, parent, directory, size, revision_id, modified)
          SELECT entry_copy, ${this.name}, ${target.path} || substr(path, char_length(${path}::text) + 1),
            CASE WHEN path = ${path} THEN ${parentOf(target.path)}
              ELSE ${target.path} || substr(parent, char_length(${path}::text) + 1) END,
            directory, size, revision_copy, ${modified}
          FROM source
        ), revisions AS (
          INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at)
          SELECT s.revision_copy, s.entry_copy, r.object_key, r.size, r.sha256, r.media_type, ${modified}
          FROM source s JOIN filesv2.s3_revisions r ON r.id = s.revision_id
          RETURNING 1
        )
        SELECT (SELECT count(*) FROM source WHERE NOT directory)::int AS files, (SELECT count(*) FROM revisions)::int AS revisions`;
      // Every copied file needs its revision; anything else means the source changed under the copy.
      if (copied!.files !== copied!.revisions) throw fail(409, "conflict", "The source changed during the copy.");
      await budget();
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
      await this.#lockAncestors(tx, [path]);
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
