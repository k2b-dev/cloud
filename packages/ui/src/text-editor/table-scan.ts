import type { ChangeSet, Text } from "@codemirror/state";
import { lineEdit } from "./line-edit";
import { type Line, scanTables, type Table, type TableScan } from "./markdown-table";

const moved = (table: Table, delta: number): Table => {
  const line = (line: Line): Line => ({
    ...line,
    from: line.from + delta,
    to: line.to + delta,
    pipes: line.pipes.map((pipe) => pipe + delta),
    cells: line.cells.map((cell) => ({ ...cell, from: cell.from + delta, to: cell.to + delta })),
  });
  return { ...table, from: table.from + delta, to: table.to + delta, lines: table.lines.map(line) };
};

/**
 * The tables after a change, without reading the whole text: words outside tables only move the tables behind them, and
 * a row is read again with its own table alone. `null` when the change can do more than that.
 */
export const followTables = (scan: TableScan, changes: ChangeSet, before: Text, after: Text): TableScan | null => {
  const edit = lineEdit(changes, before, after);
  if (!edit) return null;
  const { line, delta } = edit;
  const index = scan.tables.findIndex((table) => line.from >= table.from && line.from <= table.to);
  if ((edit.kind === "row") !== index >= 0) return null;
  let edited: Table | undefined;
  const old = scan.tables[index];
  if (old) {
    const text = after.sliceString(old.from, old.to + delta);
    const tables = scanTables(text).tables;
    if (tables.length !== 1 || tables[0]!.from !== 0 || tables[0]!.to !== text.length || tables[0]!.lines.length !== old.lines.length)
      return null;
    edited = moved(tables[0]!, old.from);
    // The slice ends without the line break that its last line has in the text.
    edited.lines.at(-1)!.lineBreak = old.lines.at(-1)!.lineBreak;
  }
  return {
    missingSeparator: scan.missingSeparator,
    tables: scan.tables.map((table, at) => (at === index ? edited! : delta && table.from > line.from ? moved(table, delta) : table)),
  };
};

/** Whether two tables show the same, wherever they stand in the text. */
export const sameTable = (a: Table, b: Table): boolean =>
  a === b ||
  (a.columns === b.columns &&
    a.lines.length === b.lines.length &&
    a.align.length === b.align.length &&
    a.align.every((align, column) => align === b.align[column]) &&
    a.lines.every((line, row) => {
      const other = b.lines[row]!;
      return line.cells.length === other.cells.length && line.cells.every((cell, column) => cell.text === other.cells[column]!.text);
    }));
