import { constants, Database, type SQLQueryBindings } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { CloudCliText } from "@k2b/cloud/cli";
import { z } from "zod";
import type { AdminEntry } from "./contracts";

/**
 * A saved storage on disk. The tree lies below `files`, so no name in the storage can meet the list beside it. `work`
 * holds what an interrupted command needs to go on: its database and the files that are still arriving.
 */
export const treeLayout = (folder: string) => {
  const work = join(folder, ".cloud-files-save");
  return {
    folder,
    files: join(folder, "files"),
    list: join(folder, "list.jsonl"),
    work,
    partial: join(work, "partial"),
    state: join(work, "state.sqlite"),
  };
};
export type TreeLayout = ReturnType<typeof treeLayout>;

export const LIST_FORMAT = "cloud-files-save";
/** What the file server leaves out of every listing without a word, so no save can hold it or name it. */
export const NEVER_LISTED = [
  "symbolic links",
  "names with a backslash",
  "names that begin with .fg-",
  "the name .filegate",
  "on a file server with an index: files that were put there without Cloud after the index was built",
];
const HeaderSchema = z.object({
  format: z.literal(LIST_FORMAT),
  version: z.literal(1),
  source: z.string().min(1),
  files: z.number().int().min(0),
  folders: z.number().int().min(0),
  missing: z.number().int().min(0),
  extra: z.number().int().min(0),
  bytes: z.number().int().min(0),
  neverListed: z.array(z.string()),
});
/** Only for more than one: how many entries of the storage arrive under this one path. The header counts each of them. */
const entries = z.number().int().min(2).optional();
const LineSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("file"),
    path: z.string().min(1),
    size: z.number().int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** What the storage said about the file when it was saved. A repeated save compares it and loads only what changed. */
    stamp: z.string().optional(),
    /** The date of the file in the storage. */
    modified: z.string().optional(),
  }),
  z.object({ type: z.literal("folder"), path: z.string().min(1), modified: z.string().optional() }),
  /** Not saved, or not known to be saved whole. The path "/" is the saved folder itself. */
  z.object({ type: z.literal("missing"), path: z.string().min(1), reason: z.string(), entries }),
  /** Lies in the local folder, but not in the storage. */
  z.object({ type: z.literal("extra"), path: z.string().min(1), reason: z.string() }),
]);
export type ListHeader = z.infer<typeof HeaderSchema>;
export type ListLine = z.infer<typeof LineSchema>;

/** Names that would leave the folder or mean something else than one entry in it. */
export const unsafeSegment = (segment: string, platform: NodeJS.Platform = process.platform) =>
  segment === "" ||
  segment === "." ||
  segment === ".." ||
  /[/\0]/.test(segment) ||
  (platform === "win32" && (/[<>:"\\|?*\x01-\x1f]|[ .]$/.test(segment) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(segment)));
export const unsafePath = (path: string) => path.split("/").some((segment) => unsafeSegment(segment));

export class TreeListError extends Error {
  constructor(readonly text: CloudCliText) {
    super(text.en);
  }
}
const damaged = (line: number) =>
  new TreeListError({
    en: `The list is damaged at line ${line}. Save the storage again into a new folder.`,
    de: `Die Liste ist in Zeile ${line} beschädigt. Sichere die Ablage erneut in einen neuen Ordner.`,
  });

/** The lines of a list, read one by one. Its header counts them, so a list that was cut off is refused. */
export async function* readTreeList(file: string): AsyncGenerator<ListLine, ListHeader> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let header: ListHeader | null = null;
  const seen = { file: 0, folder: 0, missing: 0, extra: 0, bytes: 0 };
  let number = 0;
  let rest = "";
  const parse = (text: string): ListLine | null => {
    number++;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw damaged(number);
    }
    if (!header) {
      const parsed = HeaderSchema.safeParse(value);
      if (!parsed.success)
        throw new TreeListError({
          en: "list.jsonl is not the list of a saved storage.",
          de: "list.jsonl ist nicht die Liste einer gesicherten Ablage.",
        });
      header = parsed.data;
      return null;
    }
    const parsed = LineSchema.safeParse(value);
    // Nothing is read or written under the path of a problem, and the name itself can be the problem.
    if (!parsed.success || (!("reason" in parsed.data) && unsafePath(parsed.data.path))) throw damaged(number);
    seen[parsed.data.type] += parsed.data.type === "missing" ? (parsed.data.entries ?? 1) : 1;
    if (parsed.data.type === "file") seen.bytes += parsed.data.size;
    return parsed.data;
  };
  try {
    for await (const chunk of Bun.file(file).stream()) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const text of lines) {
        const line = parse(text);
        if (line) yield line;
      }
    }
    rest += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) throw damaged(number + 1);
    throw error;
  }
  const complete = header as ListHeader | null;
  if (
    rest !== "" ||
    !complete ||
    complete.files !== seen.file ||
    complete.folders !== seen.folder ||
    complete.missing !== seen.missing ||
    complete.extra !== seen.extra ||
    complete.bytes !== seen.bytes
  )
    throw new TreeListError({
      en: "The list is incomplete. Save the storage again into a new folder.",
      de: "Die Liste ist unvollständig. Sichere die Ablage erneut in einen neuen Ordner.",
    });
  return complete;
}

