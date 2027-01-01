import { type ColumnWidth, columnPx, draggable, type Width } from "./types";

/** The same sizing inputs are available in a Solid table and its statically attached markup. */
export type SizedColumn = {
  id: string;
  width?: ColumnWidth;
  /** The application names this column for the free width. */
  rest?: boolean;
  /** A column of actions keeps its width: it takes the free width only where no column with text shows, and is no wider as the last one. */
  exact?: boolean;
  /** The column leaves below this width: of the table in a personal layout, else of its pane. */
  from?: number;
  /** The column leaves at this width and above, of the same place as `from`. */
  below?: number;
  /** Its cells hold two texts, so it gets more room while they stand beside each other (cell-pairs.ts). */
  pair?: boolean;
};

/** Widths that people gave columns, by the column's id. */
export type Widths = Readonly<Record<string, number>>;

/** A column that declares no width: room for a date with its time or two words, and narrower only where the table has no room for it. */
export const OPEN_WIDTH: Width = { min: 52, default: 200 };
/** The last column holds a row's button in many tables, so it never gets narrower than one can press. */
export const LAST_MIN_PX = 52;
/** The most a column gets for a second text beside the first. */
const PAIR_PX = 160;

/** A line moves a column unless the application fixes its width. A personal layout keeps only declared widths. */
export const movable = (width: ColumnWidth | undefined, personal: boolean): Width | undefined =>
  width === undefined ? (personal ? undefined : OPEN_WIDTH) : draggable(width) ? width : undefined;

type Size = {
  index: number;
  width?: ColumnWidth;
  /** The width it has while the table has room; none for a column that declares none. */
  want?: number;
  /** Its width before anybody moved a line. */
  declared?: number;
  exact?: boolean;
  min: number;
  saved: boolean;
  rest?: boolean;
  pair?: boolean;
  grip: boolean;
};

/**
 * The named column takes the free width while it shows, else the first one: it opens the row. A `fixed` width stays while
 * another column with text can take the rest. A column of actions takes it only where no text shows.
 */
export const free = <C extends { rest?: boolean; exact?: boolean; width?: ColumnWidth }>(columns: readonly C[]) => {
  const text = columns.filter((column) => !column.exact);
  const from = text.length ? text : columns;
  return from.find((column) => column.rest) ?? from.find((column) => movable(column.width, false)) ?? from[0];
};

/**
 * The widths of the columns that show now, as custom properties of the table. Every column has a width of its own, and one
 * takes what is left. Columns that declare none share the room they have, up to their default. In a personal layout
 * automatic widths shrink to their minima before a saved one gives way; other tables keep the declared widths and scroll.
 */
