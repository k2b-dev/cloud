import { existsSync } from "node:fs";
import { sql } from "@k2b/cloud";
import { appAssetPath, type RequestActor } from "@k2b/cloud/server";
import { logger, toPgTextArray } from "@k2b/cloud/services";
import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { systemColumns } from "../engine/ddl";
import { formulaSql } from "../engine/formula";
import { type Field, type ListField, readTime, scaleOf, type Table } from "../engine/model";
import { unwrap } from "../engine/rsql-store";
import { GRIDS_QUERY_BYTES, GridsDbError } from "../engine/store";
import { type BaseCaller, memberBase, requireBase } from "./access";
import { openBase } from "./bases";
import { actorIdOf, ownActorIds } from "./people";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";
import type { SqlCheckInput, SqlCheckOutput } from "./sql-check";
import { nameOf, positionOf, type SqlToken, significant, tokenize, withoutComments } from "./sql-text";

/**
 * The SQL console of a Grids v2 base (slice 13): it reads the base's tables, never changes them. Whoever may read the
 * base may use it. Each table appears under its own name as a read view: every field under its name, sums and
 * read-time formulas included. Trash, history, files and Grids' own tables stay out of reach: SQLite itself checks
 * what a query reads before it reaches the base (`sql-check.ts`), and rsql runs only read-only statements. A run ends
 * after 30 s and returns at most 1 MiB of rows; a longer result is cut there and says so, so a download holds exactly
 * the rows shown.
 */

/** A query's text: as long as the editor keeps it and a saved query holds it. */
export const SQL_MAX_BYTES = 16_384;
/** rsql's limit of one statement, read views in front included. */
const STATEMENT_MAX_BYTES = 65_536;
/** Rows a run returns at most: rsql's per-response row ceiling. */
const PAGE = 2_000;
/** A person's last runs in a base. */
export const RUNS_KEPT = 50;
/** Saved queries a person keeps in a base; the side list shows them all. */
export const SAVED_MAX = 100;
export const SAVED_NAME_MAX = 120;
/** Encoded bytes of one page of saved queries or runs: a few whole long texts, every short list at once. */
export const LIST_BYTES = 131_072;
/** The check of a query compiles it in milliseconds; a query built to make compiling grow is stopped here. */
export const SQL_CHECK_MS = 3_000;
/** How much of what a failed check printed its reason keeps. */
const CHECK_REASON_CHARS = 500;

const log = logger("grids:v2-sql");

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");

// --- read views ------------------------------------------------------------------------------------------------------

const FINALISE_COLUMNS = ["state", "finalised_at", "finalised_by"];

/** The columns of a table's read view, in order. */
const readViewColumns = (t: Table): string[] => [
  "id",
  ...t.fields.map((f) => f.name),
  ...(t.rules.finalise ? FINALISE_COLUMNS : []),
  ...systemColumns.filter((c) => c !== "id"),
];

/**
 * A table as the console reads it: the record id, every field in the table's order (a reference sum from its side
 * table, a read-time formula worked out), the finalise columns, then the stamps. The physical table stays reachable
 * only through `main.`, which the console refuses in a query.
 */
export function readViewSql(t: Table): string {
  const refsums = new Set(t.fields.filter((f) => f.type === "refsum").map((f) => f.name));
  const col = (name: string) => (refsums.has(name) ? `s.${q(name)}` : `r.${q(name)}`);
  const fields = t.fields.map((f) =>
    f.type === "refsum"
      ? `s.${q(f.name)} AS ${q(f.name)}`
      : readTime(t, f)
        ? `${formulaSql(f, t.fields as (Field | ListField)[], col)} AS ${q(f.name)}`
        : `r.${q(f.name)}`,
  );
  const finalise = t.rules.finalise ? FINALISE_COLUMNS.map((c) => `r.${c}`) : [];
  const stamps = systemColumns.filter((c) => c !== "id").map((c) => `r.${c}`);
  const join = refsums.size ? ` LEFT JOIN main.${q(`grids_sums_${t.name}`)} s ON s.id = r.id` : "";
  return `SELECT r.id, ${[...fields, ...finalise, ...stamps].join(", ")} FROM main.${q(t.name)} r${join}`;
}

// --- the query -------------------------------------------------------------------------------------------------------

