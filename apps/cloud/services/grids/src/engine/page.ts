import type { GridsBase, Row } from "./base";
import { type Field, readTime, stored, type Table } from "./model";
import { allSql, either } from "./schema-sql";
import { GRIDS_QUERY_BYTES, GridsDbError } from "./store";

/**
 * One page of a table as a table view shows it: filtered, ordered and grouped, with each group's count and the sums of
 * its number fields over all its records, not only those on the page. One statement against the base, so a page costs
 * one round trip however many groups and filters it has.
 */

export type PageFilter =
  /** The field holds one of these values (a choice, a reference, a person, Ja/Nein, the record's state). */
  | { field: string; in: (string | number | boolean | null)[] }
  /** The field lies in this range: scaled integers for numbers, ISO strings for dates; either end may be open. */
  | { field: string; min?: number | string; max?: number | string }
  /** The text contains this, ignoring case. */
  | { field: string; contains: string };

export type PageQuery = {
  filters?: PageFilter[];
  search?: string;
  sort?: { field: string; direction: "asc" | "desc" };
  /** Records of the same value stand together, the groups in the order of their values. */
  group?: string;
  offset?: number;
  /**
   * The page after this record: its value in the sort field, its group's value when grouped, and its id, as the last
   * row of the page before gave them. Records written in between do not move what comes next. Not with `offset`.
   */
  after?: PageCursor;
  /**
   * The page's own bound on a date field, beside the person's filters and not counted with them: from `from`
   * (inclusive) until `until` (exclusive), such as the week a calendar shows.
   */
  window?: { field: string; from: string; until: string };
  /**
   * With `group`: at most this many records of each group, the first of each in the order (a board's columns), so one
   * statement reads the start of every group beside their counts and sums. With `after`, the page continues the one
   * group the cursor names. Not with `offset`.
   */
  perGroup?: number;
  /**
   * With `group`: the records of this one group only (a board's column read from its start). A bound of the page
   * itself, beside the person's filters and not counted with them.
   */
  inGroup?: { key: Scalar };
  /**
   * Reads a table page after page, each `after` the place where the one before ended, without a grouping. Texts are
   * ordered by their first `PLACE_CHARS` characters, so that a place always fits in a mark, and the page tells the
   * place of its records (`Page.reading`). It reads no `reversals`.
   */
  reading?: {
    /** The bytes the records may take as JSON: the page ends before the one that goes past them. Without it, it is not cut. */
    room?: number;
    /** What an earlier page counted; without it, the page counts. */
    counted?: { total: number; matching: number };
  };
  limit?: number;
};

/**
 * Where a page continues: the order it belongs to (sort field and direction, grouping) and the last record's place in
 * it. A cursor of another order is refused, so it never skips records silently.
 */
export type PageCursor = {
  field: string;
  direction: "asc" | "desc";
  groupField?: string;
  sort: Scalar;
  group?: Scalar;
  id: number;
};
type Scalar = string | number | boolean | null;

/** Where the next page begins after `row` of a page asked with `query`. */
export const cursorOf = (query: Pick<PageQuery, "sort" | "group">, row: Row): PageCursor => {
  const sort = query.sort ?? { field: "id", direction: "desc" as const };
  return {
    field: sort.field,
    direction: sort.direction,
    ...(query.group ? { groupField: query.group, group: (row[query.group] ?? null) as Scalar } : {}),
    sort: (row[sort.field] ?? null) as Scalar,
    id: Number(row.id),
  };
};

export type PageGroup = { key: unknown; count: number; sums: Record<string, number> };
export type Page = {
  rows: Row[];
  /** Records in the table, and those the filters let through. */
  total: number;
  matching: number;
  /**
   * Whether records follow after the page's last one, in its order: where the next page continues (`cursorOf` its last
   * row). Read with the page, so a record written or deleted since an earlier page never ends the list early.
   */
  more: boolean;
  groups: PageGroup[];
  /** Titles of the records the page's references (and reference groups) point to, by field and record id. */
  titles: Record<string, Record<string, string>>;
  /**
   * The number on the other side of a finalised reversal, by record id: for a reversal on the page the number of the
   * original it cancels, for an original on the page the number of the reversal that cancelled it. Empty for a table
   * without a reversal rule.
   */
  reversals: Record<string, string>;
  /** Only for a page asked with `reading`. */
  reading?: PageReading;
};
export type PageReading = {
  /** The incarnation of the table the page was read from (`grids_table_lifetimes`). */
  tableId: string;
  /** Records the page found within its limit, also those that did not fit in `room`, and whether others follow them. */
  found: number;
  follows: boolean;
  /** The place of every record in `rows`; of the first record found when not even that one fits. A number is text, so it stays exact. */
  places: { id: number; sort: string | number | null }[];
};

