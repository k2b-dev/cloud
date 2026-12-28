/** Where one row of tiles, or several rows, can be seen. All lengths are in pixels. */
export type StripPlace = {
  /** Length of a tile, which is square, and the space between two of them. */
  tile: number;
  gap: number;
  /** How many tiles stand side by side in a panel. In a strip, all of them stand in one row. */
  columns?: number;
  /** The part that a person sees, along the direction that scrolls. */
  from: number;
  length: number;
};

/** So many tiles, or in a panel so many rows, are in the page beside each end of what a person sees. */
const besideRow = 4;
const besidePanel = 2;

/** How many tiles have room side by side. */
export const columnsIn = (width: number, tile: number, gap: number): number => Math.max(1, Math.floor((width + gap) / (tile + gap)));

/** The places of the tiles that have to be in the page, from the first to before the last one. */
export const tilesInSight = (count: number, { tile, gap, columns, from, length }: StripPlace): { first: number; end: number } => {
  if (!tile) return { first: 0, end: 0 };
  const [each, beside] = columns ? [columns, besidePanel] : [1, besideRow];
  const line = (at: number) => at / (tile + gap);
  const first = Math.max(0, (Math.floor(line(from)) - beside) * each);
  return { first: Math.min(count, first), end: Math.max(0, Math.min(count, (Math.ceil(line(from + length)) + beside) * each)) };
};

/** The corner of a tile. */
export const tileCorner = (at: number, { tile, gap, columns }: Pick<StripPlace, "tile" | "gap" | "columns">) => ({
  left: (columns ? at % columns : at) * (tile + gap),
  top: columns ? Math.floor(at / columns) * (tile + gap) : 0,
});