/** Names the console never reads: SQLite's schema names and catalogue, functions that reach outside the base. */
const REFUSED_NAMES = new Set(["main", "temp", "dbstat", "load_extension", "readfile", "writefile", "edit", "fts5vocab"]);
const REFUSED_PREFIXES = ["grids_", "sqlite_", "pragma_"];

export type SqlProblemCode =
  | "empty"
  | "too_long"
  | "read_only"
  | "one_statement"
  | "internal"
  | "unknown_table"
  | "unknown_column"
  | "unknown_function"
  | "ambiguous_column"
  | "syntax"
  | "row_too_large"
  | "timeout"
  | "too_complex"
  | "sql";

/** Why a query did not run, with the place in its text when one is known (line and character from 1). */
export type SqlProblem = {
  code: SqlProblemCode;
  /** The name or token the problem is about. */
  name?: string;
  line?: number;
  column?: number;
  /** A name of the base that is probably meant. */
  suggestion?: string;
  /** SQLite's own words, for problems without a code of their own. */
  detail?: string;
};

export type SqlColumn = {
  name: string;
  /** SQLite's storage class of the column's first value; `null` when every value is empty. */
  type: "INTEGER" | "REAL" | "TEXT" | null;
  /** A field of the base stores this column as a scaled integer: `scale` digits after the point, money in its currency. */
  scale?: number;
  currency?: string;
};

export type SqlRows = {
  outcome: "rows";
  columns: SqlColumn[];
  rows: unknown[][];
  /** Encoded size of the rows returned. */
  bytes: number;
  ms: number;
  /** The result was cut at the byte budget or at the time limit; more rows exist. */
  truncated: "bytes" | "time" | null;
};
export type SqlFailed = { outcome: "error"; problem: SqlProblem; ms: number };
export type SqlOutcome = SqlRows | SqlFailed;

type Prepared = {
  /** The query's own WITH tables, without the keyword; empty without them. */
  theirs: string;
  /** The query's main statement, from its first SELECT or VALUES outside parentheses. */
  main: string;
  /** The names of the query's own WITH tables: no read view takes them. */
  own: ReadonlySet<string>;
  /** The tables of the base the text names anywhere, in a string too: their views always go in front. */
  named: Table[];
  tokens: SqlToken[];
};
/** A prepared statement, or why the text is refused: a refusal is part of the outcome, not a service error. */
type Prepare = { ok: true; data: Prepared } | { ok: false; error: SqlProblem };
const refuse = (error: SqlProblem): Prepare => ({ ok: false, error });

const at = (text: string, token: SqlToken | undefined): Pick<SqlProblem, "line" | "column"> => (token ? positionOf(text, token.start) : {});

/** Edit distance, bounded: names further apart than `max` are not suggested. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length]!;
}

/** The name of `names` closest to `name`, at most two edits away. */
export function closest(name: string, names: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  for (const candidate of names) {
    const d = distance(name.toLowerCase(), candidate.toLowerCase(), 2);
    if (d > 0 && d < bestDistance) [best, bestDistance] = [candidate, d];
  }
  return best;
}

/**
 * The statement the console sends for `text`: comments gone, a closing `;` dropped, the read views of the tables it
 * names in front, and the query itself in a subquery, so the console can fetch it page by page. A query that names
 * something outside the read views is refused with the place it does so.
 */
