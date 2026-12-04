import {
  defineListQuery,
  field as filter,
  type ListQueryField,
  type ListQueryState,
  type LookupItem,
  type SortOption,
} from "@k2b/ui/v2/list-query";
import { type Field, scaleOf } from "../../../engine/model";
import type { PageFilter, PageQuery } from "../../../engine/page";
import { parseNumberInput } from "../number-input";
import { currencyOf, labelOf, type ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";

/**
 * The filters, orders and groups of a table, declared from its fields once for the server and the island: a choice,
 * Ja/Nein and the record's state filter by values; a date by days; a number by a range; a text by what it contains; a
 * reference by the records it may point to. A table groups by its choices, Ja/Nein, references, a single person and
 * the state. Filter and sort keys are the fields' identifiers, so the address keeps its meaning when a label changes.
 */

/** A field's name as a code of the address: list codes hold letters, digits and "-", identifiers "_" instead. */
export const codeOf = (name: string) => name.replaceAll("_", "-");
/** The field a code of the address names. */
export const nameOf = (code: string) => code.replaceAll("-", "_");

/** The record's state as a filter and a group (only for a table that finalises). */
export const STATE = "state";
/** Address parameters the table's pages own beside the query (the views' kind, week, next page, own state). */
export const VIEW_PAGE_PARAMS = ["art", "woche", "nach", "stand"] as const;
/** Names the list query keeps for itself and the page's own: a field of one of these names sorts and groups, but filters not. */
const TAKEN = new Set<string>(["view", "q", "sort", "group", STATE, ...VIEW_PAGE_PARAMS]);

/** A table has no order of its own: without a chosen one, its newest records come first by id. */
const ID = "id";
/** When a record was made: an order a person picks, kept so the addresses that name it keep their meaning. */
const CREATED = "created_at";

/** A choice's option as a code of the address, with `%` and the list's separator `,` escaped, and back. */
const optionCode = (option: string) => option.replaceAll("%", "%25").replaceAll(",", "%2C");
const optionOf = (code: string) => code.replaceAll("%2C", ",").replaceAll("%25", "%");
const choiceOptions = (options: readonly string[]) =>
  options.filter(Boolean).map((option) => ({ value: optionCode(option), label: option }));

/** A reference filter searches the target table by its title through the records API. */
const referenceLookup = (base: string, target: { table: string; title?: string }, label: string, titles: Record<string, string>) =>
  filter.lookup({
    label,
    common: true,
    load: async (search, { signal, limit }) => ({ items: await recordsApi.titles(base, target, search, limit, signal) }),
    resolve: async (values): Promise<LookupItem[]> => values.map((value) => ({ value, label: titles[value] ?? `#${value}` })),
  });

/** A field the list can sort by: one value per record that orders. */
const sortable = (field: Field) =>
  field.type !== "list" &&
  field.type !== "longtext" &&
  field.type !== "file" &&
  field.type !== "app" &&
  !(field.type === "person" && field.multiple);

/** A field the list can group by: few repeating values. */
export const groupable = (field: Field) =>
  field.type === "select" || field.type === "boolean" || field.type === "reference" || (field.type === "person" && !field.multiple);

/**
 * `groups: false` for a kind of view that shows no groups (a calendar), `groups: "choices"` for one that groups by a
 * choice only (tiles in columns, a board); `search: false` for a page that shows no
 * search field, so `q` is no part of its state (a search that is set is always in sight); `titles` names the records
 * the address's reference filters point to, for the first picture.
 */
export const tableQuery = (
  base: string,
  table: ViewTable,
  locale: string,
  titles: Record<string, Record<string, string>> = {},
  opts: { groups?: boolean | "choices"; search?: boolean } = {},
) => {
  const { t } = recordsMessages.resolve([locale]);
  const fields: Record<string, ListQueryField> = {};
  if (table.finalise)
    fields[STATE] = filter.choice({
      label: t.state,
      common: true,
      options: [
        { value: "draft", label: t.stateDraft },
        { value: "final", label: t.stateFinal },
      ],
    });
  for (const field of table.fields) {
    if (TAKEN.has(codeOf(field.name))) continue;
    const label = labelOf(field);
    switch (field.type) {
      case "select":
        fields[codeOf(field.name)] = filter.choice({ label, common: true, options: choiceOptions(field.options) });
        break;
      case "boolean":
        fields[codeOf(field.name)] = filter.bool({ label, labels: { yes: t.yes, no: t.no } });
        break;
      case "date":
        fields[codeOf(field.name)] = filter.dateRange({ label, common: true });
        break;
      case "reference":
        fields[codeOf(field.name)] = referenceLookup(
          base,
          { table: field.table, ...table.tables[field.table] },
          label,
          titles[field.name] ?? {},
        );
        break;
      case "text":
      case "sequence":
        fields[codeOf(field.name)] = filter.text({ label, op: t.contains });
        break;
      case "integer":
      case "decimal":
      case "money":
      case "sum":
      case "refsum": {
        const currency = currencyOf(field);
        const unit = currency
          ? (new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(0).find((part) => part.type === "currency")
              ?.value ?? currency)
          : field.type === "decimal"
            ? field.unit
            : undefined;
        fields[codeOf(field.name)] = filter.numberRange({ label, ...(unit ? { unit } : {}) });
        break;
      }
    }
  }
  const sort: Record<string, SortOption> = {
    [ID]: { label: t.byId, directions: ["desc", "asc"] },
    [codeOf(CREATED)]: { label: t.created, directions: ["desc", "asc"] },
  };
  for (const field of table.fields)
    if (sortable(field))
      sort[codeOf(field.name)] = { label: labelOf(field), directions: field.type === "date" ? ["desc", "asc"] : ["asc", "desc"] };
  sort[codeOf("updated_at")] = { label: t.changed, directions: ["desc", "asc"] };
  const group: Record<string, { label: string }> = {};
  if (opts.groups !== false) {
    const choices = opts.groups === "choices";
    if (table.finalise && !choices) group[STATE] = { label: t.state };
    for (const field of table.fields)
      if (choices ? field.type === "select" : groupable(field)) group[codeOf(field.name)] = { label: labelOf(field) };
  }
  return defineListQuery({
    key: `grids.v2.${base}.${table.id}`,
    fields,
    ...(table.search && opts.search !== false ? { search: { label: t.search } } : {}),
    // a table has no order of its own: newest first by id; a manual order is a number field the list sorts by
    sort: { options: sort, default: { field: ID, direction: "desc" } },
    ...(Object.keys(group).length ? { group } : {}),
    pageParams: VIEW_PAGE_PARAMS,
  });
};

export type TableQuery = ReturnType<typeof tableQuery>;
export type TableListState = ListQueryState;

/** A number of the filter (in units, as typed) as the field's scaled integer; undefined when it does not fit. */
const scaled = (field: Field, value: number | undefined) => {
  if (value === undefined) return undefined;
  const parsed = parseNumberInput(String(value), "en", field.type === "integer" ? 0 : scaleOf(field));
  return parsed?.ok ? parsed.value : undefined;
};

/** Days of a moment field reach to the end of the last day. */
const END_OF_DAY = "T~";

/** The list state as the records API's page query; the offset is the page's first record. */
export const pageQueryOf = (table: ViewTable, state: TableListState, offset = 0, limit?: number): PageQuery => {
  const filters: PageFilter[] = [];
  for (const [code, value] of Object.entries(state.filters)) {
    if (value === undefined) continue;
    const key = nameOf(code);
    if (key === STATE && Array.isArray(value)) {
      filters.push({ field: STATE, in: value.map((entry) => (entry === "draft" ? "draft" : "final")) });
      continue;
    }
    const field = table.fields.find((entry) => entry.name === key);
    if (!field) continue;
    if (field.type === "select" && Array.isArray(value)) filters.push({ field: key, in: value.map((code) => optionOf(String(code))) });
    else if (field.type === "reference" && Array.isArray(value)) filters.push({ field: key, in: value.map(Number) });
    else if (field.type === "boolean" && typeof value === "boolean") filters.push({ field: key, in: [value] });
    else if ((field.type === "text" || field.type === "sequence") && typeof value === "string")
      filters.push({ field: key, contains: value });
    else if (field.type === "date" && typeof value === "object" && value !== null && "kind" in value && value.kind === "range")
      filters.push({
        field: key,
        ...(value.from ? { min: value.from } : {}),
        ...(value.to ? { max: field.time ? `${value.to}${END_OF_DAY}` : value.to } : {}),
      });
    else if (typeof value === "object" && value !== null && ("min" in value || "max" in value)) {
      const range = value as { min?: number; max?: number };
      const min = scaled(field, range.min);
      const max = scaled(field, range.max);
      if (min !== undefined || max !== undefined)
        filters.push({ field: key, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
    }
  }
  return {
    ...(filters.length ? { filters } : {}),
    ...(state.search ? { search: state.search } : {}),
    sort: { field: nameOf(state.sort.field), direction: state.sort.direction },
    ...(state.group ? { group: nameOf(state.group) } : {}),
    ...(offset ? { offset } : {}),
    ...(limit ? { limit } : {}),
  };
};
