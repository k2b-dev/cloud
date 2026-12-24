import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import type { BaseSchema, Field, ListField, Table } from "../engine/model";
import { scaleOf } from "../engine/model";
import type { ListColumn, Field as UiField } from "../frontend/v2/model";
import { FormulaWordsError, formulaWords, parseFormulaWords } from "./formula-words";

/**
 * The fields of one table as the v2 screens show them, and back. The screens name fields, tables and list columns by
 * their labels (formulas in words, a sum by the list or table it reads); the engine names them by identifiers, which
 * stay fixed when a label changes. An existing field keeps its identifier; a new one gets one from its label.
 */

export type MapIssue = {
  /** The field's id in the screen's draft, and the list column for an issue inside a list. */
  field: string;
  column?: string;
  code: "name" | "expression" | "table" | "sum" | "format" | "app" | "options";
  message: string;
};

const SYSTEM = new Set([
  "main",
  "temp",
  "id",
  "created_at",
  "created_by",
  "updated_at",
  "updated_by",
  "revision",
  "state",
  "finalised_at",
  "finalised_by",
]);

/** Grids and SQLite own every name that is or starts with theirs. */
const RESERVED_PREFIX = /^(grids|sqlite)(_|$)/;

/** An identifier from a label: lower case ASCII, umlauts spelled out, unique among `taken`. */
export function identifierOf(label: string, taken: Set<string>): string {
  const plain = label
    .toLocaleLowerCase("de")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  // Names Grids and SQLite keep for themselves get a stem of their own; a suffix alone would never leave the prefix.
  const stem = !plain ? "feld" : /^[a-z]/.test(plain) && !RESERVED_PREFIX.test(plain) ? plain : `f_${plain}`;
  let id = stem;
  // Every candidate meets the same rules, the first as well as each one with a number.
  for (let n = 2; taken.has(id) || SYSTEM.has(id) || RESERVED_PREFIX.test(id); n++) {
    if (n > taken.size + SYSTEM.size + 1) throw new Error(`no free identifier for ${label}`);
    id = `${stem}_${n}`;
  }
  taken.add(id);
  return id;
}

const labelOf = (x: { name: string; label?: string }) => x.label || x.name;

/** The colours of the choices a field still offers: a removed or renamed choice takes its colour with it. */
const optionColors = (options: readonly string[], colors: Record<string, CapabilityResourceColor> | undefined) => {
  const kept = Object.entries(colors ?? {}).filter(([choice]) => options.includes(choice));
  return kept.length ? { colors: Object.fromEntries(kept) } : {};
};

/** The fields of `table` as the screens show them. */
export function fieldsOfTable(schema: BaseSchema, table: string): UiField[] {
  const t = schema.tables.find((x) => x.name === table);
  if (!t) return [];
  const labels = new Map(t.fields.map((f) => [f.name, labelOf(f)]));
  return t.fields.map((f) => uiField(schema, t, f, labels));
}