export function prepareSql(tables: readonly Table[], text: string): Prepare {
  if (!text.trim()) return refuse({ code: "empty" });
  if (bytesOf(text) > SQL_MAX_BYTES) return refuse({ code: "too_long" });
  const tokens = tokenize(text);
  let meaning = significant(tokens);
  const last = meaning[meaning.length - 1];
  if (last?.kind === "op" && last.text === ";") meaning = meaning.slice(0, -1);
  const head = meaning[0];
  const headWord = head && nameOf(head);
  if (!head) return refuse({ code: "empty" });
  if (head.kind !== "word" || (headWord !== "select" && headWord !== "with" && headWord !== "values"))
    return refuse({ code: "read_only", name: head.text, ...at(text, head) });
  const semicolon = meaning.find((t) => t.kind === "op" && t.text === ";");
  if (semicolon) return refuse({ code: "one_statement", ...at(text, semicolon) });
  const byName = new Map(tables.map((t) => [t.name, t]));
  for (const token of meaning) {
    const name = nameOf(token);
    if (!name) continue;
    const search = /^(.+)_search(?:_|$)/.exec(name);
    if (REFUSED_NAMES.has(name) || REFUSED_PREFIXES.some((p) => name.startsWith(p)) || (search && byName.has(search[1]!)))
      return refuse({ code: "internal", name: token.value, ...at(text, token) });
  }

  // The query's own WITH clause: its tables keep their names, and the main statement starts at the first SELECT or
  // VALUES outside parentheses.
  let index = 0;
  let theirs = "";
  const own = new Set<string>();
  if (headWord === "with") {
    index = 1;
    if (nameOf(meaning[1] ?? head) === "recursive") index = 2;
    let depth = 0;
    let expectName = true;
    const start = index;
    for (; index < meaning.length; index++) {
      const token = meaning[index]!;
      if (token.text === "(") depth++;
      else if (token.text === ")") depth--;
      else if (depth === 0 && token.text === ",") expectName = true;
      else if (depth === 0 && expectName && (token.kind === "word" || token.kind === "ident")) {
        own.add(token.value.toLowerCase());
        expectName = false;
      } else if (depth === 0 && (nameOf(token) === "select" || nameOf(token) === "values")) break;
    }
    if (index >= meaning.length || index === start) return refuse({ code: "syntax", ...at(text, meaning[meaning.length - 1]) });
    theirs = withoutComments(tokens.filter((t) => t.start >= meaning[start]!.start && t.end <= meaning[index - 1]!.end));
  }
  const main = withoutComments(tokens.filter((t) => t.start >= meaning[index]!.start && t.end <= meaning[meaning.length - 1]!.end));
  const words = new Set(meaning.map((t) => (t.kind === "string" ? t.text.slice(1, -1).replaceAll("''", "'") : t.value).toLowerCase()));
  const named = tables.filter((t) => words.has(t.name.toLowerCase()) && !own.has(t.name.toLowerCase()));
  return { ok: true, data: { theirs, main, own, named, tokens: meaning } };
}

const withViews = (views: readonly string[], prepared: Prepared) => {
  const all = [...views, ...(prepared.theirs ? [prepared.theirs] : [])];
  return `${all.length ? `WITH RECURSIVE ${all.join(", ")} ` : ""}SELECT * FROM (${prepared.main})`;
};

/**
 * What `checkStatement` compiles for a query: every read view the query's own WITH leaves free, each reading a stand-in
 * with the view's columns under a name made for this one check, and the query after them exactly as rsql gets it.
 */
export function checkInputOf(prepared: Prepared, tables: readonly Table[]): { input: SqlCheckInput; tableOf: Map<string, Table> } {
  const secret = crypto.randomUUID().replaceAll("-", "");
  const tableOf = new Map(tables.filter((t) => !prepared.own.has(t.name.toLowerCase())).map((t, i) => [`v${secret}_${i}`, t]));
  const views = [...tableOf].map(([source, t]) => `${q(t.name)} AS NOT MATERIALIZED (SELECT * FROM ${q(source)})`);
  const sources = [...tableOf].map(([name, t]) => ({ name, columns: [...new Set(readViewColumns(t))] }));
  return { input: { sources, statement: withViews(views, prepared) }, tableOf };
}

/** Checks a query: SQLite's answer, or `too_complex` when compiling it ran past its bounds. */
export type SqlChecker = (input: SqlCheckInput) => Promise<SqlCheckOutput | "too_complex">;

/** A query SQLite has checked: the statement rsql runs page by page, and the tables it reads. */
export type Admitted = { statement: (limit: number, offset: number) => string; tables: Table[] };

/**
 * A prepared query checked by SQLite (`sql-check.ts`): the statement with the read views of every table the query
 * reads in front, or why it may not run. A query SQLite cannot compile is refused here with SQLite's own message, so
 * the base never sees it.
 */
