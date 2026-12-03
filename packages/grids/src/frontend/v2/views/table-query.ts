import { i18n } from "@k2b/stdlib";
import { defineListQuery, field, type ListQuery, type ListQueryField, type ListQueryState, type SortOption } from "@k2b/ui/v2/list-query";
import { type Field, scaleOf, type Table } from "../../../engine/model";
import type { PageFilter, PageQuery } from "../../../engine/page";

/**
 * The filters, orders and groups of a Grids v2 table, declared from its fields for the server and the island alike,
 * and the page of records a state of them asks for. A saved view keeps such a state as its address text (`query`,
 * the `@k2b/ui` saved-view contract), so the address, a reload and a saved view read the same way.
 *
 * Address names are the fields' identifiers with `-` for `_` (`lieferung-erwartet`); a choice's value is its option
 * with `%` and `,` escaped, since a comma separates values. Number ranges are typed as a person reads them (24,90 €)
 * and asked for scaled, as the engine stores them. A day range ends with its whole last day, also for a field with time.
 */

const words = i18n.define({
  baseLocale: "en",
  messages: {
    en: { search: "Search", contains: "contains", yes: "Yes", no: "No", created: "Created", changed: "Changed" },
    de: { search: "Suche", contains: "enthält", yes: "Ja", no: "Nein", created: "Erstellt", changed: "Geändert" },
  },
});

/** Address parameters the table's pages own beside the query: the view's kind, the week, where the next tiles begin. */
export const VIEW_PAGE_PARAMS = ["art", "woche", "nach", "stand"] as const;
/** Names `defineListQuery` keeps for itself, and the page's own; a field of one of these names cannot be a filter. */
const TAKEN = new Set<string>(["view", "q", "sort", "group", ...VIEW_PAGE_PARAMS]);

/** A field's identifier as an address name, and back. Identifiers are `[a-z][a-z0-9_]*`, so `-` never stands in one. */
export const paramOf = (name: string) => name.replaceAll("_", "-");
const nameOf = (param: string) => param.replaceAll("-", "_");
/** A choice's option as a value code, and back. */
const codeOf = (option: string) => option.replaceAll("%", "%25").replaceAll(",", "%2C");
const optionOf = (code: string) => code.replaceAll("%2C", ",").replaceAll("%25", "%");

const NUMBERS = new Set<Field["type"]>(["integer", "decimal", "money", "sum", "refsum"]);
/** Fields whose values a page can order by: everything but lists and several persons. */
const sortable = (f: Field) => f.type !== "list" && !(f.type === "person" && f.multiple);
/** Fields a page can group by: one of a few known values. */
const groupable = (f: Field) =>
  f.type === "select" || f.type === "boolean" || f.type === "reference" || (f.type === "person" && !f.multiple);

const filterOf = (
  f: Field,
  t: (typeof words)["resolve"] extends (...args: never[]) => { t: infer T } ? T : never,
): ListQueryField | null => {
  const label = f.label || f.name;
  switch (f.type) {
    case "select":
      return field.choice({ label, common: true, options: f.options.map((option) => ({ value: codeOf(option), label: option })) });
    case "boolean":
      return field.bool({ label, labels: { yes: t.yes, no: t.no } });
    case "date":
      return field.dateRange({ label, common: true });
    case "text":
      return field.text({ label, op: t.contains });
    default:
      return NUMBERS.has(f.type) ? field.numberRange({ label, ...(f.type === "money" ? { unit: f.currency } : {}) }) : null;
  }
};

export type TableListQuery = ListQuery<Record<string, ListQueryField>, string, string>;
export type TableListState = ListQueryState<Record<string, ListQueryField>, string, string>;

/**
 * The list query of a table, in its fields' order; labels in `locale`. `groups: false` for tiles and calendars,
 * which show no groups (grouped tiles come with slice 11).
 */
export function tableListQuery(table: Table, locale: string, opts: { groups?: boolean } = {}): TableListQuery {
  const { t } = words.resolve([locale]);
  const usable = table.fields.filter((f) => !TAKEN.has(paramOf(f.name)));
  const fields: Record<string, ListQueryField> = {};
  for (const f of usable) {
    const filter = filterOf(f, t);
    if (filter) fields[paramOf(f.name)] = filter;
  }
  const sort: Record<string, SortOption> = {};
  for (const f of usable) if (sortable(f)) sort[paramOf(f.name)] = { label: f.label || f.name };
  sort["created-at"] = { label: t.created, directions: ["desc", "asc"] };
  sort["updated-at"] = { label: t.changed, directions: ["desc", "asc"] };
  const group: Record<string, { label: string }> = {};
  if (opts.groups !== false) for (const f of usable) if (groupable(f)) group[paramOf(f.name)] = { label: f.label || f.name };
  return defineListQuery({
    key: `grids.v2.${table.name}`,
    fields,
    ...(table.rules.search?.length ? { search: { label: t.search } } : {}),
    sort: { options: sort, default: { field: "created-at", direction: "desc" } },
    group,
    pageParams: VIEW_PAGE_PARAMS,
  });
}

/** A number as the engine stores it: scaled to the field's digits. */
const scaled = (f: Field, value: number) => Math.round(value * 10 ** scaleOf(f));

/** The page of records a state asks for, before paging. */
export function pageQueryOf(table: Table, state: TableListState): PageQuery {
  const filters: PageFilter[] = [];
  for (const [param, value] of Object.entries(state.filters)) {
    const f = table.fields.find((entry) => entry.name === nameOf(param));
    if (!f || value === undefined) continue;
    if (f.type === "select" && Array.isArray(value)) filters.push({ field: f.name, in: value.map((code) => optionOf(String(code))) });
    else if (f.type === "boolean" && typeof value === "boolean") filters.push({ field: f.name, in: [value] });
    else if (f.type === "text" && typeof value === "string") filters.push({ field: f.name, contains: value });
    else if (f.type === "date" && typeof value === "object" && value !== null && "kind" in value && value.kind === "range")
      // "~" sorts after every digit and "T", so the last day holds its moments too
      filters.push({ field: f.name, ...(value.from ? { min: value.from } : {}), ...(value.to ? { max: `${value.to}~` } : {}) });
    else if (NUMBERS.has(f.type) && typeof value === "object" && value !== null && ("min" in value || "max" in value)) {
      const range = value as { min?: number; max?: number };
      filters.push({
        field: f.name,
        ...(range.min !== undefined ? { min: scaled(f, range.min) } : {}),
        ...(range.max !== undefined ? { max: scaled(f, range.max) } : {}),
      });
    }
  }
  return {
    ...(filters.length ? { filters } : {}),
    ...(state.search ? { search: state.search } : {}),
    sort: { field: nameOf(state.sort.field), direction: state.sort.direction },
    ...(state.group ? { group: nameOf(state.group) } : {}),
  };
}