/** The platform's page sizes and the bounds that keep one page one cheap statement. */
const PAGE = 100;
export const PAGE_MAX = 1000;
/** The most records of each group a page reads at once: one table page. */
export const PER_GROUP_MAX = PAGE;
const FILTERS_MAX = 20;
const VALUES_MAX = 200;
const OFFSET_MAX = 100_000;
const TEXT_MAX = 200;

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const refuse = (message: string): never => {
  throw new GridsDbError(message, "query");
};

const NUMBER_TYPES = new Set(["integer", "decimal", "money", "sum", "refsum"]);
const isJson = (f: Field) => f.type === "list" || (f.type === "person" && !!f.multiple);
/**
 * A record's title: its table's first text or running-number field. Not exported: other code reads a title through
 * `titleSql`, cut to what a title holds, so no read takes a long text whole into one answer.
 */
const titleField = (t: Table) => t.fields.find((f) => f.type === "text" || f.type === "sequence")?.name;

/**
 * The most characters of a record's title a list reads: what a resource's title may hold anywhere on the platform
 * (Cloud's resource references, `CloudResourceReferenceSchema.title`, as Grids' record refs cut it). A text field
 * holds any length, and one answer is at most `GRIDS_QUERY_BYTES`, so a list of titles never reads one whole.
 */
export const TITLE_CHARS = 500;

/** A table's title in SQL, read through `value` from its title field: a text cut to `TITLE_CHARS`, a running number as it is. */
export const titleSql = (t: Table, value: (field: string) => string): string | undefined => {
  const name = titleField(t);
  if (!name) return undefined;
  return t.fields.find((f) => f.name === name)?.type === "text" ? `substr(${value(name)}, 1, ${TITLE_CHARS})` : value(name);
};

/**
 * What a JSON text costs in rsql's answer, in SQL: rsql writes its answer with Go's JSON encoder, which keeps UTF-8
 * as it is, adds a backslash before `"` and `\`, and writes `<`, `>`, `&`, U+2028 and U+2029 as six-byte escapes.
 */
const wire = (x: string) => {
  const count = (c: string) => `(length(${x}) - length(replace(${x}, ${c}, '')))`;
  return `(length(CAST(${x} AS BLOB)) + ${count(`'"'`)} + ${count(`'\\'`)} + 5 * (${count("'<'")} + ${count("'>'")} + ${count("'&'")}) + 3 * (${count("char(8232)")} + ${count("char(8233)")}))`;
};

/**
 * The room titles share in one answer, before its rows and groups take theirs: the answer's budget
 * (`GRIDS_QUERY_BYTES`) less rsql's frame around the one value a list reads (`{"data":[{"<column>":…}]}`).
 */
const TITLE_ROOM = GRIDS_QUERY_BYTES - 64;

/** The characters of a text a place in the order holds: four bytes each at most, six in JSON, far below a mark's 2,048. */
const PLACE_CHARS = 200;
/** What the records of a page with `reading.room` and their titles take of one answer at most; the rest is for places. */
const READING_ROOM = (GRIDS_QUERY_BYTES * 3) / 4;
/** The same without `reading.room`: records behind it come without their titles, as in a table view. */
const TITLED_ROOM = (GRIDS_QUERY_BYTES * 15) / 16;
/** Columns every record holds: their order needs no place for empty values, so an index on them finds the next page. */
const NEVER_EMPTY = new Set(["id", "revision", "created_at", "updated_at"]);

type Column = { name: string; kind: "number" | "date" | "text" | "choice" | "json" | "id" };