export async function admitSql(
  text: string,
  prepared: Prepared,
  tables: readonly Table[],
  check: SqlChecker,
): Promise<{ ok: true; data: Admitted } | { ok: false; error: SqlProblem }> {
  const { input, tableOf } = checkInputOf(prepared, tables);
  const checked = await check(input);
  if (checked === "too_complex") return { ok: false, error: { code: "too_complex" } };
  if (!checked.ok)
    return { ok: false, error: "outside" in checked ? { code: "internal" } : problemOf(checked.message, text, prepared, tables) };
  const used = new Set([...prepared.named, ...checked.read.map((source) => tableOf.get(source)!)]);
  const read = tables.filter((t) => used.has(t));
  const prefix = withViews(
    read.map((t) => `${q(t.name)} AS NOT MATERIALIZED (${readViewSql(t)})`),
    prepared,
  );
  const statement = (limit: number, offset: number) => `${prefix} LIMIT ${limit} OFFSET ${offset}`;
  if (bytesOf(statement(PAGE, 0)) + 32 > STATEMENT_MAX_BYTES) return { ok: false, error: { code: "too_long" } };
  return { ok: true, data: { statement, tables: read } };
}

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const CheckOutput = z.union([
  z.object({ ok: z.literal(true), read: z.array(z.string()) }),
  z.object({ ok: z.literal(false), message: z.string() }),
  z.object({ ok: z.literal(false), outside: z.string() }),
]);

/**
 * `checkStatement` in its own process: SIGKILL ends even a compile that keeps growing, and the process bounds SQLite's
 * memory without touching this one's. The process gets the query on stdin and no environment.
 */
/** The start of what a process prints, at most `max` bytes: the rest is not read, and the stream is let go. */
const startOf = async (stream: ReadableStream<Uint8Array>, max: number): Promise<string> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max));
};

/**
 * Checks a query in a process of its own (`sql-check.worker.js`), ended after `SQL_CHECK_MS`. `program` replaces the
 * worker in tests.
 */
export const checkInProcess =
  (signal: AbortSignal, program?: string): SqlChecker =>
  async (input) => {
    const bound = AbortSignal.any([signal, AbortSignal.timeout(SQL_CHECK_MS)]);
    bound.throwIfAborted();
    // the program resolves from APP_DIR (or the working directory) in the source tree and from the bundle in an image
    program ??= appAssetPath("sql-check.worker.js");
    if (!existsSync(program)) throw new GridsDbError(`the query check cannot start: ${program} is missing`, "unavailable");
    const child = Bun.spawn([process.execPath, "--no-env-file", program], {
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
      env: {},
    });
    const stop = () => child.kill("SIGKILL");
    bound.addEventListener("abort", stop, { once: true });
    try {
      // what it says on stderr is only its reason: a bounded start, however much it prints
      const [status, out, said] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        startOf(child.stderr, 4 * CHECK_REASON_CHARS),
      ]);
      signal.throwIfAborted();
      if (bound.aborted) return "too_complex";
      const parsed = status === 0 ? CheckOutput.safeParse(jsonOf(out)) : undefined;
      if (!parsed?.success) {
        // the reason names the process: how it ended and the start of what it said
        const ended = child.signalCode ? `signal ${child.signalCode}` : `exit code ${status}`;
        const words = said.trim().slice(0, CHECK_REASON_CHARS);
        throw new GridsDbError(`the query check ended with ${ended}${words ? `: ${words}` : " and no answer"}`, "unavailable");
      }
      return parsed.data;
    } finally {
      bound.removeEventListener("abort", stop);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
    }
  };