export type TreeRow = {
  path: string;
  kind: ListLine["type"];
  size: number;
  sha256: string | null;
  stamp: string | null;
  modified: string | null;
  /** Only a missing or extra entry has one. */
  reason: string | null;
  /** How many entries of the storage arrive under this path. More than one is never saved. */
  entries: number;
  /** 1 for a folder whose listing is not known, so nobody can say what is gone from it. */
  unread: number;
  /** 1 when the second look of this run found the entry again. */
  looked: number;
  /** The run that met this entry last. */
  run: number;
  /** The local file when it was hashed; the same file unchanged is not read again. */
  local: string | null;
  inode: string | null;
  /** 1 when this run wrote the local file, so this run may take it back. */
  written: number;
};
type NewRow = Partial<Omit<TreeRow, "path" | "run" | "looked">> & Pick<TreeRow, "kind">;
/** `entries` stands only where one path means more than one entry of the storage. */
export type TreeProblem = { path: string; reason: string; entries?: number };
export type ListedEntry = { item: AdminEntry; path: string };

/**
 * SQLite keeps only whole characters. A byte that is not UTF-8 (`localName`) stands there behind two slashes, which no path
 * holds, so it never meets another name.
 */
const storedPath = (path: string) => path.replace(/[\udc80-\udcff]/gu, (byte) => `//${(byte.charCodeAt(0) - 0xdc00).toString(16)}`);
const pathOf = (stored: string) =>
  stored.replace(/\/\/([89a-f][0-9a-f])/g, (_, byte) => String.fromCharCode(0xdc00 + Number.parseInt(byte, 16)));