function uiField(schema: BaseSchema, t: Table, f: Field, labels: Map<string, string>): UiField {
  const base = { id: f.name, name: labelOf(f), ...(f.required ? { required: true } : {}) };
  switch (f.type) {
    case "text":
      return { ...base, type: "text", ...(f.maxLength ? { maxLength: f.maxLength } : {}) };
    case "integer":
    case "longtext":
    case "boolean":
    case "file":
      return { ...base, type: f.type };
    case "decimal":
    case "money":
      if (f.formula)
        return {
          ...base,
          type: "formula",
          expression: formulaWords(f.formula, labels),
          result: f.type === "money" ? { type: "money", currency: f.currency, scale: scaleOf(f) } : { type: "decimal", scale: f.scale },
          rounding: f.rounding ?? "half-up",
        };
      return f.type === "decimal"
        ? { ...base, type: "decimal", scale: f.scale, ...(f.unit ? { unit: f.unit } : {}) }
        : { ...base, type: "money", currency: f.currency, ...(f.scale !== undefined ? { scale: f.scale } : {}) };
    case "date":
      return { ...base, type: "date", ...(f.time ? { time: true } : {}) };
    case "select":
      return { ...base, type: "select", options: f.options, ...(f.colors && Object.keys(f.colors).length ? { colors: f.colors } : {}) };
    case "reference":
      return { ...base, type: "reference", table: labelOf(schema.tables.find((x) => x.name === f.table) ?? { name: f.table }) };
    case "person":
      return { ...base, type: "person", ...(f.multiple ? { multiple: true } : {}) };
    case "app":
      return { ...base, type: "app", app: f.app };
    case "sequence":
      return { ...base, type: "sequence", format: `${f.prefix}${"#".repeat(f.width)}` };
    case "list": {
      const columns = new Map(f.fields.map((x) => [x.name, labelOf(x)]));
      return {
        ...base,
        type: "list",
        maxItems: f.maxItems,
        ...(f.search?.[0] ? { search: f.search[0] } : {}),
        columns: f.fields.map((x) => uiColumn(x, columns)),
      };
    }
    case "sum": {
      const list = t.fields.find((x) => x.name === f.list);
      const column = list?.type === "list" ? list.fields.find((x) => x.name === f.of) : undefined;
      return { ...base, type: "sum", from: list ? labelOf(list) : f.list, of: column ? labelOf(column) : f.of };
    }
    case "refsum": {
      const child = schema.tables.find((x) => x.name === f.table);
      const of = child?.fields.find((x) => x.name === f.of);
      return { ...base, type: "sum", from: child ? labelOf(child) : f.table, of: of ? labelOf(of) : f.of };
    }
  }
}

function uiColumn(x: ListField, labels: Map<string, string>): ListColumn {
  const base = { id: x.name, name: labelOf(x), ...(x.required ? { required: true } : {}) };
  if ((x.type === "decimal" || x.type === "money") && x.formula)
    return {
      ...base,
      type: "formula",
      expression: formulaWords(x.formula, labels),
      result: x.type === "money" ? { type: "money", currency: x.currency, scale: scaleOf(x) } : { type: "decimal", scale: x.scale },
      rounding: x.rounding ?? "half-up",
    };
  switch (x.type) {
    case "text":
      return { ...base, type: "text", ...(x.maxLength ? { maxLength: x.maxLength } : {}) };
    case "integer":
      return { ...base, type: "integer" };
    case "decimal":
      return { ...base, type: "decimal", scale: x.scale, ...(x.unit ? { unit: x.unit } : {}) };
    case "money":
      return { ...base, type: "money", currency: x.currency, scale: scaleOf(x) };
    case "select":
      return { ...base, type: "select", options: x.options };
  }
}

/**
 * The id of each name a formula may write, for fields or list columns with their next `ids`. A renamed one
 * also answers to its stored name while no other has it, so the words that named it before the rename still find it.
 */
const namesOf = (
  now: readonly { id: string; name: string }[],
  ids: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, Field | ListField>,
) => {
  const next = now.map(({ id, name }) => [name, ids.get(id)!] as const);
  const stored = next.flatMap(([, id]) => {
    const field = before.get(id);
    return field ? [[labelOf(field), id] as const] : [];
  });
  return new Map([...stored, ...next]);
};

type Mapped = { ok: true; schema: BaseSchema } | { ok: false; issues: MapIssue[] };

/**
 * The base schema with `table`'s fields replaced by the screen's `fields`, in their order. Settings the screens do
 * not show (unique text, minimums, rounding) stay as they were for a field that keeps its type. The engine checks
 * the result as any schema (`parseSchema`); this only translates.
 */