function distribution(visible: readonly Size[], reserved: number, personal: boolean): Record<string, string> {
  const columns = visible.map((column, i) => {
    if (i < visible.length - 1 || column.exact) return column;
    const least = (px: number | undefined) => px && Math.max(LAST_MIN_PX, px);
    return { ...column, min: Math.max(LAST_MIN_PX, column.min), want: least(column.want), declared: least(column.declared) };
  });
  const target = free(columns);
  if (!target) return {};
  const others = columns.filter((column) => column !== target);
  const open = others.filter((column) => column.want === undefined);
  const sum = (list: readonly Size[], px: (column: Size) => number) => list.reduce((total, column) => total + px(column), 0);
  const properties: Record<string, string> = {};
  // The server does not know the width. A line shows only while both columns beside it can move.
  columns.forEach((column, i) => {
    if (column.grip) properties[`--k2-edge-${column.index}`] = columns[i + 1]?.grip ? "block" : "none";
  });

  // What the free column counts for beside columns that share the room. Outside a personal layout a width that a line gave
  // it counts only below its default: a table that gets narrower takes the room from it first.
  const base = target.declared ?? OPEN_WIDTH.default;
  const own = personal ? target.want : target.saved && target.want !== undefined && target.want < base ? target.want : target.declared;
  const shares = open.length + (own === undefined ? 1 : 0);
  const wanted = reserved + (own ?? 0) + sum(others, (column) => column.want ?? 0);
  for (const { index, min } of open)
    properties[`--k2-col-${index}`] =
      `clamp(${min}px, calc((100cqi - ${wanted}px)${shares > 1 ? ` / ${shares}` : ""}), ${Math.max(min, OPEN_WIDTH.default)}px)`;

  // While two texts stand beside each other (`--k2-pair-on`, cell-pairs.ts), the columns that hold them share what the
  // table has beyond the defaults of all columns, up to 160 px each. The column with the free width gets its share anyway.
  // A width that a person gave a column stays as it is. It changes nothing for the others while there is room for all.
  const pairs = columns.filter((column) => column.pair).length;
  const growing = others.filter((column) => column.pair && !column.saved);
  const declared = reserved + sum(columns, (column) => column.declared ?? Math.max(column.min, OPEN_WIDTH.default));
  const taken = wanted + shares * OPEN_WIDTH.default;
  const share = `(100cqi - ${declared}px) / ${pairs}`;
  const room = columns.some((column) => column.saved) ? `min(${share}, (100cqi - ${taken}px) / ${growing.length})` : share;
  const grow = () => {
    for (const { index } of growing) {
      const name = `--k2-col-${index}`;
      properties[name] = `calc(${properties[name]} + var(--k2-pair-on, 0) * clamp(0px, ${room}, ${PAIR_PX}px))`;
    }
  };

  if (!personal) {
    for (const { index, want } of others) if (want !== undefined) properties[`--k2-col-${index}`] = `${want}px`;
    properties[`--k2-col-${target.index}`] = "auto";
    // A line trades width between two columns, so the table's least stays what the columns declare. It grows only when the
    // free column went below its own.
    const start = reserved + sum(columns, (column) => column.declared ?? column.min);
    const rest = reserved + sum(others, (column) => column.want ?? column.min);
    const least = target.declared ?? target.min;
    const given = target.saved ? target.want : undefined;
    const kept = given === undefined ? least : given < least ? given : Math.max(least, Math.min(given, start - rest));
    properties["--k2-table-least"] = `${rest + kept}px`;
    grow();
    return properties;
  }

  properties["--k2-table-least"] = `${reserved + sum(columns, (column) => column.min)}px`;
  let total = reserved + sum(columns, (column) => column.want ?? column.min);
  for (const column of [...columns].sort((a, b) => Number(a.saved) - Number(b.saved))) {
    const { index, min, want } = column;
    if (want === undefined) continue;
    if (column !== target)
      properties[`--k2-col-${index}`] = min === want ? `${min}px` : `clamp(${min}px, calc(100cqi - ${total - want}px), ${want}px)`;
    total -= want - min;
  }
  grow();
  const beside = others.map((column) => ` - var(--k2-col-${column.index})`).join("");
  properties[`--k2-col-${target.index}`] = `max(${target.min}px, calc(100cqi - ${reserved}px${beside}))`;
  return properties;
}

const sizes = (columns: readonly SizedColumn[], widths: Widths, personal: boolean) =>
  columns.map(({ id, width, rest, exact, from, below, pair }, index) => {
    const saved = Object.hasOwn(widths, id) ? widths[id] : undefined;
    const declared = width && columnPx(width);
    const want = saved ?? declared;
    const min = width ? (draggable(width) ? width.min : width.fixed) : OPEN_WIDTH.min;
    return {
      index,
      width,
      min: personal ? min : (declared ?? OPEN_WIDTH.min),
      want,
      declared,
      saved: saved !== undefined,
      grip: movable(width, personal) !== undefined,
      rest,
      exact,
      // a width without a line to move is exact
      pair: pair && movable(width, false) !== undefined,
      from: from ?? 0,
      below,
    };
  });

/** The widths while every column shows, for the table's own style. */
export const tableWidths = (columns: readonly SizedColumn[], widths: Widths, reserved: number) =>
  distribution(sizes(columns, widths, false), reserved, false);