/** The columns a page can read, filter, sort and group by: the record's own and its fields. */
function columns(t: Table): Map<string, Column> {
  const out = new Map<string, Column>();
  out.set("id", { name: "id", kind: "id" });
  out.set("revision", { name: "revision", kind: "number" });
  for (const name of ["created_at", "updated_at"]) out.set(name, { name, kind: "date" });
  for (const name of ["created_by", "updated_by"]) out.set(name, { name, kind: "choice" });
  if (t.rules.finalise) {
    out.set("state", { name: "state", kind: "choice" });
    out.set("finalised_at", { name: "finalised_at", kind: "date" });
    out.set("finalised_by", { name: "finalised_by", kind: "choice" });
  }
  for (const f of t.fields) {
    if (!stored(t, f) && f.type !== "refsum" && !readTime(t, f)) continue;
    const kind: Column["kind"] = isJson(f)
      ? "json"
      : NUMBER_TYPES.has(f.type)
        ? "number"
        : f.type === "date"
          ? "date"
          : f.type === "text" || f.type === "longtext"
            ? "text"
            : "choice";
    out.set(f.name, { name: f.name, kind });
  }
  return out;
}

/**
 * A search as FTS5 phrases, one per word, each of which a record holds: never an FTS expression, so `-`, `"`, `*`,
 * `OR` and `NEAR` are text a person typed, not syntax.
 */
const ftsPhrases = (search: string) =>
  search
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `"${word.replaceAll('"', '""')}"`)
    .join(" ");

