import { type ColumnWidth, columnPx, draggable } from "./types";

/** The same sizing inputs are available in a Solid table and its statically attached markup. */
export type SizedColumn = {
  id: string;
  width?: ColumnWidth;
  rest?: boolean;
  from?: number;
};

type Size = { index: number; min: number; want?: number; saved: boolean; rest?: boolean; fixed: boolean; grip: boolean };

/**
 * Shrink automatic widths to their minima before asking a saved preference to give way.
 * Assign the remaining width explicitly. With "auto", the anonymous columns a spanning group
 * creates at a smaller breakpoint take a share too, leaving an empty strip after the last cell.
 */
function distribution(columns: Size[], reserved: number) {
  const least = columns.reduce((total, item) => total + item.min, reserved);
  const automatic = columns.some((c) => c.want === undefined);
  // Columns without a width share spare room with a flexible rest column. Once that column
  // is resized, honour its preference and give the others just what remains after the pair.
  const target = automatic
    ? columns.find((c) => c.rest && c.grip && !c.saved)
    : (columns.find((c) => c.rest) ?? columns.find((c) => !c.fixed && !c.saved) ?? columns.find((c) => !c.fixed) ?? columns[0]);
  const free = columns.filter((c) => c === target || c.want === undefined);
  const base = free.reduce((sum, item) => sum + item.min, 0);
  const preferred = (c: Size) => (automatic && c === target ? undefined : c.want);
  let total = columns.reduce((sum, c) => sum + (preferred(c) ?? c.min), reserved);
  let rules = `min-width:max(100%, ${least}px);`;
  // The server does not know the container width. Its last visible column must not
  // show a handle over the row actions, even before a workspace attaches.
  for (const [i, column] of columns.entries()) {
    if (column.grip) rules += `--k2-edge-${column.index}:${columns[i + 1]?.grip ? "block" : "none"};`;
  }
  let remaining = `100cqi - ${reserved}px`;
  for (const column of columns.toSorted((a, b) => Number(a.saved) - Number(b.saved))) {
    const { index, min } = column;
    const want = preferred(column);
    if (want === undefined) continue;
    if (column !== target) {
      rules += `--k2-col-${index}:${min === want ? `${min}px` : `clamp(${min}px, calc(100cqi - ${total - want}px), ${want}px)`};`;
      remaining += ` - var(--k2-col-${index})`;
    }
    total -= want - min;
  }
  for (const column of free) {
    rules += `--k2-col-${column.index}:max(${column.min}px, calc(${column.min}px + (${remaining} - ${base}px) / ${free.length}));`;
  }
  return rules;
}

export function tableRules(id: string, columns: readonly SizedColumn[], widths: Readonly<Record<string, number>>, reserved: number) {
  const scope = `.k2-ui .k2-table[data-steps="${id}"]`;
  const values = columns.map(({ id, width, rest, from }, index) => {
    const saved = Object.hasOwn(widths, id) ? widths[id] : undefined;
    // Even a column without a declared width keeps one touch target for its heading.
    const min = width ? (draggable(width) ? width.min : width.fixed) : 44;
    return {
      index,
      min,
      want: saved ?? (width && columnPx(width)),
      saved: saved !== undefined,
      fixed: !!width && !draggable(width),
      grip: draggable(width),
      rest,
      from: from ?? 0,
    };
  });
  const steps = [...new Set(values.map((c) => c.from).filter((px) => px > 0))].sort((a, b) => b - a);
  let css = `${scope}{${distribution(values, reserved)}}`;
  for (const px of steps) {
    const cell = `[data-from="${px}"]`;
    css += `@container k2-columns (width < ${px}px){${scope}>colgroup>${cell},${scope}>:is(thead,tbody)>tr>${cell}{display:none}${scope}>colgroup>[data-spare="${px}"]{display:table-column}`;
    css += `${scope}{${distribution(
      values.filter((c) => c.from < px),
      reserved,
    )}}}`;
  }
  return css;
}
