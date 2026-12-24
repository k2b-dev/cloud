import type { Field, Table } from "../../../engine/model";
import type { PageQuery } from "../../../engine/page";
import { viewTable } from "../record-values";
import { pageQueryOf, tableQuery } from "../table/query";
import type { ViewKind } from "./view-kind";

/**
 * A table's saved views and its display as the server and the screens share them (slice 8, stored by `v2/views.ts`):
 * plain data and the rules that fit them to the table's fields as they are now. No server code, so islands use it too.
 */
export type ViewConfig = {
  /**
   * The view's filters, search, order and grouping as address text of the table's list query (`tableQuery` in `table/query.ts`), as
   * `@k2b/ui` keeps a saved view: `lagerort=Regal%20B&sort=name.asc`. Empty: everything, newest first.
   */
  query?: string;
  /** The table's columns in this view, in order; without it every field shows. */
  columns?: string[];
};
export type V2View = { id: string; name: string; kind: ViewKind; config: ViewConfig };
export type V2Display = {
  /** The field a record is named by; null when the table has none that fits. */
  title: string | null;
  /** Fields beside the record's name in its head. */
  facts: string[];
  /** `sum`: a number field whose sum heads each column of a board (tiles in columns); none by default. */
  tiles: { picture: string | null; fields: string[]; choice: string | null; sum: string | null };
  calendar: { start: string | null; end: string | null; color: string | null };
};
/** A table's views in the order they were made, and its display. */
export type V2TableViews = { views: V2View[]; display: V2Display };

/** How many fields a tile shows (title aside) and how many facts a record's head shows. */
export const TILE_FIELDS = 3;
export const HEAD_FACTS = 3;

// --- what a setting may choose ------------------------------------------------------------------------------------

/** The fields a board's columns can sum: numbers, money and sums. */
const AMOUNT_TYPES = new Set<Field["type"]>(["integer", "decimal", "money", "sum", "refsum"]);
type FieldRole = "title" | "readable" | "picture" | "choice" | "date" | "amount";
/**
 * A title is a text, a running number or a reference (the referenced record's title), a picture a file, a colour or
 * chip a choice, a begin or end a date.
 */
const fits = (field: Field, role: FieldRole) => {
  switch (role) {
    case "title":
      return field.type === "text" || field.type === "sequence" || field.type === "reference";
    case "readable":
      return field.type !== "list" && field.type !== "file";
    case "picture":
      return field.type === "file";
    case "choice":
      return field.type === "select";
    case "date":
      return field.type === "date";
    case "amount":
      return AMOUNT_TYPES.has(field.type);
  }
};
const fieldOf = (t: Table, name: string | null | undefined) => (name ? t.fields.find((f) => f.name === name) : undefined);
const pick = (t: Table, name: string | null | undefined, role: FieldRole) => {
  const field = fieldOf(t, name);
  return field && fits(field, role) ? field.name : null;
};
const picks = (t: Table, names: readonly unknown[] | undefined, role: FieldRole, max: number) =>
  [...new Set((names ?? []).filter((name): name is string => typeof name === "string"))]
    .filter((name) => pick(t, name, role) !== null)
    .slice(0, max);
const first = (t: Table, role: FieldRole, except: readonly (string | null)[] = []) =>
  t.fields.find((f) => fits(f, role) && !except.includes(f.name))?.name ?? null;

/**
 * The display a table has before anyone chose one: the first fields that fit each place; a reference names the record
 * only in a table without a text or running number.
 */
export function defaultDisplay(t: Table): V2Display {
  const title = t.fields.find((f) => f.type === "text" || f.type === "sequence")?.name ?? first(t, "title");
  return {
    title,
    facts: [],
    tiles: {
      picture: first(t, "picture"),
      fields: t.fields
        .filter((f) => fits(f, "readable") && f.name !== title && f.type !== "longtext")
        .slice(0, TILE_FIELDS)
        .map((f) => f.name),
      choice: first(t, "choice"),
      sum: null,
    },
    calendar: { start: first(t, "date"), end: null, color: first(t, "choice") },
  };
}