export async function tablePage(base: GridsBase, table: string, query: PageQuery): Promise<Page> {
  const t = base.schema.tables.find((x) => x.name === table) ?? refuse(`unknown table ${table}`);
  const cols = columns(t);
  const col = (name: string) => cols.get(name) ?? refuse(`unknown field ${name}`);
  const params: (string | number | null)[] = [];
  const bind = (value: string | number | boolean | null) => {
    params.push(typeof value === "boolean" ? Number(value) : value);
    return "?";
  };

  const filters = query.filters ?? [];
  if (filters.length > FILTERS_MAX) refuse(`at most ${FILTERS_MAX} filters`);
  const where = filters.map((filter) => {
    const c = col(filter.field);
    const ref = q(c.name);
    if ("in" in filter) {
      if (c.kind === "json" || c.kind === "text") refuse(`${c.name} is not filtered by values`);
      if (filter.in.length === 0 || filter.in.length > VALUES_MAX) refuse(`a filter names 1 to ${VALUES_MAX} values`);
      const nulls = filter.in.includes(null);
      const values = filter.in.filter((v) => v !== null);
      const parts = [values.length ? `${ref} IN (${values.map(bind).join(", ")})` : "", nulls ? `${ref} IS NULL` : ""].filter(Boolean);
      return either(parts);
    }
    if ("contains" in filter) {
      if (c.kind !== "text") refuse(`${c.name} is no text`);
      if (!filter.contains || filter.contains.length > TEXT_MAX) refuse(`a text filter has 1 to ${TEXT_MAX} characters`);
      return `instr(lower(${ref}), lower(${bind(filter.contains)})) > 0`;
    }
    if (c.kind !== "number" && c.kind !== "date" && c.kind !== "id") refuse(`${c.name} has no range`);
    const ends = [
      filter.min !== undefined ? `${ref} >= ${bind(filter.min)}` : "",
      filter.max !== undefined ? `${ref} <= ${bind(filter.max)}` : "",
    ].filter(Boolean);
    if (!ends.length) refuse("a range names a minimum or a maximum");
    return allSql(ends);
  });
  if (query.window !== undefined) {
    const c = col(query.window.field);
    if (c.kind !== "date") refuse(`${c.name} is no date`);
    if (!query.window.from || !query.window.until || query.window.from > query.window.until) refuse("a window runs from before until");
    where.push(`(${q(c.name)} >= ${bind(query.window.from)} AND ${q(c.name)} < ${bind(query.window.until)})`);
  }
  if (query.search !== undefined) {
    if (!query.search || query.search.length > TEXT_MAX) refuse(`a search has 1 to ${TEXT_MAX} characters`);
    if (!t.rules.search?.length) refuse(`${table} has no search`);
    const phrases = ftsPhrases(query.search) || refuse("a search names a word");
    where.push(`id IN (SELECT rowid FROM ${q(`${table}_search`)} WHERE ${q(`${table}_search`)} MATCH ${bind(phrases)})`);
  }

  const sort = query.sort ?? { field: "id", direction: "desc" as const };
  const sortColumn = col(sort.field);
  if (sortColumn.kind === "json") refuse(`${sortColumn.name} cannot be sorted`);
  const direction = sort.direction === "asc" ? "ASC" : "DESC";
  const group = query.group === undefined ? undefined : col(query.group);
  if (group && group.kind !== "choice") refuse(`${group.name} cannot group`);
  const reading = query.reading;
  if (reading && group) refuse("a table is read without a grouping");
  const seeks = reading !== undefined && NEVER_EMPTY.has(sortColumn.name);
  // What a page is ordered by is what its places hold: a whole number or a text. A formula on a sum can leave the range
  // of whole numbers on its way (SQLite then goes on with a fraction), so such a value counts by its whole part.
  const sortField = t.fields.find((f) => f.name === sortColumn.name);
  const sortKey =
    reading && sortField && readTime(t, sortField)
      ? `CAST(${q(sortColumn.name)} AS INTEGER)`
      : reading && (sortColumn.kind === "text" || sortColumn.kind === "choice")
        ? `CASE WHEN typeof(${q(sortColumn.name)}) = 'text' THEN substr(${q(sortColumn.name)}, 1, ${PLACE_CHARS}) ELSE ${q(sortColumn.name)} END`
        : q(sortColumn.name);

  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? PAGE)), PAGE_MAX);
  const offset = Math.trunc(query.offset ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > OFFSET_MAX) refuse(`an offset lies between 0 and ${OFFSET_MAX}`);
  const perGroup = query.perGroup;
  if (perGroup !== undefined) {
    if (!group) refuse("records per group need a grouping");
    if (!Number.isSafeInteger(perGroup) || perGroup < 1 || perGroup > PER_GROUP_MAX) refuse(`a group shows 1 to ${PER_GROUP_MAX} records`);
    if (query.offset) refuse("a page of groups continues after a record, not at an offset");
  }

  /**
   * The sort value a cursor continues after. A sum over a reference, and a formula on one, can pass what a JavaScript
   * number holds exactly, and a rounded place lies beside its record: the page would repeat or skip records. A page
   * that is read on gives such a place as text. A cursor made from a row (`cursorOf`) has the rounded number, so the
   * record it names tells its value, as long as it exists.
   */
  const placeSql = ({ sort, id }: PageCursor) => {
    if (sortColumn.kind !== "number") return bind(sort);
    if (typeof sort !== "number" || Number.isSafeInteger(sort)) return `CAST(${bind(sort)} AS INTEGER)`;
    return `coalesce((SELECT ${q(sortColumn.name)} FROM b WHERE id = ${bind(id)}), CAST(${bind(sort)} AS INTEGER))`;
  };
  // Empty values stand last in either direction, in groups as in the order, so a cursor's place is always defined.
  const keys: { expr: string; asc: boolean; at: () => string }[] = [];
  const after = query.after;
  if (after !== undefined) {
    if (query.offset) refuse("a page continues after a record or at an offset, not both");
    if (!Number.isSafeInteger(after.id) || after.id < 1) refuse("a cursor names a record id");
    if (after.field !== sortColumn.name || after.direction !== sort.direction || after.groupField !== group?.name)
      refuse("a cursor continues the order it came from");
    if (!!group !== (after.group !== undefined)) refuse("a cursor names its group exactly when the page is grouped");
    const key = (column: string, asc: boolean, value: Scalar, expr = q(column), at = () => bind(value)) => {
      keys.push({ expr: `(${q(column)} IS NULL)`, asc: true, at: () => bind(value === null ? 1 : 0) });
      if (value !== null) keys.push({ expr, asc, at });
    };
    if (group) key(group.name, true, after.group ?? null);
    key(sortColumn.name, direction === "ASC", after.sort, sortKey, () => placeSql(after));
    keys.push({ expr: "id", asc: direction === "ASC", at: () => bind(after.id) });
  }
  // a page of groups after a record continues that record's group only
  if (perGroup !== undefined && after !== undefined && group) where.push(`${q(group.name)} IS ${bind(after.group ?? null)}`);
  if (query.inGroup !== undefined) {
    const grouping = group ?? refuse("one group needs a grouping");
    const key = query.inGroup.key;
    if (key !== null && !["string", "number", "boolean"].includes(typeof key)) refuse("a group is named by its value");
    if (after?.group !== undefined && after.group !== key) refuse("a cursor continues the group the page reads");
    where.push(`${q(grouping.name)} IS ${bind(key)}`);
  }
  const continues = !keys.length
    ? ""
    : seeks && after
      ? `(${sortKey}, id) ${direction === "ASC" ? ">" : "<"} (${placeSql(after)}, ${bind(after.id)})`
      : either(
          keys.map((k, i) => allSql([...keys.slice(0, i).map((e) => `${e.expr} = ${e.at()}`), `${k.expr} ${k.asc ? ">" : "<"} ${k.at()}`])),
        );

  const numbers = [...cols.values()].filter((c) => c.kind === "number" && c.name !== "revision");
  const order = [
    group ? `(${q(group.name)} IS NULL), ${q(group.name)} ASC` : "",
    seeks ? "" : `(${q(sortColumn.name)} IS NULL)`,
    `${sortKey} ${direction}`,
    `id ${direction}`,
  ]
    .filter(Boolean)
    .join(", ");
  const rowObject = [...cols.values()]
    .map((c) => `'${c.name.replace(/'/g, "''")}', ${c.kind === "json" ? `json(${q(c.name)})` : q(c.name)}`)
    .join(", ");
  const groups = group
    ? `json((SELECT json_group_array(json_object('key', g, 'count', n${numbers.map((c) => `, 's_${c.name}', ${q(`s_${c.name}`)}`).join("")}))
        FROM (SELECT ${q(group.name)} AS g, count(*) AS n${numbers.map((c) => `, coalesce(sum(${q(c.name)}), 0) AS ${q(`s_${c.name}`)}`).join("")}
          FROM f GROUP BY g ORDER BY (g IS NULL), g)))`
    : "json('[]')";
  // Titles of the records the page points to, for every reference field whose table has a title: those of the page's
  // rows first, then those of a reference group's keys (all the filtered records name). They take what the rows and
  // groups leave of one answer (`head.room` of `TITLE_ROOM`); a title past it stays away, and the page names that record
  // by its number.
  const titled = t.fields.flatMap((f) => {
    if (f.type !== "reference") return [];
    const target = base.schema.tables.find((x) => x.name === f.table);
    const title = target && titleSql(target, (name) => `t.${q(name)}`);
    return title ? [{ field: f.name, table: f.table, title }] : [];
  });
  const titleReads = titled.map(({ field, table, title }) => {
    const keys = `SELECT ${q(field)} AS id, 0 AS rank FROM pg${group?.name === field ? ` UNION ALL SELECT ${q(field)}, 1 FROM f` : ""}`;
    return `SELECT '${field.replace(/'/g, "''")}' AS field, t.id AS id, ${title} AS title, min(k.rank) AS rank FROM ${q(table)} t JOIN (${keys}) k ON k.id = t.id GROUP BY t.id`;
  });
  // Both sides of the finalised reversals the page's rows take part in, each by its number; `reverses_id` is indexed as
  // every reference is, so the original's side reads only the page's ids.
  const number = t.rules.reversal && t.rules.finalise ? q(t.rules.finalise.sequenceField) : undefined;
  const reversals = number
    ? `json((SELECT json_group_object(id, n) FROM (
        SELECT p.id AS id, o.${number} AS n FROM pg p JOIN ${q(table)} o ON o.id = p.reverses_id WHERE p.state = 'final'
        UNION ALL
        SELECT r.reverses_id, r.${number} FROM ${q(table)} r WHERE r.state = 'final' AND r.reverses_id IN (SELECT id FROM pg))))`
    : "json('{}')";
  const titles = titled.length
    ? `, tt AS (SELECT field, id, title, sum(${wire(`json_quote(field) || json_quote(CAST(id AS TEXT)) || json_quote(title) || ':,{}'`)}) OVER (ORDER BY rank, field, id ROWS UNBOUNDED PRECEDING) AS used FROM (${titleReads.join(" UNION ALL ")}))`
    : "";
  // rsql's SQLite drops the JSON mark of a value that comes out of a subquery; json(…) sets it again, so the parts nest.
  // the first records of each group (`perGroup`): numbered within their group in the page's order
  const source =
    perGroup !== undefined && group
      ? `(SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY ${q(group.name)} ORDER BY (${q(sortColumn.name)} IS NULL), ${q(sortColumn.name)} ${direction}, id ${direction}) AS grids_nth FROM f${continues ? ` WHERE ${continues}` : ""}) WHERE grids_nth <= ${bind(perGroup)})`
      : `f${continues ? ` WHERE ${continues}` : ""}`;
  const count = `(SELECT count(*) FROM ${q(table)})`;
  // SQLite writes a table of WITH out again wherever it is named, and rsql refuses a statement of 100 tables or more. So
  // `head` measures the answer once, not again for every title, and is named once; a page that is read on names its
  // records (`ro`) twice, however many references they have.
  const viewSql = () => `WITH b AS (${base.selectSql(table)}), f AS (SELECT * FROM b${where.length ? ` WHERE ${allSql(where)}` : ""}),
    pn AS (SELECT * FROM ${source} ORDER BY ${order} LIMIT ${bind(limit + 1)} OFFSET ${bind(offset)}),
    pg AS (SELECT * FROM pn ORDER BY ${order} LIMIT ${bind(limit)}),
    answer AS MATERIALIZED (SELECT json_object(
      'total', ${count},
      'matching', (SELECT count(*) FROM f),
      'more', (SELECT count(*) FROM pn) > ${limit},
      'groups', ${groups},
      'rows', json((SELECT json_group_array(json_object(${rowObject})) FROM pg)),
      'reversals', ${reversals}
    ) AS j),
    head AS MATERIALIZED (SELECT j, ${TITLE_ROOM} - ${wire("j")} AS room FROM answer)${titles}
    SELECT json_set(j, '$.titles', json(${
      titled.length
        ? `(SELECT json_group_object(field, json(per)) FROM (SELECT field, json_group_object(id, title) AS per FROM tt WHERE used <= head.room GROUP BY field))`
        : "'{}'"
    })) AS page FROM head`;
  // `ro`: each record as JSON (`o`), in the page's order, written once and only for the page. `rn`: the titles its
  // references show, each with the first record that needs it. `rs`: what the answer takes up to and with each record.
  // The filtered records are used in place, so an index or the record ids lead the page to its records.
  const readSql = ({ room, counted }: NonNullable<PageQuery["reading"]>) => {
    const fits = `nth <= ${limit}${room === undefined ? "" : ` AND bytes <= ${Math.trunc(room)} AND wired <= ${READING_ROOM}`}`;
    const place = sortColumn.kind === "number" ? `CAST(${sortKey} AS TEXT)` : sortKey;
    const upTo = "OVER (ORDER BY ro.nth ROWS UNBOUNDED PRECEDING)";
    const named = titled.length ? "coalesce(rn.names, '[]')" : "'[]'";
    return `WITH b AS NOT MATERIALIZED (${base.selectSql(table)}), f AS NOT MATERIALIZED (SELECT * FROM b${where.length ? ` WHERE ${allSql(where)}` : ""}),
    pn AS (SELECT * FROM ${source} ORDER BY ${order} LIMIT ${bind(limit + 1)} OFFSET ${bind(offset)}),
    ro AS MATERIALIZED (SELECT row_number() OVER (ORDER BY ${order}) AS nth, id, ${place} AS place, json_object(${rowObject}) AS o,
      json_array(${titled.map(({ field }) => q(field)).join(", ")}) AS refs FROM pn),${
        titled.length
          ? `
    rn AS MATERIALIZED (SELECT nth, json_group_array(json_array(ref, id, title)) AS names FROM (
      SELECT nth, ref, id, CASE ref ${titled.map(({ table, title }, i) => `WHEN ${i} THEN (SELECT ${title} FROM ${q(table)} t WHERE t.id = k.id)`).join(" ")} END AS title
      FROM (SELECT min(ro.nth) AS nth, e.key AS ref, e.value AS id FROM ro, json_each(ro.refs) e WHERE e.value IS NOT NULL GROUP BY e.key, e.value) k
    ) WHERE title IS NOT NULL GROUP BY nth),`
          : ""
      }
    rs AS MATERIALIZED (SELECT ro.nth AS nth, ro.id AS id, ro.place AS place, ro.o AS o, ${named} AS names,
      sum(length(CAST(ro.o AS BLOB)) + 1) ${upTo} AS bytes, sum(${wire("ro.o")} + ${wire(named)}) ${upTo} AS wired
      FROM ro${titled.length ? " LEFT JOIN rn ON rn.nth = ro.nth" : ""})
    SELECT json_object(
      'total', ${counted ? "NULL" : count},
      'matching', ${counted ? "NULL" : where.length ? "(SELECT count(*) FROM f)" : count},
      'tableId', (SELECT id FROM grids_table_lifetimes WHERE name = ${bind(table)} AND last_audit_id IS NULL),
      'found', count(*),
      'rows', json_group_array(json(o)) FILTER (WHERE ${fits}),
      'names', json_group_array(json(names)) FILTER (WHERE ${fits} AND wired <= ${TITLED_ROOM}),
      'places', json_group_array(json_array(id, place)) FILTER (WHERE nth = 1 OR (${fits}))
    ) AS page FROM (SELECT * FROM rs ORDER BY nth)`;
  };
  const sql = reading ? readSql(reading) : viewSql();
  let raw: unknown;
  try {
    [raw] = (await base.store.query(sql, params)).map((row) => row.page);
  } catch (error) {
    if (query.search && error instanceof GridsDbError && error.code === "sql") throw new GridsDbError(error.message, "search");
    throw error;
  }
  const booleans = t.fields.filter((f) => f.type === "boolean").map((f) => f.name);
  const shown = (row: Row) => {
    for (const name of booleans) if (row[name] !== null && row[name] !== undefined) row[name] = row[name] === 1;
    return row;
  };
  if (reading) {
    const page = JSON.parse(String(raw)) as {
      total: number | null;
      matching: number | null;
      tableId: string | null;
      found: number;
      rows: Row[];
      names: [ref: number, id: number, title: string][][];
      places: [id: number, sort: string | number | null][];
    };
    const names: Page["titles"] = {};
    for (const [ref, id, title] of page.names.flat()) {
      const { field } = titled[ref]!;
      names[field] = Object.assign(names[field] ?? {}, { [id]: title });
    }
    return {
      total: page.total ?? reading.counted?.total ?? 0,
      matching: page.matching ?? reading.counted?.matching ?? 0,
      more: page.found > page.rows.length,
      groups: [],
      rows: page.rows.map(shown),
      titles: names,
      reversals: {},
      reading: {
        tableId: page.tableId ?? "",
        found: Math.min(page.found, limit),
        follows: page.found > limit,
        places: page.places.map(([id, sort]) => ({ id, sort })),
      },
    };
  }
  const page = JSON.parse(String(raw)) as {
    total: number;
    matching: number;
    more: number;
    groups: Record<string, unknown>[];
    rows: Row[];
    titles: Record<string, Record<string, string>>;
    reversals: Record<string, string>;
  };
  return {
    total: page.total,
    matching: page.matching,
    more: page.more === 1,
    groups: page.groups.map((g) => ({
      key: g.key,
      count: Number(g.count),
      sums: Object.fromEntries(numbers.map((c) => [c.name, Number(g[`s_${c.name}`] ?? 0)])),
    })),
    rows: page.rows.map(shown),
    titles: page.titles,
    reversals: page.reversals,
  };
}

