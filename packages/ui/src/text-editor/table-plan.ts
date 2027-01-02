/** What a menu action does to the Markdown of a table, and where the person is afterwards. */
import type { MenuAction, MoveFormulas } from "./markdown-table";
import { type Change, hasHeader, insertRow, type Table } from "./table-lines";
import * as T from "./table-ops";

/** The same edits that the server plans for this action, together with those of the formulas that name cells by address. */
export const planAction = (
  findTables: (doc: string) => Table[],
  source: string,
  table: Table,
  action: MenuAction,
  r: number,
  c: number,
  moveFormulas?: MoveFormulas,
): Change[] => {
  const ops: Record<MenuAction, (source: string, t: Table) => Change[]> = {
    completeColumns: (_, t) => T.completeColumns(t),
    rowAbove: (_, t) => insertRow(t, Math.max(0, r - 1)),
    rowBelow: (_, t) => insertRow(t, r),
    colLeft: (_, t) => T.insertColumn(t, c),
    colRight: (_, t) => T.insertColumn(t, c + 1),
    deleteRow: (_, t) => T.deleteRow(t, r),
    deleteCol: (_, t) => T.deleteColumn(t, c),
    moveRowUp: (source, t) => T.moveRow(source, t, r, r - 1),
    moveRowDown: (source, t) => T.moveRow(source, t, r, r + 1),
    moveColLeft: (source, t) => T.moveWholeColumn(source, t, c, c - 1),
    moveColRight: (source, t) => T.moveWholeColumn(source, t, c, c + 1),
    toggleHeader: (source, t) => T.toggleHeader(source, t),
    deleteTable: (_, t) => T.deleteTable(t),
    alignLeft: (_, t) => T.setAlign(t, c, "left"),
    alignCenter: (_, t) => T.setAlign(t, c, "center"),
    alignRight: (_, t) => T.setAlign(t, c, "right"),
  };
  // One step, together with the formulas that name these rows or columns.
  const step = T.stepOf(table, action, r, c);
  const formulas = (step && moveFormulas?.(table, step)) ?? [];
  const { cells, structure } = T.planCells(findTables, source, table, formulas, ops[action]);
  return [...cells, ...structure];
};

/** The cell that the person goes on in after an action on the cell in row `r` and column `c`. */
export const cellAfter = (table: Table, action: MenuAction, r: number, c: number): { r: number; c: number } => {
  const next: Partial<Record<MenuAction, [number, number]>> = {
    moveRowUp: [r - 1, c],
    moveRowDown: [r + 1, c],
    moveColLeft: [r, c - 1],
    moveColRight: [r, c + 1],
    toggleHeader: [hasHeader(table) ? r + 1 : Math.max(0, r - 1), c],
    rowAbove: [r === 0 ? 1 : r, c],
    rowBelow: [r + 1, c],
    colLeft: [r, c],
    colRight: [r, c + 1],
    deleteRow: [Math.max(1, r - 1), c],
    deleteCol: [r, Math.max(0, c - 1)],
  };
  const [row, column] = next[action] ?? [r, c];
  return { r: row, c: column };
};
