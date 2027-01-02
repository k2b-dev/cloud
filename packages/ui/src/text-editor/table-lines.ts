/** The rows and cells of one table. This file reads no text itself, so the parts of the editor can share it. */
export type Align = "left" | "center" | "right" | null;
export type Change = { from: number; to: number; insert: string };
/** Trimmed raw content, with absolute UTF-16 source offsets. */
export type Cell = { from: number; to: number; text: string };
export type Line = {
  from: number;
  to: number;
  pipes: number[];
  leadingPipe: boolean;
  trailingPipe: boolean;
  cells: Cell[];
  /** Original terminator, used when inserting rows. */
  lineBreak?: string;
};
export type Table = {
  from: number;
  to: number;
  /** Header, delimiter, then body rows. */
  lines: Line[];
  align: Align[];
  columns: number;
};

/** Whether a number counts something. */
export const index = (value: number) => Number.isSafeInteger(value) && value >= 0;
export const gridLine = (table: Table, row: number): Line | undefined => (index(row) ? table.lines[row === 0 ? 0 : row + 1] : undefined);
export const rowCount = (table: Table): number => table.lines.length - 1;

/** Columns of the widest line, extra cells included. */
export const width = (table: Table) => table.lines.reduce((max, line) => Math.max(max, line.cells.length), table.columns);

/** GFM has no table without a header, so an empty one stands for a table without titles. */
export const hasHeader = (t: Table) => t.lines[0]!.cells.some((cell) => cell.text.length > 0);

/** Empty cells for the end of a row. */
export const appendCells = (line: Line, count: number, separator = false): Change[] =>
  count > 0
    ? [
        {
          from: line.to,
          to: line.to,
          insert: (line.trailingPipe ? "" : " |") + (separator ? " --- |" : "   |").repeat(count),
        },
      ]
    : [];

/** Writes safe raw content into a cell that a short row does not have yet. */
export const addCell = (table: Table, row: number, column: number, text: string): Change | undefined => {
  const line = gridLine(table, row);
  const [change] = line && index(column) && column < width(table) ? appendCells(line, column + 1 - line.cells.length) : [];
  return change && { ...change, insert: `${change.insert.slice(0, -3)}${text} |` };
};

/** A cell holds one line. */
export const normalizeBreaks = (value: string) => value.replace(/\r\n|[\r\n\u2028\u2029]/g, " ");
/** Literal displayed text → safe raw content. Call once, never on existing raw Markdown. */
export const escapeCell = (value: string): string => normalizeBreaks(value).replace(/[\\|]/g, "\\$&");

export const insertRow = (table: Table, after: number): Change[] => {
  const line = after === 0 ? table.lines[1] : gridLine(table, after);
  if (!line) return [];
  const newline = table.lines[0]?.lineBreak || "\n";
  return [{ from: line.to, to: line.to, insert: `${newline}|${"   |".repeat(table.columns)}` }];
};

/** The first row that the grid shows: an empty header stays hidden. */
export const firstRow = (table: Table): number => (hasHeader(table) ? 0 : 1);

/** The type of the raw content of copied cells, beside what they show: a formula stays one. */
export const CELLS = "application/x-k2b-cells";

export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[ch]};`);