/** A stored display as it fits the table now: a field that went or changed its type leaves its place empty. */
export function displayOf(t: Table, stored: unknown): V2Display {
  if (!stored || typeof stored !== "object") return defaultDisplay(t);
  const raw = stored as { title?: string; facts?: unknown[]; tiles?: Record<string, unknown>; calendar?: Record<string, unknown> };
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const start = pick(t, text(raw.calendar?.start), "date");
  return {
    title: pick(t, raw.title, "title"),
    facts: picks(t, raw.facts, "readable", HEAD_FACTS),
    tiles: {
      picture: pick(t, text(raw.tiles?.picture), "picture"),
      fields: picks(t, Array.isArray(raw.tiles?.fields) ? raw.tiles.fields : [], "readable", TILE_FIELDS),
      choice: pick(t, text(raw.tiles?.choice), "choice"),
      sum: pick(t, text(raw.tiles?.sum), "amount"),
    },
    calendar: {
      start,
      end: start ? pick(t, text(raw.calendar?.end), "date") : null,
      color: pick(t, text(raw.calendar?.color), "choice"),
    },
  };
}

/** What a stored display says about naming a record and the facts in its head; null where the pages choose themselves. */
export type RecordNaming = { titleField: string | null; factFields: string[] | null };

/**
 * The title and the facts someone chose for a table's records. A table without a stored display has none, and one
 * without chosen facts keeps the pages' own: saving any other setting stores an empty list of facts with it.
 */
export function namingOf(t: Table, stored: unknown): RecordNaming {
  if (!stored) return { titleField: null, factFields: null };
  const { title, facts } = displayOf(t, stored);
  return { titleField: title, factFields: facts.length > 0 ? facts : null };
}

/** Why a display does not fit the table, or null when it does. Every place names a field of the fitting type. */
export function displayIssue(t: Table, display: V2Display): string | null {
  const check = (name: string | null, role: FieldRole, place: string) =>
    name !== null && pick(t, name, role) === null ? `${place} names no fitting field: ${name}` : null;
  const many = (names: string[], role: FieldRole, max: number, place: string) =>
    names.length > max
      ? `${place} has at most ${max} fields`
      : new Set(names).size !== names.length
        ? `${place} names a field twice`
        : (names.map((name) => check(name, role, place)).find(Boolean) ?? null);
  return (
    check(display.title, "title", "title") ??
    many(display.facts, "readable", HEAD_FACTS, "facts") ??
    check(display.tiles.picture, "picture", "tiles.picture") ??
    many(display.tiles.fields, "readable", TILE_FIELDS, "tiles.fields") ??
    check(display.tiles.choice, "choice", "tiles.choice") ??
    check(display.tiles.sum, "amount", "tiles.sum") ??
    check(display.calendar.start, "date", "calendar.start") ??
    (display.calendar.end !== null && display.calendar.start === null ? "calendar.end needs calendar.start" : null) ??
    check(display.calendar.end, "date", "calendar.end") ??
    check(display.calendar.color, "choice", "calendar.color")
  );
}

/**
 * A table as its list query reads a stored view: the one address contract of the table's pages (`table/query.ts`).
 * Its names and the schema version do not change what a query means.
 */
export const listTable = (t: Table) => viewTable(t, [t], 0, false);

/**
 * A view's query as the table reads it now: its list query parses the text and drops filters, orders and groups on
 * fields that went, so the canonical text it writes back holds only what still fits. A view holds no full-text search
 * (`q`): its pages show no search field, and a search must never filter out of sight.
 */
export const canonical = (t: Table, query: string | undefined) => {
  const list = tableQuery("", listTable(t), "en", {}, { search: false });
  const { state, issues } = list.parse(query ?? "");
  return { text: list.serialize({ ...state, view: undefined }).toString(), state, issues };
};

/** A stored view's settings as they fit the table now. */
export function configOf(t: Table, stored: unknown): ViewConfig {
  if (!stored || typeof stored !== "object") return {};
  const raw = stored as { query?: unknown; columns?: unknown };
  const query = typeof raw.query === "string" ? canonical(t, raw.query).text : "";
  const columns = Array.isArray(raw.columns) ? raw.columns.filter((name) => t.fields.some((f) => f.name === name)) : undefined;
  return { ...(query ? { query } : {}), ...(columns ? { columns } : {}) };
}

/** The page of records a view stands for, before the address changes it. */
export const viewQuery = (t: Table, config: ViewConfig): PageQuery => pageQueryOf(listTable(t), canonical(t, config.query).state);