/** The working state of one save, on disk, so a large tree never has to fit into memory and a second run continues. */
export class TreeStore {
  readonly #db: Database;
  readonly run: number;
  private constructor(db: Database, run: number) {
    this.#db = db;
    this.run = run;
  }
  /** Returns null while another command works with this folder. */
  static open(file: string): TreeStore | null {
    // A link in place of the database is refused in the moment of opening. SQLite does the same for its files beside it.
    const place = join(realpathSync(dirname(file)), basename(file));
    const db = new Database(place, constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_CREATE | constants.SQLITE_OPEN_NOFOLLOW);
    try {
      db.run("PRAGMA locking_mode = EXCLUSIVE");
      db.run("PRAGMA journal_mode = WAL");
      db.run("PRAGMA synchronous = NORMAL");
      const run = db.transaction(() => {
        if (db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version !== 1) {
          db.run("CREATE TABLE facts (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
          db.run(`CREATE TABLE entries (
            path TEXT PRIMARY KEY, kind TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT, stamp TEXT, modified TEXT, reason TEXT,
            entries INTEGER NOT NULL, unread INTEGER NOT NULL, looked INTEGER NOT NULL DEFAULT 0, run INTEGER NOT NULL, local TEXT, inode TEXT, written INTEGER NOT NULL) WITHOUT ROWID`);
          db.run("CREATE INDEX entries_inode ON entries(inode) WHERE inode IS NOT NULL");
          db.run("CREATE TABLE folders (path TEXT PRIMARY KEY) WITHOUT ROWID");
          db.run(
            "CREATE TABLE listing (path TEXT, number INTEGER, item TEXT NOT NULL, pass INTEGER NOT NULL, PRIMARY KEY (path, number)) WITHOUT ROWID",
          );
          db.run("PRAGMA user_version = 1");
        }
        db.run("INSERT INTO facts VALUES ('run', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1");
        db.run("UPDATE entries SET written = 0 WHERE written <> 0");
        db.run("DELETE FROM folders");
        return Number(db.query<{ value: string }, []>("SELECT value FROM facts WHERE key = 'run'").get()!.value);
      })();
      return new TreeStore(db, run);
    } catch (error) {
      db.close();
      if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_BUSY")) return null;
      throw error;
    }
  }
  close() {
    this.#db.close();
  }
  /** `Database.query` keeps the compiled statement of each text. */
  #query<Row = unknown>(sql: string) {
    return this.#db.query<Row, SQLQueryBindings[]>(sql);
  }
  transaction<T>(run: () => T): T {
    return this.#db.transaction(run)();
  }
  /** What the folder holds a save of, once a run began to fill it. */
  source(): string | undefined {
    return this.#query<{ value: string }>("SELECT value FROM facts WHERE key = 'source'").get()?.value;
  }
  setSource(value: string) {
    this.#query("INSERT OR REPLACE INTO facts VALUES ('source', ?)").run(value);
  }
  get(path: string): TreeRow | null {
    const row = this.#query<TreeRow>("SELECT * FROM entries WHERE path = ?").get(storedPath(path));
    return row && { ...row, path };
  }
  put(path: string, row: NewRow, run = this.run) {
    this.#query(
      `INSERT OR REPLACE INTO entries (path, kind, size, sha256, stamp, modified, reason, entries, unread, run, local, inode, written)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      storedPath(path),
      row.kind,
      row.size ?? 0,
      row.sha256 ?? null,
      row.stamp ?? null,
      row.modified ?? null,
      row.reason ?? null,
      row.entries ?? 1,
      row.unread ?? 0,
      run,
      row.local ?? null,
      row.inode ?? null,
      row.written ?? 0,
    );
  }
  clear() {
    this.#db.run("DELETE FROM entries");
  }
  remove(path: string) {
    this.#query("DELETE FROM entries WHERE path = ?").run(storedPath(path));
  }
  /** Other entries whose local file or folder had this number when they were saved. */
  withInode(inode: string, path: string): string[] {
    return this.#query<{ path: string }>("SELECT path FROM entries WHERE inode = ? AND path <> ? ORDER BY path")
      .all(inode, path)
      .map((row) => row.path);
  }
  queue(path: string) {
    this.#query("INSERT OR IGNORE INTO folders VALUES (?)").run(path);
  }
  nextFolder(): string | null {
    return this.#query<{ path: string }>("SELECT path FROM folders ORDER BY path LIMIT 1").get()?.path ?? null;
  }
  folderDone(path: string) {
    this.#query("DELETE FROM folders WHERE path = ?").run(path);
  }
  clearListing() {
    this.#db.run("DELETE FROM listing");
  }
  /**
   * One page of the folder that is read now. What an earlier pass said about an entry is replaced. A path that comes again
   * in the same pass is another entry: the file server sends every byte that is not UTF-8 as the same character.
   */
  addListing(entries: ListedEntry[], pass: number) {
    this.transaction(() => {
      for (const { item, path } of entries)
        this.#query("INSERT OR REPLACE INTO listing SELECT ?1, count(*) + 1, ?2, ?3 FROM listing WHERE path = ?1 AND pass = ?3").run(
          path,
          JSON.stringify(item),
          pass,
        );
    });
  }
  /** This pass reached the end, so an entry that only an earlier one met is gone. */
  finishListing(pass: number) {
    this.#query("DELETE FROM listing WHERE pass < ?").run(pass);
  }
  /** The listing never came to its end because somebody writes there, so a path that came twice proves no second entry. */
  breakListing() {
    this.#db.run("DELETE FROM listing WHERE number > 1");
  }
  /** The paths of the folder with the number of entries behind each, some at a time, so a caller may wait and write in between. */
  *listing(size = 100): Generator<ListedEntry & { entries: number }> {
    let after = "";
    for (;;) {
      const rows = this.#query<{ path: string; item: string; entries: number }>(
        "SELECT path, item, max(number) AS entries FROM listing WHERE path > ? GROUP BY path ORDER BY path LIMIT ?",
      ).all(after, size);
      if (rows.length === 0) return;
      for (const row of rows) yield { path: row.path, item: JSON.parse(row.item), entries: row.entries };
      after = rows.at(-1)!.path;
    }
  }
  /** The second look met everything that the listing holds now. */
  looked() {
    this.#query("UPDATE entries SET looked = 1 WHERE run = ? AND path IN (SELECT path FROM listing)").run(this.run);
  }
  date(path: string, modified: string) {
    this.#query("UPDATE entries SET modified = ? WHERE path = ?").run(modified, path);
  }
  /** The same rows that the list names, so the command never fails for a reason that the list does not hold. */
  problems(): TreeProblem[] {
    return this.#query<{ path: string; reason: string; entries: number }>(
      "SELECT path, reason, entries FROM entries WHERE kind IN ('missing', 'extra') ORDER BY path",
    )
      .all()
      .map(({ path, reason, entries }) => ({ path: pathOf(path), reason, ...(entries > 1 ? { entries } : {}) }));
  }
  /** Rows in path order, a page at a time, so callers may wait and write between pages. */
  *pages(size = 100): Generator<TreeRow[]> {
    let after = "";
    for (;;) {
      const rows = this.#query<TreeRow>("SELECT * FROM entries WHERE path > ? ORDER BY path LIMIT ?").all(after, size);
      if (rows.length === 0) return;
      yield rows.map((row) => ({ ...row, path: pathOf(row.path) }));
      after = rows.at(-1)!.path;
    }
  }
  totals() {
    return this.#query<{ files: number; folders: number; missing: number; extra: number; bytes: number }>(
      `SELECT count(*) FILTER (WHERE kind = 'file') AS files, count(*) FILTER (WHERE kind = 'folder') AS folders,
        coalesce(sum(entries) FILTER (WHERE kind = 'missing'), 0) AS missing,
        count(*) FILTER (WHERE kind = 'extra') AS extra, coalesce(sum(size) FILTER (WHERE kind = 'file'), 0) AS bytes
       FROM entries`,
    ).get()!;
  }
}
