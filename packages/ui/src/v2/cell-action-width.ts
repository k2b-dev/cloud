import type { ActionsColumn, TableColumn } from "./cell-actions";
import type { ColumnWidth } from "./types";

// Without a component, so the layout of a table can be counted where nothing is drawn.

export const holdsActions = <T>(column: TableColumn<T>): column is ActionsColumn<T> => column.actions !== undefined;

const SYMBOL_PX = 44;
const LINE_PX = 1;
const WORDS: ColumnWidth = { min: 120, default: 240 };

/** The width of a column as the table counts with it. */
export const widthOf = <T>(column: TableColumn<T>): ColumnWidth | undefined => {
  if (!holdsActions(column)) return column.width;
  const { symbols } = column.actions;
  return symbols ? { fixed: SYMBOL_PX * symbols.length + LINE_PX } : (column.width ?? WORDS);
};