export function withTableFields(schema: BaseSchema, table: string, fields: UiField[]): Mapped {
  const t = schema.tables.find((x) => x.name === table);
  if (!t) return { ok: false, issues: [{ field: "", code: "table", message: "unknown table" }] };
  const issues: MapIssue[] = [];
  const before = new Map(t.fields.map((f) => [f.name, f]));
  const taken = new Set(fields.filter((f) => before.has(f.id)).map((f) => f.id));
  const ids = new Map(fields.map((f) => [f.id, before.has(f.id) ? f.id : identifierOf(f.name, taken)]));
  const labels = namesOf(fields, ids, before);
  const tableByLabel = new Map(schema.tables.map((x) => [labelOf(x), x]));

  const formula = (expression: string, names: Map<string, string>, at: Omit<MapIssue, "code" | "message">) => {
    try {
      return parseFormulaWords(expression, names);
    } catch (error) {
      if (!(error instanceof FormulaWordsError)) throw error;
      issues.push({ ...at, code: error.code, message: error.message });
      return undefined;
    }
  };

  const mapped = fields.map((ui): Field | undefined => {
    const name = ids.get(ui.id)!;
    const prev = before.get(name);
    const base = { name, label: ui.name, ...(ui.required ? { required: true } : {}) };
    /** Settings the screen does not show, kept while the field keeps its engine type. */
    const kept = <T extends Field["type"]>(type: T, keys: string[]) =>
      prev?.type === type ? Object.fromEntries(keys.filter((k) => k in prev).map((k) => [k, (prev as Record<string, unknown>)[k]])) : {};
    switch (ui.type) {
      case "text":
        return { ...base, type: "text", ...kept("text", ["unique"]), ...(ui.maxLength ? { maxLength: ui.maxLength } : {}) };
      case "longtext":
      case "boolean":
      case "file":
        return { ...base, type: ui.type };
      case "integer":
        return { ...base, type: "integer", ...kept("integer", ["min"]) };
      case "decimal":
        return {
          ...base,
          type: "decimal",
          scale: ui.scale,
          ...kept("decimal", ["min", "rounding"]),
          ...(ui.unit ? { unit: ui.unit } : {}),
        };
      case "money":
        return {
          ...base,
          type: "money",
          currency: ui.currency,
          ...kept("money", ["rounding"]),
          ...(ui.scale !== undefined ? { scale: ui.scale } : {}),
        };
      case "date":
        return { ...base, type: "date", ...(ui.time ? { time: true } : {}) };
      case "select":
        if (!ui.options.length) issues.push({ field: ui.id, code: "options", message: "a choice needs an option" });
        return { ...base, type: "select", options: ui.options, ...optionColors(ui.options, ui.colors) };
      case "person":
        return { ...base, type: "person", ...(ui.multiple ? { multiple: true } : {}) };
      case "app": {
        const app = ui.app.toLowerCase();
        if (!/^[a-z][a-z0-9-]{0,62}$/.test(app)) issues.push({ field: ui.id, code: "app", message: `unknown app ${ui.app}` });
        return { ...base, type: "app", app };
      }
      case "reference": {
        const target = tableByLabel.get(ui.table) ?? schema.tables.find((x) => x.name === ui.table);
        if (!target) issues.push({ field: ui.id, code: "table", message: `unknown table ${ui.table}` });
        return { ...base, type: "reference", table: target?.name ?? ui.table };
      }
      case "sequence": {
        const parts = /^([^#]*)(#{1,12})$/.exec(ui.format);
        if (!parts) issues.push({ field: ui.id, code: "format", message: "a format ends with one # per digit" });
        return { ...base, type: "sequence", prefix: parts?.[1] ?? "", width: parts?.[2]!.length ?? 1 };
      }
      case "formula": {
        const tree = formula(ui.expression, labels, { field: ui.id });
        if (tree === undefined) return undefined;
        return ui.result.type === "money"
          ? { ...base, type: "money", currency: ui.result.currency, scale: ui.result.scale, rounding: ui.rounding, formula: tree }
          : { ...base, type: "decimal", scale: ui.result.scale, rounding: ui.rounding, formula: tree };
      }
      case "list": {
        const columnIds = new Set<string>();
        const prevColumns = new Map(prev?.type === "list" ? prev.fields.map((x) => [x.name, x]) : []);
        const columnId = new Map(ui.columns.map((c) => [c.id, prevColumns.has(c.id) ? (columnIds.add(c.id), c.id) : ""]));
        for (const c of ui.columns)
          if (c.type === "select" && !c.options.length)
            issues.push({ field: ui.id, column: c.id, code: "options", message: "a choice needs an option" });
        for (const c of ui.columns) if (!columnId.get(c.id)) columnId.set(c.id, identifierOf(c.name, columnIds));
        const columnLabels = namesOf(ui.columns, columnId, prevColumns);
        const columns = ui.columns.map((c) =>
          listColumn(c, columnId.get(c.id)!, prevColumns.get(columnId.get(c.id)!), (e) =>
            formula(e, columnLabels, { field: ui.id, column: c.id }),
          ),
        );
        const search = ui.search ? (columnId.get(ui.search) ?? columnLabels.get(ui.search)) : undefined;
        return {
          ...base,
          type: "list",
          maxItems: ui.maxItems,
          fields: columns.filter((c): c is ListField => c !== undefined),
          ...(search ? { search: [search] } : {}),
        };
      }
      case "sum": {
        const lists = fields.filter((f) => f.type === "list");
        const list = lists.find((f) => f.name === ui.from) ?? lists.find((f) => ids.get(f.id) === labels.get(ui.from));
        if (list?.type === "list") {
          // The column's identifier is known once the list is mapped (below).
          return { ...base, type: "sum", list: ids.get(list.id)!, of: "" };
        }
        const child = tableByLabel.get(ui.from);
        const refs = child?.fields.filter((x) => x.type === "reference" && x.table === t.name) ?? [];
        const of = child?.fields.find((x) => labelOf(x) === ui.of);
        if (!child || !of || refs.length !== 1) {
          issues.push({
            field: ui.id,
            code: "sum",
            message: !child
              ? `${ui.from} is neither a list nor a table`
              : !of
                ? `${ui.of} is no field of ${ui.from}`
                : `${ui.from} does not point here exactly once`,
          });
          return undefined;
        }
        return { ...base, type: "refsum", table: child.name, ref: refs[0]!.name, of: of.name, ...numberShape(of) };
      }
    }
  });
  // A sum over a list column names the column by its identifier, known once the list is mapped.
  for (const [i, ui] of fields.entries()) {
    const f = mapped[i];
    if (ui.type !== "sum" || f?.type !== "sum") continue;
    const list = mapped.find((x) => x?.name === f.list);
    const stored = before.get(f.list);
    // renamed in the same change: the sum still names the column as it is stored
    const renamed = stored?.type === "list" ? stored.fields.find((x) => labelOf(x) === ui.of)?.name : undefined;
    const column =
      list?.type === "list" ? (list.fields.find((x) => labelOf(x) === ui.of) ?? list.fields.find((x) => x.name === renamed)) : undefined;
    if (!column) {
      issues.push({ field: ui.id, code: "sum", message: `${ui.of} is no column of ${ui.from}` });
      continue;
    }
    mapped[i] = { ...f, of: column.name, ...numberShape(column) };
  }
  if (issues.length) return { ok: false, issues };
  const fieldsNext = mapped.filter((f): f is Field => f !== undefined);
  return { ok: true, schema: { ...schema, tables: schema.tables.map((x) => (x === t ? { ...t, fields: fieldsNext } : x)) } };
}

/** A sum carries the currency and places of what it adds up. */
const numberShape = (f: Field | ListField): { currency?: string; scale?: number } =>
  f.type === "money" || ((f.type === "sum" || f.type === "refsum") && f.currency)
    ? { currency: (f as { currency: string }).currency, scale: scaleOf(f) }
    : { scale: scaleOf(f) };

function listColumn(
  c: ListColumn,
  name: string,
  prev: ListField | undefined,
  formula: (expression: string) => ReturnType<typeof parseFormulaWords> | undefined,
): ListField | undefined {
  const base = { name, label: c.name, ...(c.required ? { required: true } : {}) };
  switch (c.type) {
    case "text":
      return {
        ...base,
        type: "text",
        ...(prev?.type === "text" && prev.unique ? { unique: true } : {}),
        ...(c.maxLength ? { maxLength: c.maxLength } : {}),
      };
    case "integer":
      return { ...base, type: "integer", ...(prev?.type === "integer" && prev.min !== undefined ? { min: prev.min } : {}) };
    case "decimal":
      return { ...base, type: "decimal", scale: c.scale, ...(c.unit ? { unit: c.unit } : {}) };
    case "money":
      return { ...base, type: "money", currency: c.currency, scale: c.scale };
    case "select":
      return { ...base, type: "select", options: c.options };
    case "formula": {
      const tree = formula(c.expression);
      if (tree === undefined) return undefined;
      return c.result.type === "money"
        ? { ...base, type: "money", currency: c.result.currency, scale: c.result.scale, rounding: c.rounding, formula: tree }
        : { ...base, type: "decimal", scale: c.result.scale, rounding: c.rounding, formula: tree };
    }
  }
}
