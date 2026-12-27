import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CloudCliText } from "@k2b/cloud/cli";
import { z } from "zod";

/**
 * A saved storage on disk. The tree lies below `files`, so no name in the storage can meet the list beside it. `.work`
 * holds what an interrupted command needs to go on: its database and the files that are still arriving.
 */
export const treeLayout = (folder: string) => ({
  folder,
  files: join(folder, "files"),
  list: join(folder, "list.jsonl"),
  work: join(folder, ".work"),
  partial: join(folder, ".work", "partial"),
  save: join(folder, ".work", "save.sqlite"),
});
export type TreeLayout = ReturnType<typeof treeLayout>;

export const LIST_FORMAT = "cloud-files-save";
const HeaderSchema = z.object({
  format: z.literal(LIST_FORMAT),
  version: z.literal(1),
  source: z.string().min(1),
  files: z.number().int().min(0),
  folders: z.number().int().min(0),
  missing: z.number().int().min(0),
  bytes: z.number().int().min(0),
});
const LineSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("file"),
    path: z.string().min(1),
    size: z.number().int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** What the storage said about the file when it was saved. A repeated save compares it and loads only what changed. */
    stamp: z.string().optional(),
  }),
  z.object({ type: z.literal("folder"), path: z.string().min(1) }),
  z.object({ type: z.literal("missing"), path: z.string().min(1), reason: z.string() }),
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
  const seen = { file: 0, folder: 0, missing: 0, bytes: 0 };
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
    if (!parsed.success || unsafePath(parsed.data.path)) throw damaged(number);
    seen[parsed.data.type]++;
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
  kind: "file" | "folder" | "missing";
  size: number;
  sha256: string | null;
  stamp: string | null;
  /** SHA-256 of each checked part, for files that one request cannot read back whole. */
  parts: string | null;
  reason: string | null;
  /** The run that met this entry last. */
  run: number;
  /** The local file when it was hashed; the same file unchanged is not read again. */
  local: string | null;
  inode: string | null;
  state: string | null;
};