export type TitleQuery = {
  /** The title holds this, ignoring case. */
  search?: string;
  limit?: number;
};
/** A record by its title as a list offers it: a text cut to `TITLE_CHARS`, a running number, or none. */
export type TitleItem = { id: number; title: string | number | null };

/**
 * Records of a table by their titles, as a reference picker or filter offers them: those whose title holds `search`,
 * ordered by it; a table without a title offers its newest records by number. Only the titles, never the records,
 * and no more of them than one answer holds (`TITLE_ROOM`): a title past it stays away with the rest of the list.
 */
export async function tableTitles(base: GridsBase, table: string, query: TitleQuery): Promise<TitleItem[]> {
  const t = base.schema.tables.find((x) => x.name === table) ?? refuse(`unknown table ${table}`);
  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? PAGE)), PAGE_MAX);
  const field = titleField(t);
  const params: (string | number)[] = [];
  let where = "";
  if (query.search !== undefined) {
    if (!field) refuse(`${table} has no title`);
    if (!query.search || query.search.length > TEXT_MAX) refuse(`a search has 1 to ${TEXT_MAX} characters`);
    where = ` WHERE instr(lower(${q(field!)}), lower(?)) > 0`;
    params.push(query.search);
  }
  const order = field ? `${q(field)} ASC, id ASC` : "id DESC";
  const title = titleSql(t, q) ?? "NULL";
  const sql = `SELECT json((SELECT json_group_array(json_array(id, title)) FROM (
      SELECT id, title, sum(${wire("json_quote(id) || json_quote(title) || '[,],'")}) OVER (ORDER BY n ROWS UNBOUNDED PRECEDING) AS used
      FROM (SELECT id, ${title} AS title, row_number() OVER (ORDER BY ${order}) AS n FROM ${q(table)}${where} ORDER BY ${order} LIMIT ?)
      ORDER BY n
    ) WHERE used <= ?)) AS items`;
  const [row] = await base.store.query(sql, [...params, limit, TITLE_ROOM]);
  return (JSON.parse(String(row?.items ?? "[]")) as [number, string | number | null][]).map(([id, title]) => ({ id, title }));
}

