import { Database } from "bun:sqlite";
import { sql } from "@k2b/cloud";
import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { systemColumns } from "../engine/ddl";
import { formulaSql } from "../engine/formula";
import { type Field, type ListField, readTime, scaleOf, type Table } from "../engine/model";
import { unwrap } from "../engine/rsql-store";
import { GRIDS_QUERY_BYTES, GridsDbError } from "../engine/store";
import { type BaseCaller, baseMemberPermission } from "./access";
import { openBase } from "./bases";
import { actorIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";
import { nameOf, positionOf, type SqlToken, significant, tokenize, withoutComments } from "./sql-text";

/**
 * The SQL console of a Grids v2 base (slice 13): it reads the base's tables, never changes them. Whoever may read the
 * base may use it. Each table appears under its own name as a read view: every field under its name, sums and
 * read-time formulas included. Trash, history, files and Grids' own tables stay out of reach: the console refuses
 * their names before rsql, which itself runs only read-only statements. A run ends after 30 s and returns at most
 * 1 MiB of rows; a longer result is cut there and says so, so a download holds exactly the rows shown.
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

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const bytesOf = (text: string) => new TextEncoder().encode(text).length;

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
  statement: (limit: number, offset: number) => string;
  /** The query with its own WITH clause but without the read views: what `diagnose` prepares against their columns. */
  local: string;
  tables: Table[];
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
  const used = [...new Set(meaning.map(nameOf).filter((n): n is string => !!n && byName.has(n) && !own.has(n)))].map((n) => byName.get(n)!);
  const views = used.map((t) => `${q(t.name)} AS NOT MATERIALIZED (${readViewSql(t)})`);
  const prefix = views.length || theirs ? `WITH RECURSIVE ${[...views, ...(theirs ? [theirs] : [])].join(", ")} ` : "";
  const statement = (limit: number, offset: number) => `${prefix}SELECT * FROM (${main}) LIMIT ${limit} OFFSET ${offset}`;
  if (bytesOf(statement(PAGE, 0)) + 32 > STATEMENT_MAX_BYTES) return refuse({ code: "too_long" });
  const local = `${theirs ? `WITH RECURSIVE ${theirs} ` : ""}SELECT * FROM (${main})`;
  return { ok: true, data: { statement, local, tables: used, tokens: meaning } };
}

/**
 * What SQLite says about a query rsql refused. rsql answers every statement SQLite cannot run with one generic message
 * and keeps SQLite's own diagnostic back, so the console prepares the query once more, here, against empty tables with
 * the read views' columns in memory: SQLite then names the unknown table, the unknown column or the syntax error. Only
 * on that error path; `null` when the query prepares here too.
 */
export function diagnose(prepared: Pick<Prepared, "local">, tables: readonly Table[]): string | null {
  const db = new Database(":memory:");
  try {
    for (const t of tables) db.run(`CREATE TABLE ${q(t.name)} (${[...new Set(readViewColumns(t))].map(q).join(", ")})`);
    db.prepare(prepared.local).finalize();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : null;
  } finally {
    db.close();
  }
}