/** The working state of one command, on disk, so a large tree never has to fit into memory and a second run continues. */
export class TreeStore {
  readonly #db: Database;
  readonly run: number;
  private constructor(db: Database, run: number) {
    this.#db = db;
    this.run = run;
  }
  /** Returns null while another command works with this folder. */
  static open(file: string): TreeStore | null {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const db = new Database(file, { create: true, strict: true });
    try {
      db.run("PRAGMA locking_mode = EXCLUSIVE");
      db.run("PRAGMA journal_mode = WAL");
      db.run("PRAGMA synchronous = NORMAL");
      db.run("CREATE TABLE IF NOT EXISTS facts (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
      db.run(`CREATE TABLE IF NOT EXISTS entries (
        path TEXT PRIMARY KEY, kind TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, sha256 TEXT, stamp TEXT, parts TEXT,
        reason TEXT, run INTEGER NOT NULL DEFAULT 0, local TEXT, inode TEXT, state TEXT) WITHOUT ROWID`);
      db.run("CREATE INDEX IF NOT EXISTS entries_inode ON entries(inode) WHERE inode IS NOT NULL");
      db.run("CREATE TABLE IF NOT EXISTS folders (path TEXT PRIMARY KEY) WITHOUT ROWID");
      db.run("CREATE TABLE IF NOT EXISTS problems (path TEXT PRIMARY KEY, reason TEXT NOT NULL) WITHOUT ROWID");
      const run = Number(db.query<{ value: string }, []>("SELECT value FROM facts WHERE key = 'run'").get()?.value ?? 0) + 1;
      db.run("INSERT OR REPLACE INTO facts VALUES ('run', ?)", [String(run)]);
      db.run("DELETE FROM folders");
      db.run("DELETE FROM problems");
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
  /** Ends the work for good: the state is no longer needed. */
  static remove(file: string) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true });
  }
  /** `Database.query` keeps the compiled statement of each text. */
  #query<Row = unknown>(sql: string) {
    return this.#db.query<Row, SQLQueryBindings[]>(sql);
  }
  transaction<T>(run: () => T): T {
    return this.#db.transaction(run)();
  }
  fact(key: string): string | undefined {
    return this.#query<{ value: string }>("SELECT value FROM facts WHERE key = ?").get(key)?.value;
  }
  setFact(key: string, value: string | undefined) {
    if (value === undefined) this.#query("DELETE FROM facts WHERE key = ?").run(key);
    else this.#query("INSERT OR REPLACE INTO facts VALUES (?, ?)").run(key, value);
  }
  get(path: string): TreeRow | null {
    return this.#query<TreeRow>("SELECT * FROM entries WHERE path = ?").get(path);
  }
  put(path: string, row: Partial<Omit<TreeRow, "path" | "run">> & Pick<TreeRow, "kind">) {
    this.#query(
      `INSERT OR REPLACE INTO entries (path, kind, size, sha256, stamp, parts, reason, run, local, inode, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      path,
      row.kind,
      row.size ?? 0,
      row.sha256 ?? null,
      row.stamp ?? null,
      row.parts ?? null,
      row.reason ?? null,
      this.run,
      row.local ?? null,
      row.inode ?? null,
      row.state ?? null,
    );
  }
  clear() {
    this.#db.run("DELETE FROM entries");
  }
  setState(path: string, state: string) {
    this.#query("UPDATE entries SET state = ? WHERE path = ?").run(state, path);
  }
  /** Marks everything below a folder as out of reach and returns how many files that are. */
  block(folder: string): number {
    // "0" is the character after "/", so the range is exactly what lies below the folder.
    const below = [`${folder}/`, `${folder}0`];
    this.#query("UPDATE entries SET state = 'blocked' WHERE path > ? AND path < ?").run(...below);
    this.#query("UPDATE entries SET state = 'blocked' WHERE path = ?").run(folder);
    return this.#query<{ files: number }>(
      "SELECT count(*) FILTER (WHERE kind = 'file') AS files FROM entries WHERE path > ? AND path < ?",
    ).get(...below)!.files;
  }
  remove(path: string) {
    this.#query("DELETE FROM entries WHERE path = ?").run(path);
  }
  /** Another saved entry that is the same local file or folder. */
  sharing(inode: string, path: string): string | null {
    return this.#query<{ path: string }>("SELECT path FROM entries WHERE inode = ? AND path <> ? LIMIT 1").get(inode, path)?.path ?? null;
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
  problem(path: string, reason: string) {
    this.#query("INSERT OR REPLACE INTO problems VALUES (?, ?)").run(path, reason);
  }
  problems(): { path: string; reason: string }[] {
    return this.#query<{ path: string; reason: string }>("SELECT path, reason FROM problems ORDER BY path").all();
  }
  hasProblem(path: string): boolean {
    return this.#query("SELECT 1 FROM problems WHERE path = ?").get(path) !== null;
  }
  hasProblems(): boolean {
    return this.#query("SELECT 1 FROM problems LIMIT 1").get() !== null;
  }
  /** Rows in path order, a page at a time, so callers may wait and write between pages. */
  *pages(where: "" | "kind = 'file'" | "kind = 'folder'" | "kind = 'missing'", size = 100): Generator<TreeRow[]> {
    let after = "";
    for (;;) {
      const rows = this.#query<TreeRow>(`SELECT * FROM entries WHERE path > ? ${where && `AND ${where}`} ORDER BY path LIMIT ?`).all(
        after,
        size,
      );
      if (rows.length === 0) return;
      yield rows;
      after = rows.at(-1)!.path;
    }
  }
  totals() {
    return this.#query<{ files: number; folders: number; missing: number; bytes: number }>(
      `SELECT count(*) FILTER (WHERE kind = 'file') AS files, count(*) FILTER (WHERE kind = 'folder') AS folders,
        count(*) FILTER (WHERE kind = 'missing') AS missing, coalesce(sum(size) FILTER (WHERE kind = 'file'), 0) AS bytes
       FROM entries`,
    ).get()!;
  }
}