/** SQLite's message as a problem with its place in the text the person wrote. */
export function problemOf(message: string, text: string, prepared: Pick<Prepared, "tokens">, allTables: readonly Table[]): SqlProblem {
  const find = (name: string) => prepared.tokens.find((t) => nameOf(t) === name.toLowerCase());
  const found = (code: SqlProblemCode, name: string, names: Iterable<string>): SqlProblem => ({
    code,
    name,
    ...at(text, find(name)),
    ...(closest(name, names) ? { suggestion: closest(name, names) } : {}),
  });
  const fieldNames = () =>
    new Set(allTables.flatMap((t) => [...systemColumns, ...t.fields.map((f) => f.name), ...(t.rules.finalise ? ["state"] : [])]));
  let match = /no such table: (?:main\.)?(\S+)/.exec(message);
  if (match)
    return found(
      "unknown_table",
      match[1]!,
      allTables.map((t) => t.name),
    );
  match = /no such column: (\S+)/.exec(message);
  if (match) {
    const name = match[1]!.split(".").pop()!;
    return found("unknown_column", name, fieldNames());
  }
  match = /no such function: (\S+)/.exec(message);
  if (match) return { code: "unknown_function", name: match[1]!, ...at(text, find(match[1]!)) };
  match = /ambiguous column name: (\S+)/.exec(message);
  if (match) {
    const name = match[1]!.split(".").pop()!;
    return { code: "ambiguous_column", name, ...at(text, find(name)) };
  }
  match = /near "((?:[^"]|"")*)": syntax error/.exec(message);
  if (match) {
    const near = match[1]!.replaceAll('""', '"');
    const token = prepared.tokens.find((t) => t.text === near);
    // A word not in the text is the wrapper around it: the query ended too early.
    return token ? { code: "syntax", name: near, ...at(text, token) } : { code: "syntax", ...positionOf(text, text.trimEnd().length) };
  }
  // SQLite's own bounds on one statement, and the check process's memory
  if (/out of memory|too many references|too large|too many terms|at most \d+ tables|stack overflow/i.test(message))
    return { code: "too_complex" };
  if (/incomplete input/.test(message)) return { code: "syntax", ...positionOf(text, text.trimEnd().length) };
  if (/sql_not_read_only|sql_forbidden|not authorized/.test(message)) return { code: "read_only" };
  if (/sql_timeout|deadline/.test(message)) return { code: "timeout" };
  return { code: "sql", detail: message.replace(/^[a-z_]+: /, "").replace(/^query execution failed: /, "") };
}

/** The storage class of the first value that has one. */
const typeOf = (rows: readonly unknown[][], index: number): SqlColumn["type"] => {
  for (const row of rows) {
    const value = row[index];
    if (typeof value === "number") return Number.isInteger(value) ? "INTEGER" : "REAL";
    if (typeof value === "string") return "TEXT";
    if (typeof value === "boolean") return "INTEGER";
  }
  return null;
};

/** A column that has the name of a scaled field of a table the query reads carries its scale (and currency). */
const columnOf = (name: string, rows: readonly unknown[][], index: number, tables: readonly Table[]): SqlColumn => {
  const column: SqlColumn = { name, type: typeOf(rows, index) };
  for (const t of tables) {
    const f = t.fields.find((x) => x.name === name);
    if (!f || !["decimal", "money", "sum", "refsum"].includes(f.type)) continue;
    const scale = scaleOf(f);
    const currency = f.type === "money" ? f.currency : "currency" in f ? f.currency : undefined;
    if (scale > 0) column.scale = scale;
    if (currency) column.currency = currency;
    break;
  }
  return column;
};

type Page = { data: Record<string, unknown>[]; columns: string[] };

/** One page from the base's namespace. A response over a budget is `too_large`; the deadline ends the request. */
async function readPage(object: string, statement: string, signal: AbortSignal): Promise<Page> {
  try {
    const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(object, { signal });
    const result = await db.query.run({ sql: statement, params: [] });
    // a base whose namespace is briefly away (a restore swaps it) is unavailable, not a broken query
    if (!result.ok && result.status === 404) throw new GridsDbError("the base is not available right now", "unavailable");
    if (!result.ok && result.error.error === "sql_timeout") throw new GridsDbError("deadline", "timeout");
    // rsql's own response limit is a page too large, like the client's budget: the page is asked again in halves
    if (!result.ok && (result.status === 413 || result.error.error === "sql_limit_exceeded"))
      throw new GridsDbError("the page is over rsql's response limit", "too_large");
    const body = unwrap(result, "sql") as Partial<Page>;
    if (!Array.isArray(body.data) || !Array.isArray(body.columns)) throw new GridsDbError("rsql answered without columns", "unavailable");
    return { data: body.data, columns: body.columns };
  } catch (error) {
    if (error instanceof RsqlTransportError)
      throw new GridsDbError(error.code, error.code === "rsql_limit" ? "too_large" : signal.aborted ? "timeout" : "unavailable");
    if (signal.aborted && !(error instanceof GridsDbError)) throw new GridsDbError("deadline", "timeout");
    throw error;
  }
}

