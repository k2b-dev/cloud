/** Where the tiles of the grid stand. All of it follows from the width of the grid, so only pages in view are drawn. */

export const GAP = 8;
/** The label under a page and the padding around both. */
export const TILE_EXTRA = 36;

export type GridLayout = { columns: number; width: number; cell: number; row: number };

export const gridLayout = (width: number): GridLayout => {
  const smallest = width < 500 ? 100 : 160;
  const columns = Math.max(1, Math.floor((width + GAP) / (smallest + GAP)));
  const cell = (width - (columns - 1) * GAP) / columns;
  return { columns, width, cell, row: Math.round(cell) + TILE_EXTRA };
};

/** Whole pixels, and the last column ends exactly where the grid does. */
export const tileBox = (layout: GridLayout, index: number) => {
  const column = index % layout.columns;
  const left = Math.round(column * (layout.cell + GAP));
  return {
    left,
    width: Math.round(column * (layout.cell + GAP) + layout.cell) - left,
    top: Math.floor(index / layout.columns) * (layout.row + GAP),
    height: layout.row,
  };
};

export const gridHeight = (layout: GridLayout, count: number) => {
  const rows = Math.ceil(count / layout.columns);
  return rows === 0 ? 0 : rows * (layout.row + GAP) - GAP;
};

/** The tiles of the rows from `top` to `bottom`, in px from the top of the grid, with `spare` rows on both sides. */
export const tilesBetween = (layout: GridLayout, count: number, top: number, bottom: number, spare: number) => {
  const step = layout.row + GAP;
  const first = Math.max(0, Math.floor(top / step) - spare) * layout.columns;
  const last = Math.min(count, (Math.max(0, Math.floor(bottom / step)) + 1 + spare) * layout.columns);
  return { first: Math.min(first, count), last };
};

/** Before which tile a drop at this point puts the pages; `count` is the end. */
export const dropIndex = (layout: GridLayout, count: number, x: number, y: number) => {
  const rows = Math.ceil(count / layout.columns);
  const row = Math.min(Math.max(0, Math.floor(y / (layout.row + GAP))), Math.max(0, rows - 1));
  const column = Math.min(Math.max(0, Math.floor((x + (layout.cell + GAP) / 2) / (layout.cell + GAP))), layout.columns);
  return Math.min(row * layout.columns + column, count);
};
