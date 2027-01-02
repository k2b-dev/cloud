/**
 * What a formula means while a person writes it: the cells behind each address, the address that a click adds, and what can
 * be suggested at the caret. All of it comes from the one reading in `formula-syntax.ts`.
 */
import * as T from "@k2b/ui/text-editor/model";
import { addressText, titlesIn } from "./formula-references";
import { type Address, columnLetters, meaningOf, type ReferenceNode, readFormula, titleColumns, writeAddress } from "./formula-syntax";

/** The cells that a reference in this row means; null for one that leads to no cell of the table. */
const areaOf = (
  node: ReferenceNode,
  titles: ReadonlyMap<string, number>,
  columns: number,
  rows: number,
  row: number,
): T.FormulaArea | null => {
  const area = (start: Address, end: Address): T.FormulaArea | null => {
    const first = start.row ?? 1,
      last = end.row ?? rows - 1;
    const found = {
      r0: Math.min(first, last),
      r1: Math.max(first, last),
      c0: Math.min(start.column, end.column),
      c1: Math.max(start.column, end.column),
    };
    return rows > 1 && found.r1 < rows && found.c1 < columns ? found : null;
  };
  if (node.kind === "gone") return null;
  if (node.kind === "range") return area(node.start, node.end);
  if (node.kind === "cell") return area(node.address, node.address);
  const meaning = meaningOf(node, titles, columns);
  if (!meaning) return null;
  if (meaning.kind === "cell") return area(meaning, meaning);
  const { column } = meaning;
  return node.list ? area({ column }, { column }) : area({ column, row }, { column, row });
};

export const readTableFormula: T.ReadFormula = (text, table, row) => {
  const columns = T.width(table);
  const titles = titleColumns(titlesIn(table.lines[0]?.cells, columns));
  return readFormula(text).references.flatMap((node) => {
    const area = areaOf(node, titles, columns, T.rowCount(table), row);
    return area ? [{ from: node.from, to: node.to, area }] : [];
  });
};

export const pointInFormula: T.PointFormula = (text, { from, to }, table, { start, end, columns, row }) => {
  const { free, rangeFrom, call } = readFormula(text.slice(0, from) + text.slice(to)).at(from);
  if (!free) return null;
  const letters = (column: number) => columnLetters(column);
  // Behind `D2:` stands the other end alone, and both ends are cells or both are columns.
  if (rangeFrom) {
    if ((rangeFrom.row === undefined) !== columns) return null;
    return columns ? letters(end.c) : writeAddress({ column: end.c, row: end.r });
  }
  const titles = titleColumns(titlesIn(table.lines[0]?.cells, T.width(table)));
  const first = Math.min(start.c, end.c),
    last = Math.max(start.c, end.c);
  if (columns) {
    if (first !== last || call?.list) return `${letters(first)}:${letters(last)}`;
    // Outside of a function a column is its cell in this row, and a range would be too much.
    return titles.has(letters(first).toLowerCase())
      ? writeAddress({ column: first, row, fixedColumn: true, fixedRow: true })
      : letters(first);
  }
  const top = Math.min(start.r, end.r),
    bottom = Math.max(start.r, end.r);
  if (top === bottom && first === last) return addressText({ column: first, row: top }, titles);
  return `${writeAddress({ column: first, row: top })}:${writeAddress({ column: last, row: bottom })}`;
};