/** Pages of up to 2,000 rows until the result ends, 1 MiB of rows is reached or the deadline passes. */
async function readRows(
  object: string,
  text: string,
  prepared: Prepared,
  admitted: Admitted,
  deadline: AbortSignal,
  ms: () => number,
): Promise<SqlOutcome | "unavailable"> {
  const rows: unknown[][] = [];
  let columns: string[] = [];
  let bytes = 2;
  let truncated: SqlRows["truncated"] = null;
  let size = PAGE;
  for (;;) {
    let page: Page;
    try {
      page = await readPage(object, admitted.statement(size, rows.length), deadline);
    } catch (error) {
      if (!(error instanceof GridsDbError)) throw error;
      if (error.code === "too_large" && size > 1) {
        size = Math.ceil(size / 2);
        continue;
      }
      if (error.code === "timeout" && rows.length > 0) {
        truncated = "time";
        break;
      }
      if (error.code === "unavailable") return "unavailable";
      const problem: SqlProblem =
        error.code === "too_large"
          ? { code: "row_too_large" }
          : error.code === "timeout"
            ? { code: "timeout" }
            : problemOf(error.message, text, prepared, admitted.tables);
      return { outcome: "error", problem, ms: ms() };
    }
    // SQLite names the columns of the wrapping subquery apart (`name`, `name:1`), so every column has its own key
    if (rows.length === 0) columns = page.columns;
    for (const record of page.data) {
      const row = columns.map((name) => record[name] ?? null);
      const rowBytes = bytesOf(JSON.stringify(row)) + 1;
      if (bytes + rowBytes > GRIDS_QUERY_BYTES) {
        truncated = "bytes";
        break;
      }
      bytes += rowBytes;
      rows.push(row);
    }
    if (truncated || page.data.length < size) break;
  }
  return {
    outcome: "rows",
    columns: columns.map((name, i) => columnOf(name, rows, i, admitted.tables)),
    rows,
    bytes,
    ms: ms(),
    truncated,
  };
}

/**
 * Runs a query and keeps it in the person's last runs. SQLite checks the query in a separate process first; then
 * pages of up to 2,000 rows follow each other until the result ends, 1 MiB of rows is reached or 30 s have passed; a
 * page over a response budget is asked again in halves. Refusals of the text and SQLite's errors are an outcome, not a
 * failed request: they come with their place. When `signal` ends (the person left), the run stops and is not kept.
 */
export async function runSql(
  baseId: string,
  text: string,
  caller: BaseCaller,
  signal: AbortSignal = new AbortController().signal,
): Promise<Result<SqlOutcome>> {
  const opened = await openBase(baseId, caller, "read");
  if (!opened.ok) return opened;
  const base = opened.data;
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const stopped = () => fail(err.unavailable("The run was stopped."));
  const unavailable = () => fail(err.unavailable("The base cannot be read right now. Try again."));
  const prepared = prepareSql(base.schema.tables, text);
  let outcome: SqlOutcome;
  if (!prepared.ok) outcome = { outcome: "error", problem: prepared.error, ms: ms() };
  else {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs)]);
    let admitted: Awaited<ReturnType<typeof admitSql>>;
    try {
      admitted = await admitSql(text, prepared.data, base.schema.tables, checkInProcess(deadline));
    } catch (error) {
      if (signal.aborted) return stopped();
      if (deadline.aborted) admitted = { ok: false, error: { code: "timeout" } };
      else if (error instanceof GridsDbError) {
        log.error("SQL console query check failed", { baseId, error });
        return unavailable();
      } else throw error;
    }
    if (!admitted.ok) outcome = { outcome: "error", problem: admitted.error, ms: ms() };
    else {
      const read = await readRows(base.store.name, text, prepared.data, admitted.data, deadline, ms);
      if (read === "unavailable") return signal.aborted ? stopped() : unavailable();
      outcome = read;
    }
  }
  if (signal.aborted) return stopped();
  // an empty text or one over the editor's limit is no run to come back to
  if (text.trim() && bytesOf(text) <= SQL_MAX_BYTES) await keepRun(baseId, caller.actor, text, outcome);
  return ok(outcome);
}

// --- the person's runs and saved queries -----------------------------------------------------------------------------

/** What the list of runs shows of one: rows, time and size, or the line of its error. */
export type SqlRunSummary =
  | { outcome: "rows"; rows: number; ms: number; bytes: number; truncated: SqlRows["truncated"] }
  | { outcome: "error"; code: SqlProblemCode; line?: number; ms: number };
