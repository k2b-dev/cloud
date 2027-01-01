import { deleteCookie, writeJsonCookie } from "@k2b/stdlib/browser";
import { createMemo, createSignal } from "solid-js";
import { widthOf } from "./cell-action-width";
import type { ActionsColumn } from "./cell-actions";
import type { Column } from "./content";
import type { SizedColumn } from "./table-distribution";
import { draggable } from "./types";

/** Only explicit preferences, by stable schema ID. Never include row data. */
export type TableLayoutValue = {
  /** Resized pairs take priority over automatic widths, even at the declared size. */
  widths?: Readonly<Record<string, number>>;
  hidden?: readonly string[];
  shown?: readonly string[];
};

export type LayoutColumn<T> = Column<T> & { id: string };
/** A column of a personal layout, with text or with actions. */
export type AnyLayoutColumn<T> = LayoutColumn<T> | (ActionsColumn<T> & { id: string });
/** `columns()` returns what the application declared: columns with text, or `AnyLayoutColumn` where one holds actions. */
export type TableLayout<T, C extends AnyLayoutColumn<T> = LayoutColumn<T>> = ReturnType<typeof layoutOf<T, C>>;

// Match width-cookie.ts, with one encoded value budget across all tables.
const name = "k2_table_layouts";
const bytes = 2048;
const cookieId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
// The largest preference the table workshop supports, in CSS pixels. Smaller panes keep the preference.
const pixelWidth = (px: unknown): px is number => typeof px === "number" && Number.isInteger(px) && px > 0 && px <= 7680;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function cookieLayout(value: unknown): value is TableLayoutValue {
  if (!record(value) || Object.keys(value).some((key) => key !== "widths" && key !== "hidden" && key !== "shown")) return false;
  const { widths, hidden = [], shown = [] } = value;
  if (!Array.isArray(hidden) || !Array.isArray(shown)) return false;
  const ids = new Set([...hidden, ...shown]);
  if (ids.size !== hidden.length + shown.length) return false;
  if (widths !== undefined) {
    if (!record(widths) || !Object.values(widths).every(pixelWidth)) return false;
    for (const id of Object.keys(widths)) ids.add(id);
  }
  return ids.size > 0 && ids.size <= 64 && [...ids].every(cookieId);
}

const rawCookie = (header: string | null | undefined) =>
  header
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

function readAll(header: string | null | undefined) {
  const layouts = new Map<string, TableLayoutValue>();
  const raw = rawCookie(header);
  if (!raw || raw.length > bytes) return layouts;
  try {
    const data: unknown = JSON.parse(decodeURIComponent(raw));
    if (record(data)) {
      for (const [key, value] of Object.entries(data)) {
        if (cookieId(key) && cookieLayout(value)) layouts.set(key, value);
      }
    }
  } catch {
    // A broken encoding or incomplete JSON means there are no usable preferences.
  }
  return layouts;
}

/** Pass this one value as initial on the server and in the island. Never pass the Cookie header. */
export function readTableLayout(header: string | null | undefined, key: string): TableLayoutValue | undefined {
  return readAll(header).get(key);
}

export function persistTableLayout(key: string, next: TableLayoutValue): boolean {
  if (!cookieId(key)) return false;
  try {
    const layouts = readAll(document.cookie);
    if (Object.keys(next).length) {
      if (!cookieLayout(next)) return false;
      layouts.set(key, next);
    } else layouts.delete(key);

    if (!layouts.size) {
      deleteCookie(name);
      return !rawCookie(document.cookie);
    }
    const data = Object.fromEntries(layouts);
    const encoded = encodeURIComponent(JSON.stringify(data));
    if (encoded.length > bytes) return false;
    writeJsonCookie(name, data);
    // Disabled cookies may silently ignore a write.
    return rawCookie(document.cookie) === encoded;
  } catch {
    return false;
  }
}

/** The width below which a column leaves; 0 for one that stays. */
export function breakpoint({ from, drop }: { from?: number; drop?: boolean }) {
  return Math.max(drop ? 480 : 0, from !== undefined && Number.isFinite(from) ? from : 0);
}

/** A column shows from `from` px on (0: from the start) and, with `below`, only under that width. */
export type WidthRange = { from: number; below?: number };

export function widthRange(column: { from?: number; below?: number; drop?: boolean }): WidthRange {
  const from = breakpoint(column);
  const { below } = column;
  if (below === undefined || !Number.isFinite(below)) return { from };
  // No width lies between the two: the column shows only under 1 px, which is never.
  return below > from ? { from, below } : { from: 0, below: 1 };
}

function normalize<T>(columns: readonly AnyLayoutColumn<T>[], input: TableLayoutValue): TableLayoutValue {
  const widths: [string, number][] = [];
  const hidden: string[] = [];
  const shown: string[] = [];
  const hide = new Set(input.hidden);
  const show = new Set(input.shown);
  for (const column of columns) {
    const { id, hideable } = column;
    const width = widthOf(column);
    const px = input.widths?.[id];
    if (draggable(width) && typeof px === "number" && pixelWidth(Math.round(px))) {
      widths.push([id, Math.max(Math.ceil(width.min), Math.round(px))]);
    }
    if (hideable === false) continue;
    if (hide.has(id)) hidden.push(id);
    else if (show.has(id) && (breakpoint(column) || widthRange(column).below !== undefined)) shown.push(id);
  }
  // A change of schema may remove every column the person had left visible.
  if (hidden.length === columns.length) hidden.shift();
  return {
    ...(widths.length ? { widths: Object.fromEntries(widths) } : {}),
    ...(hidden.length ? { hidden } : {}),
    ...(shown.length ? { shown } : {}),
  };
}