/** SQLite's message as a problem with its place in the text the person wrote. */
export function problemOf(
  message: string,
  text: string,
  prepared: Pick<Prepared, "tables" | "tokens">,
  allTables: readonly Table[],
): SqlProblem {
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

/** One page from the base's namespace. A response over the budget is `too_large`; the deadline ends the request. */
async function readPage(object: string, statement: string, signal: AbortSignal): Promise<Page> {
  try {
    const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(object, { signal });
    const result = await db.query.run({ sql: statement, params: [] });
    // a base whose namespace is briefly away (a restore swaps it) is unavailable, not a broken query
    if (!result.ok && result.status === 404) throw new GridsDbError("the base is not available right now", "unavailable");
    if (!result.ok && result.error.error === "sql_timeout") throw new GridsDbError("deadline", "timeout");
    const body = unwrap(result, "sql") as Partial<Page>;
    if (!Array.isArray(body.data) || !Array.isArray(body.columns)) throw new GridsDbError("rsql answered without columns", "unavailable");
    return { data: body.data, columns: body.columns };
  } catch (error) {
    if (error instanceof RsqlTransportError)
      throw new GridsDbError(error.code, error.code === "rsql_limit" ? "too_large" : signal.aborted ? "timeout" : "unavailable");
    if (signal.aborted) throw new GridsDbError("deadline", "timeout");
    throw error;
  }
}

/**
 * Runs a query and keeps it in the person's last runs. Pages of up to 2,000 rows follow each other until the result
 * ends, 1 MiB of rows is reached or 30 s have passed; a page over the response budget is asked again in halves.
 * Refusals of the text and SQLite's errors are an outcome, not a failed request: they come with their place.
 */
export async function runSql(baseId: string, text: string, caller: BaseCaller): Promise<Result<SqlOutcome>> {
  const opened = await openBase(baseId, caller, "read");
  if (!opened.ok) return opened;
  const base = opened.data;
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const prepared = prepareSql(base.schema.tables, text);
  let outcome: SqlOutcome;
  if (!prepared.ok) outcome = { outcome: "error", problem: prepared.error, ms: ms() };
  else {
    const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
    const rows: unknown[][] = [];
    let columns: string[] = [];
    let bytes = 2;
    let truncated: SqlRows["truncated"] = null;
    let size = PAGE;
    let problem: SqlProblem | null = null;
    for (;;) {
      let page: Page;
      try {
        page = await readPage(base.store.name, prepared.data.statement(size, rows.length), deadline);
      } catch (error) {
        if (!(error instanceof GridsDbError)) throw error;
        if (error.code === "too_large" && size > 1) {
          size = Math.ceil(size / 2);
          continue;
        }
        if (error.code === "timeout" && rows.length > 0) truncated = "time";
        else if (error.code === "too_large") problem = { code: "row_too_large" };
        else if (error.code === "timeout") problem = { code: "timeout" };
        else if (error.code === "unavailable") return fail(err.unavailable("The base cannot be read right now. Try again."));
        else {
          problem = problemOf(error.message, text, prepared.data, base.schema.tables);
          const said = problem.code === "sql" ? diagnose(prepared.data, base.schema.tables) : null;
          if (said) problem = problemOf(said, text, prepared.data, base.schema.tables);
        }
        break;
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
    outcome = problem
      ? { outcome: "error", problem, ms: ms() }
      : {
          outcome: "rows",
          columns: columns.map((name, i) => columnOf(name, rows, i, prepared.data.tables)),
          rows,
          bytes,
          ms: ms(),
          truncated,
        };
  }
  await keepRun(baseId, actorIdOf(caller.actor), text, outcome);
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
async function keepRun(baseId: string, owner: string, text: string, outcome: SqlOutcome) {
  await sql`
    WITH kept AS (
      INSERT INTO grids.v2_sql_runs (base_id, owner, sql, summary)
      VALUES (${baseId}::uuid, ${owner}, ${text}, ${JSON.stringify(summaryOf(outcome))}::text::jsonb)
      RETURNING id
    )
    DELETE FROM grids.v2_sql_runs WHERE id IN (
      SELECT id FROM grids.v2_sql_runs WHERE base_id = ${baseId}::uuid AND owner = ${owner}
      ORDER BY id DESC OFFSET ${RUNS_KEPT - 1}
    ) AND id NOT IN (SELECT id FROM kept)`;
}

/** Only who may read the base has runs and saved queries in it; the base itself is not opened. */
const member = async (baseId: string, caller: BaseCaller): Promise<Result<string>> =>
  (await baseMemberPermission(baseId, caller)) === "none" ? fail(err.notFound("Base")) : ok(actorIdOf(caller.actor));

/** The person's last runs in the base, newest first. */
export async function listRuns(baseId: string, caller: BaseCaller): Promise<Result<SqlRun[]>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const rows = await sql<{ id: string; sql: string; ran_at: Date; summary: SqlRunSummary }[]>`
    SELECT id::text, sql, ran_at, summary FROM grids.v2_sql_runs
    WHERE base_id = ${baseId}::uuid AND owner = ${owner.data} ORDER BY id DESC LIMIT ${RUNS_KEPT}`;
  return ok(rows.map((row) => ({ id: row.id, sql: row.sql, at: row.ran_at.toISOString(), summary: row.summary })));
}

type SavedRow = { id: string; name: string; sql: string; rows: number | null; updated_at: Date };
const savedOf = (row: SavedRow): SavedSql => ({
  id: row.id,
  name: row.name,
  sql: row.sql,
  rows: row.rows,
  updatedAt: row.updated_at.toISOString(),
});

/** The person's saved queries in the base, the last changed first. */
export async function listSaved(baseId: string, caller: BaseCaller): Promise<Result<SavedSql[]>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const rows = await sql<SavedRow[]>`
    SELECT id::text, name, sql, rows, updated_at FROM grids.v2_sql_saved
    WHERE base_id = ${baseId}::uuid AND owner = ${owner.data} ORDER BY updated_at DESC, id LIMIT ${SAVED_MAX}`;
  return ok(rows.map(savedOf));
}

export type SavedInput = { name: string; sql: string; rows?: number | null };

const savedIssue = (input: Partial<SavedInput>) =>
  input.name !== undefined && (!input.name.trim() || input.name.trim().length > SAVED_NAME_MAX)
    ? `a name has 1 to ${SAVED_NAME_MAX} characters`
    : input.sql !== undefined && (!input.sql.trim() || bytesOf(input.sql) > SQL_MAX_BYTES)
      ? `a query has 1 to ${SQL_MAX_BYTES} bytes`
      : null;

/** Saves a query for the person; a person keeps at most 100 in a base. */
export async function saveSql(baseId: string, input: SavedInput, caller: BaseCaller): Promise<Result<SavedSql>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const issue = savedIssue(input);
  if (issue) return fail(err.badInput(issue));
  const [row] = await sql<SavedRow[]>`
    INSERT INTO grids.v2_sql_saved (base_id, owner, name, sql, rows)
    SELECT ${baseId}::uuid, ${owner.data}, ${input.name.trim()}, ${input.sql}, ${input.rows ?? null}
    WHERE (SELECT count(*) FROM grids.v2_sql_saved WHERE base_id = ${baseId}::uuid AND owner = ${owner.data}) < ${SAVED_MAX}
    RETURNING id::text, name, sql, rows, updated_at`;
  return row
    ? ok(savedOf(row))
    : fail({ code: "SAVED_FULL", message: `A person keeps at most ${SAVED_MAX} saved queries in a base.`, status: 409 });
}

/** Renames a saved query or replaces its text; only its owner can. */
export async function changeSaved(baseId: string, id: string, input: Partial<SavedInput>, caller: BaseCaller): Promise<Result<SavedSql>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const issue = savedIssue(input);
  if (issue) return fail(err.badInput(issue));
  const [row] = await sql<SavedRow[]>`
    UPDATE grids.v2_sql_saved SET
      name = coalesce(${input.name?.trim() ?? null}, name),
      sql = coalesce(${input.sql ?? null}, sql),
      rows = CASE WHEN ${input.rows !== undefined} THEN ${input.rows ?? null}::integer ELSE rows END,
      updated_at = now()
    WHERE id = ${id}::uuid AND base_id = ${baseId}::uuid AND owner = ${owner.data}
    RETURNING id::text, name, sql, rows, updated_at`;
  return row ? ok(savedOf(row)) : fail(err.notFound("Saved query"));
}

/** Forgets a saved query; only its owner can. */
export async function deleteSaved(baseId: string, id: string, caller: BaseCaller): Promise<Result<void>> {
  const owner = await member(baseId, caller);
  if (!owner.ok) return owner;
  const deleted = await sql`
    DELETE FROM grids.v2_sql_saved WHERE id = ${id}::uuid AND base_id = ${baseId}::uuid AND owner = ${owner.data} RETURNING id`;
  return deleted.length ? ok(undefined) : fail(err.notFound("Saved query"));
}