/** A list column whose formula multiplies two other columns of its row ("Menge × Einzelpreis"), with stored rows of both. */
export type ListProduct = { list: string; column: string; factors: [string, string]; rows: [number, number][] };

/**
 * Examples of the products in a table's lists: for every list column whose formula is `a × b` of two of its columns,
 * the first `count` rows of its list in which both hold a value, as stored (scaled integers): newest record first, and
 * in a record in the order it shows its rows. They come from the table's newest page of records (`PAGE`), as a table
 * view shows them first, so the read stays one page whatever the table holds.
 *
 * One statement for all of them, none for a table without such a column. The products are rows of one JSON argument, not
 * arguments of a call, and one `CASE` with a branch per list picks each product's list column: no call and no compound
 * select grows with the schema. Every product takes its first fitting rows: the records' order is their key, so the
 * search stops at the `count`-th fitting row and reads all rows of the page only for a product with fewer than `count`
 * examples. The answer holds at most `count` pairs per product.
 */
export async function listProducts(base: GridsBase, table: string, count: number): Promise<ListProduct[]> {
  const t = base.schema.tables.find((x) => x.name === table) ?? refuse(`unknown table ${table}`);
  const products = t.fields.flatMap((f) => {
    if (f.type !== "list") return [];
    return f.fields.flatMap((c) => {
      const formula = "formula" in c ? c.formula : undefined;
      if (!formula || !("op" in formula) || formula.op !== "mul" || formula.args.length !== 2) return [];
      const [a, b] = formula.args.map((arg) => ("ref" in arg ? arg.ref : undefined));
      return a && b ? [{ list: f.name, column: c.name, factors: [a, b] as [string, string] }] : [];
    });
  });
  if (!products.length) return [];
  const limit = Math.max(1, Math.trunc(count));
  const lists = [...new Set(products.map((p) => p.list))];
  // each product with the first rows of the page that hold both its factors; the CASE picks the product's list column
  const list = `CASE p.l ${lists.map((name, at) => `WHEN ${at} THEN r.${q(name)}`).join(" ")} END`;
  const sql = `WITH p AS (SELECT CAST(key AS INTEGER) AS i, json_extract(value, '$[0]') AS l, json_extract(value, '$[1]') AS a,
        json_extract(value, '$[2]') AS b FROM json_each(?)),
      f AS (SELECT coalesce(min(id), 0) AS id FROM (SELECT id FROM ${q(table)} ORDER BY id DESC LIMIT ${PAGE}))
    SELECT json_group_array(json_array(p.i, json((SELECT json_group_array(json_array(x, y)) FROM (
        SELECT json_extract(j.value, p.a) AS x, json_extract(j.value, p.b) AS y FROM ${q(table)} r, json_each(${list}) j
        WHERE r.id >= (SELECT id FROM f) AND json_extract(j.value, p.a) IS NOT NULL AND json_extract(j.value, p.b) IS NOT NULL
        ORDER BY r.id DESC, CAST(j.key AS INTEGER) LIMIT ${limit}))))) AS products FROM p`;
  // the products as rows of one argument: the list's place in the CASE and the paths of both factors
  const rows = products.map((p) => [lists.indexOf(p.list), ...p.factors.map((name) => `$.${name}`)]);
  const [row] = await base.store.query(sql, [JSON.stringify(rows)]);
  const found = new Map(JSON.parse(String(row?.products ?? "[]")) as [number, [number, number][] | null][]);
  return products.map((p, i) => ({ ...p, rows: found.get(i) ?? [] }));
}