/** Server-only workspaces and hydrated tables keep exactly the same deviations. */
export function resizeLayout(
  columns: readonly SizedColumn[],
  current: TableLayoutValue,
  changes: ReadonlyMap<string, number | null>,
  source?: "grip",
): TableLayoutValue | undefined {
  const { widths: previous, ...rest } = current;
  const widths = new Map(Object.entries(previous ?? {}));
  let changed = false;
  for (const { id, width } of columns) {
    const px = changes.get(id);
    if (!draggable(width) || px === undefined || (px !== null && !pixelWidth(Math.round(px)))) continue;
    const value = px === null ? null : Math.max(Math.ceil(width.min), Math.round(px));
    // A grip exchanges two rendered widths. Either can equal its declared default but still
    // need priority over automatic columns to prevent a jump on release and on reload.
    if (value === null || (source !== "grip" && value === width.default)) {
      if (widths.delete(id)) changed = true;
    } else if (value !== widths.get(id)) {
      widths.set(id, value);
      changed = true;
    }
  }
  if (changed) return widths.size ? { widths: Object.fromEntries(widths), ...rest } : rest;
}

type Options<C> = { columns: readonly C[] } & (
  | { key?: string; initial?: TableLayoutValue; value?: never; onChange?: never }
  | { key?: never; initial?: never; value: () => TableLayoutValue; onChange: (next: TableLayoutValue) => void }
);

function layoutOf<T, C extends AnyLayoutColumn<T>>(options: Options<C>) {
  const columns = createMemo(() => {
    const declared = options.columns;
    const ids = new Set<string>();
    for (const { id } of declared) {
      if (typeof id !== "string" || !id.trim() || ids.has(id))
        throw new Error("Table layout requires a unique, nonempty ID for every column.");
      ids.add(id);
    }
    return declared;
  });
  const [stored, setStored] = createSignal<TableLayoutValue>(options.initial ?? {});
  const [unsaved, setUnsaved] = createSignal(false);
  const [space, measure] = createSignal<number>();
  const value = createMemo(() => normalize(columns(), options.value?.() ?? stored()));
  const change = (input: TableLayoutValue) => {
    const next = normalize(columns(), input);
    if (options.onChange) return options.onChange(next);
    setStored(next);
    setUnsaved(options.key !== undefined && !persistTableLayout(options.key, next));
  };

  const thresholds = createMemo(() => {
    const hidden = new Set(value().hidden);
    const shown = new Set(value().shown);
    const steps = new Map<string, WidthRange>();
    for (const column of columns()) {
      const { id, hideable } = column;
      if (!hidden.has(id)) steps.set(id, hideable === false || shown.has(id) ? { from: 0 } : widthRange(column));
    }
    // Even when only supplementary columns remain, one must survive at every width: where none would show, the next
    // one starts earlier, and behind the last one the one that reaches farthest stays.
    let reach = 0;
    let last: WidthRange | undefined;
    for (const range of [...steps.values()].sort((a, b) => a.from - b.from)) {
      if (range.from > reach) range.from = reach;
      const end = range.below ?? Infinity;
      if (end > reach) {
        reach = end;
        last = range;
      }
    }
    if (reach < Infinity) delete last?.below;
    return steps;
  });
  const visible = (column: AnyLayoutColumn<T>, width = space()) => {
    const range = thresholds().get(column.id);
    if (!range) return false;
    return width === undefined || (width >= range.from && (range.below === undefined || width < range.below));
  };
  const show = (id: string, on: boolean) => {
    const column = columns().find((candidate) => candidate.id === id);
    if (!column || column.hideable === false) return;
    if (!on && !columns().some((other) => other.id !== id && visible(other))) return;
    const current = value();
    const hidden = (current.hidden ?? []).filter((key) => key !== id);
    const shown = (current.shown ?? []).filter((key) => key !== id);
    if (on) shown.push(id);
    else hidden.push(id);
    change({ ...current, hidden, shown });
  };
  const resize = (changes: ReadonlyMap<string, number | null>, source?: "grip") => {
    const next = resizeLayout(
      columns().map((column) => ({ id: column.id, width: widthOf(column) })),
      value(),
      changes,
      source,
    );
    if (next) change(next);
  };
  const retry = () => {
    if (unsaved()) change(value());
  };
  /** The width from which a column shows; `undefined` for one the person hid. */
  const from = (id: string) => thresholds().get(id)?.from;
  /** The width below which a column shows; `undefined` for one without such a limit. */
  const below = (id: string) => thresholds().get(id)?.below;
  return { key: options.key, columns, value, visible, from, below, show, resize, reset: () => change({}), retry, unsaved, measure, space };
}

/** Define columns once. Without a key or a controlled value, preferences last for this instance. */
export function createTableLayout<T>(options: Options<LayoutColumn<T>>): TableLayout<T>;
export function createTableLayout<T>(options: Options<AnyLayoutColumn<T>>): TableLayout<T, AnyLayoutColumn<T>>;
export function createTableLayout<T>(options: Options<AnyLayoutColumn<T>>): TableLayout<T, AnyLayoutColumn<T>> {
  return layoutOf<T, AnyLayoutColumn<T>>(options);
}