export type SqlRun = { id: string; sql: string; at: string; summary: SqlRunSummary };
export type SavedSql = { id: string; name: string; sql: string; rows: number | null; updatedAt: string };

const summaryOf = (outcome: SqlOutcome): SqlRunSummary =>
  outcome.outcome === "rows"
    ? { outcome: "rows", rows: outcome.rows.length, ms: outcome.ms, bytes: outcome.bytes, truncated: outcome.truncated }
    : {
        outcome: "error",
        code: outcome.problem.code,
        ...(outcome.problem.line ? { line: outcome.problem.line } : {}),
        ms: outcome.ms,
      };

/** Keeps a run and drops the person's runs beyond the last 50, in one statement. */
async function keepRun(baseId: string, actor: RequestActor, text: string, outcome: SqlOutcome) {
  const owners = await ownActorIds(actor);
  await sql`
    WITH kept AS (
      INSERT INTO grids.sql_runs (base_id, owner, sql, summary)
      VALUES (${baseId}::uuid, ${actorIdOf(actor)}, ${text}, ${JSON.stringify(summaryOf(outcome))}::text::jsonb)
      RETURNING id
    )
    DELETE FROM grids.sql_runs WHERE id IN (
      SELECT id FROM grids.sql_runs WHERE base_id = ${baseId}::uuid AND owner = ANY(${toPgTextArray(owners)}::text[])
      ORDER BY id DESC OFFSET ${RUNS_KEPT - 1}
    ) AND id NOT IN (SELECT id FROM kept)`;
}

/** Only who may read the base has runs and saved queries in it; the base itself is not opened. */
const member = async (baseId: string, caller: BaseCaller, db?: SQL) => {
  const grant = await requireBase(baseId, caller, "read", db, memberBase);
  return grant?.id ? ok({ id: grant.id, owners: toPgTextArray(await ownActorIds(caller.actor, db)) }) : fail(err.notFound("Base"));
};

/** One page of a person's list: as many whole entries as fit `LIST_BYTES` encoded, at least one; `next` continues it. */
export type SqlList<T> = { items: T[]; total: number; next: number | null };

const pageOf = <T>(rows: readonly T[], total: number, after: number): SqlList<T> => {
  const items: T[] = [];
  let bytes = 2;
  for (const item of rows) {
    const size = bytesOf(JSON.stringify(item)) + 1;
    if (items.length > 0 && bytes + size > LIST_BYTES) break;
    bytes += size;
    items.push(item);
  }
  return { items, total, next: after + items.length < total ? after + items.length : null };
};

/** The person's last runs in the base, newest first, from the `after`-th on. */
export async function listRuns(baseId: string, caller: BaseCaller, after = 0): Promise<Result<SqlList<SqlRun>>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  // `r.id` is the number; a bare `id` would be the text the list reads, where "99" comes after "100"
  const rows = await sql<{ id: string; sql: string; ran_at: Date; summary: SqlRunSummary; total: number }[]>`
    SELECT r.id::text, r.sql, r.ran_at, r.summary, count(*) OVER ()::int AS total FROM grids.sql_runs r
    WHERE r.base_id = ${owner.data.id}::uuid AND r.owner = ANY(${owner.data.owners}::text[])
    ORDER BY r.id DESC LIMIT ${RUNS_KEPT} OFFSET ${after}`;
  const runs = rows.map((row) => ({ id: row.id, sql: row.sql, at: row.ran_at.toISOString(), summary: row.summary }));
  return ok(pageOf(runs, rows[0]?.total ?? after, after));
}

type SavedRow = { id: string; name: string; sql: string; rows: number | null; updated_at: Date };
const savedOf = (row: SavedRow): SavedSql => ({
  id: row.id,
  name: row.name,
  sql: row.sql,
  rows: row.rows,
  updatedAt: row.updated_at.toISOString(),
});

/** The person's saved queries in the base, the last changed first, from the `after`-th on. */
export async function listSaved(baseId: string, caller: BaseCaller, after = 0): Promise<Result<SqlList<SavedSql>>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const rows = await sql<(SavedRow & { total: number })[]>`
    SELECT s.id::text, s.name, s.sql, s.rows, s.updated_at, count(*) OVER ()::int AS total FROM grids.sql_saved s
    WHERE s.base_id = ${owner.data.id}::uuid AND s.owner = ANY(${owner.data.owners}::text[])
    ORDER BY s.updated_at DESC, s.id LIMIT ${SAVED_MAX} OFFSET ${after}`;
  return ok(pageOf(rows.map(savedOf), rows[0]?.total ?? after, after));
}