/** Whether columns without a width share the room, which they read off the table's own width. */
export const sharesRoom = (columns: readonly SizedColumn[]) => {
  const target = free(columns);
  return columns.some((column) => !column.width && column !== target);
};

/** Whether columns leave with the width, so that the table needs rules of its own. */
export const hasSteps = (columns: readonly SizedColumn[]) => columns.some((column) => column.from || column.below !== undefined);

/** The columns that show just under `px`, or where no number is left above (`Infinity`). */
export const shownBelow = <C extends { from?: number; below?: number }>(columns: readonly C[], px: number) =>
  columns.filter((column) => (column.from ?? 0) < px && (column.below ?? Infinity) >= px);

/** The numbers at which columns come or go, the largest first. */
export const stepsOf = (columns: readonly { from?: number; below?: number }[]) =>
  [...new Set(columns.flatMap((column) => [column.from ?? 0, column.below ?? 0]).filter((px) => px > 0))].sort((a, b) => b - a);

/** The widths of the columns that show together, at the width that shows the most of them. */
export const widestWidth = (columns: readonly SizedColumn[]) =>
  Math.max(
    ...[Infinity, ...stepsOf(columns)].map((px) =>
      shownBelow(columns, px).reduce((sum, { width }) => sum + columnPx(width ?? OPEN_WIDTH), 0),
    ),
  );

/** The rules of a table with a personal layout, or of one whose columns leave with the width. */
export function tableRules(id: string, columns: readonly SizedColumn[], widths: Widths, reserved: number, personal: boolean) {
  const scope = `.k2-ui .k2-table[data-steps="${id}"]`;
  const values = sizes(columns, widths, personal);
  const rule = (visible: readonly Size[]) =>
    `${scope}{${Object.entries(distribution(visible, reserved, personal))
      .map(([name, value]) => `${name}:${value}`)
      .join(";")}}`;
  const container = personal ? "k2-columns" : "k2-pane";
  const columnsAndCells = (selector: string) => `${scope}>colgroup>${selector},${scope}>:is(thead,tbody)>tr>${selector}`;
  const spare = (name: string) => `${scope}>colgroup>[data-spare="${name}"]`;
  const limits = new Set(values.map((column) => column.below));
  let css = rule(shownBelow(values, Infinity));
  // A column with `below` is gone unless its query says otherwise: a table that no pane holds counts as wide, as its
  // `from` columns do, so of the two forms still one shows.
  for (const px of limits)
    if (px !== undefined) css += `${columnsAndCells(`[data-below="${px}"]`)}{display:none}${spare(`below-${px}`)}{display:table-column}`;
  for (const px of stepsOf(values)) {
    css += `@container ${container} (width < ${px}px){`;
    if (limits.has(px)) css += `${columnsAndCells(`[data-below="${px}"]`)}{display:revert}${spare(`below-${px}`)}{display:none}`;
    if (values.some((column) => column.from === px))
      css += `${columnsAndCells(`[data-from="${px}"]`)}{display:none}${spare(`${px}`)}{display:table-column}`;
    css += `${rule(shownBelow(values, px))}}`;
  }
  return css;
}

/**
 * The widths after a line moved, or after it went back (`null`), in a table without a personal layout. `shown` holds what
 * the columns measure now. A column that has less room than its default keeps what it has, so only the two at the line change.
 */
export function moveLine(
  columns: readonly SizedColumn[],
  widths: Widths,
  changes: ReadonlyMap<string, number | null>,
  shown: ReadonlyMap<string, number>,
): Widths {
  const next: Record<string, number> = { ...widths };
  const visible = columns.filter((column) => shown.has(column.id));
  const target = free(visible);
  for (const { id, width } of visible) {
    const px = shown.get(id);
    if (px !== undefined && px < OPEN_WIDTH.default && !width && id !== target?.id && !changes.has(id)) next[id] ??= px;
  }
  for (const [id, px] of changes) {
    if (px === null) delete next[id];
    else next[id] = px;
  }
  return next;
}
