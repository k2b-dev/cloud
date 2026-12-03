import type { GridsBase, Row } from "./base";
import { type Field, readTime, stored, type Table } from "./model";
import { GridsDbError } from "./store";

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
  groups: PageGroup[];
  /** Titles of the records the page's references (and reference groups) point to, by field and record id. */
  titles: Record<string, Record<string, string>>;
};

/** The platform's page sizes and the bounds that keep one page one cheap statement. */
const PAGE = 100;
const PAGE_MAX = 1000;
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
/** A record's title: its table's first text or running-number field. */
export const titleField = (t: Table) => t.fields.find((f) => f.type === "text" || f.type === "sequence")?.name;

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
      return `(${parts.join(" OR ")})`;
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
    return `(${ends.join(" AND ")})`;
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
    where.push(`id IN (SELECT rowid FROM ${q(`${table}_search`)} WHERE ${q(`${table}_search`)} MATCH ${bind(query.search)})`);
  }

  const sort = query.sort ?? { field: "id", direction: "desc" as const };
  const sortColumn = col(sort.field);
  if (sortColumn.kind === "json") refuse(`${sortColumn.name} cannot be sorted`);
  const direction = sort.direction === "asc" ? "ASC" : "DESC";
  const group = query.group === undefined ? undefined : col(query.group);
  if (group && group.kind !== "choice") refuse(`${group.name} cannot group`);

  const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? PAGE)), PAGE_MAX);
  const offset = Math.trunc(query.offset ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > OFFSET_MAX) refuse(`an offset lies between 0 and ${OFFSET_MAX}`);

  // Empty values stand last in either direction, in groups as in the order, so a cursor's place is always defined.
  const keys: { expr: string; asc: boolean; value: Scalar }[] = [];
  const after = query.after;
  if (after !== undefined) {
    if (query.offset) refuse("a page continues after a record or at an offset, not both");
    if (!Number.isSafeInteger(after.id) || after.id < 1) refuse("a cursor names a record id");
    if (after.field !== sortColumn.name || after.direction !== sort.direction || after.groupField !== group?.name)
      refuse("a cursor continues the order it came from");
    if (!!group !== (after.group !== undefined)) refuse("a cursor names its group exactly when the page is grouped");
    const key = (column: string, asc: boolean, value: Scalar) => {
      keys.push({ expr: `(${q(column)} IS NULL)`, asc: true, value: value === null ? 1 : 0 });
      if (value !== null) keys.push({ expr: q(column), asc, value });
    };
    if (group) key(group.name, true, after.group ?? null);
    key(sortColumn.name, direction === "ASC", after.sort);
    keys.push({ expr: "id", asc: direction === "ASC", value: after.id });
  }
  const continues = keys.length
    ? `(${keys
        .map((k, i) =>
          [...keys.slice(0, i).map((e) => `${e.expr} = ${bind(e.value)}`), `${k.expr} ${k.asc ? ">" : "<"} ${bind(k.value)}`].join(" AND "),
        )
        .join(" OR ")})`
    : "";

  const numbers = [...cols.values()].filter((c) => c.kind === "number" && c.name !== "revision");
  const order = [
    group ? `(${q(group.name)} IS NULL), ${q(group.name)} ASC` : "",
    `(${q(sortColumn.name)} IS NULL), ${q(sortColumn.name)} ${direction}`,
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
  // Titles of the records the page points to, for every reference field whose table has a title.
  const titles = t.fields.flatMap((f) => {
    if (f.type !== "reference") return [];
    const target = base.schema.tables.find((x) => x.name === f.table);
    const title = target && titleField(target);
    if (!title) return [];
    const keys = group?.name === f.name ? ` UNION SELECT ${q(f.name)} FROM f` : "";
    return [
      `'${f.name}', json((SELECT json_group_object(id, ${q(title)}) FROM ${q(f.table)} WHERE id IN (SELECT ${q(f.name)} FROM pg${keys})))`,
    ];
  });
  // rsql's SQLite drops the JSON mark of a value that comes out of a subquery; json(…) sets it again, so the parts nest.
  const sql = `WITH b AS (${base.selectSql(table)}), f AS (SELECT * FROM b${where.length ? ` WHERE ${where.join(" AND ")}` : ""}),
    pg AS (SELECT * FROM f${continues ? ` WHERE ${continues}` : ""} ORDER BY ${order} LIMIT ${bind(limit)} OFFSET ${bind(offset)})
    SELECT json_object(
      'total', (SELECT count(*) FROM ${q(table)}),
      'matching', (SELECT count(*) FROM f),
      'groups', ${groups},
      'rows', json((SELECT json_group_array(json_object(${rowObject})) FROM pg)),
      'titles', json_object(${titles.join(", ")})
    ) AS page`;
  let raw: unknown;
  try {
    [raw] = (await base.store.query(sql, params)).map((row) => row.page);
  } catch (error) {
    if (query.search && error instanceof GridsDbError && error.code === "sql") throw new GridsDbError(error.message, "search");
    throw error;
  }
  const page = JSON.parse(String(raw)) as {
    total: number;
    matching: number;
    groups: Record<string, unknown>[];
    rows: Row[];
    titles: Record<string, Record<string, string>>;
  };
  const booleans = t.fields.filter((f) => f.type === "boolean").map((f) => f.name);
  return {
    total: page.total,
    matching: page.matching,
    groups: page.groups.map((g) => ({
      key: g.key,
      count: Number(g.count),
      sums: Object.fromEntries(numbers.map((c) => [c.name, Number(g[`s_${c.name}`] ?? 0)])),
    })),
    rows: page.rows.map((row) => {
      for (const name of booleans) if (row[name] !== null && row[name] !== undefined) row[name] = row[name] === 1;
      return row;
    }),
    titles: page.titles,
  };
}