/** One of the person's saved queries in the base, wherever it stands in their list; another person's is not found. */
export async function getSaved(baseId: string, id: string, caller: BaseCaller): Promise<Result<SavedSql>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const [row] = await sql<SavedRow[]>`
    SELECT id::text, name, sql, rows, updated_at FROM grids.sql_saved
    WHERE id = ${id}::uuid AND base_id = ${owner.data.id}::uuid AND owner = ANY(${owner.data.owners}::text[])`;
  return row ? ok(savedOf(row)) : fail(err.notFound("Saved query"));
}

export type SavedInput = { name: string; sql: string; rows?: number | null };

const savedIssue = (input: Partial<SavedInput>) =>
  input.name !== undefined && (!input.name.trim() || input.name.trim().length > SAVED_NAME_MAX)
    ? `a name has 1 to ${SAVED_NAME_MAX} characters`
    : input.sql !== undefined && (!input.sql.trim() || bytesOf(input.sql) > SQL_MAX_BYTES)
      ? `a query has 1 to ${SQL_MAX_BYTES} bytes`
      : null;

/** Saves a query for the person; a person keeps at most 100 in a base, and saves at the same time count one after the other. */
export async function saveSql(baseId: string, input: SavedInput, caller: BaseCaller): Promise<Result<SavedSql>> {
  const { accessSubject: subject } = caller;
  const person = subject.type === "user" ? subject.userId : subject.serviceAccountId;
  return sql.begin(async (tx): Promise<Result<SavedSql>> => {
    // All spellings of the same UUID, and all keys of one person, must take the same lock.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('grids:v2-sql-saved:' || ${baseId}::uuid::text || ':' || ${person}, 0))`;
    const owner = await member(baseId, caller, tx);
    if (!owner.ok) return owner;
    const issue = savedIssue(input);
    if (issue) return fail(err.badInput(issue));
    const [row] = await tx<SavedRow[]>`
      INSERT INTO grids.sql_saved (base_id, owner, name, sql, rows)
      SELECT ${owner.data.id}::uuid, ${actorIdOf(caller.actor)}, ${input.name.trim()}, ${input.sql}, ${input.rows ?? null}
      WHERE (SELECT count(*) FROM grids.sql_saved WHERE base_id = ${owner.data.id}::uuid AND owner = ANY(${owner.data.owners}::text[])) < ${SAVED_MAX}
      RETURNING id::text, name, sql, rows, updated_at`;
    return row
      ? ok(savedOf(row))
      : fail({ code: "SAVED_FULL", message: `A person keeps at most ${SAVED_MAX} saved queries in a base.`, status: 409 });
  });
}

/** Renames a saved query or replaces its text; only its owner can. */
export async function changeSaved(baseId: string, id: string, input: Partial<SavedInput>, caller: BaseCaller): Promise<Result<SavedSql>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const issue = savedIssue(input);
  if (issue) return fail(err.badInput(issue));
  const [row] = await sql<SavedRow[]>`
    UPDATE grids.sql_saved SET
      name = coalesce(${input.name?.trim() ?? null}, name),
      sql = coalesce(${input.sql ?? null}, sql),
      rows = CASE WHEN ${input.rows !== undefined} THEN ${input.rows ?? null}::integer ELSE rows END,
      updated_at = now()
    WHERE id = ${id}::uuid AND base_id = ${owner.data.id}::uuid AND owner = ANY(${owner.data.owners}::text[])
    RETURNING id::text, name, sql, rows, updated_at`;
  return row ? ok(savedOf(row)) : fail(err.notFound("Saved query"));
}

/** Forgets a saved query; only its owner can. */
export async function deleteSaved(baseId: string, id: string, caller: BaseCaller): Promise<Result<void>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const deleted = await sql`
    DELETE FROM grids.sql_saved WHERE id = ${id}::uuid AND base_id = ${owner.data.id}::uuid AND owner = ANY(${owner.data.owners}::text[]) RETURNING id`;
  return deleted.length ? ok(undefined) : fail(err.notFound("Saved query"));
}
