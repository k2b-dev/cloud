/**
 * Pure GFM table edits in original Markdown coordinates. Markdown is the only
 * model; callers reparse after applying a transaction. No repair of damaged
 * tables or prose is attempted. Extra and missing body cells remain inspectable.
 */
import type { ChangeDesc } from "@codemirror/state";
import { appendCells, type Change, escapeCell, normalizeBreaks, type Table, width } from "./table-lines";
import { planCells, writeCell } from "./table-ops";
import { scanTables, tableIssues } from "./table-scan";

export {
  type Align,
  addCell,
  type Cell,
  type Change,
  escapeCell,
  gridLine,
  insertRow,
  type Line,
  rowCount,
  type Table,
  width,
} from "./table-lines";
export {
  applyChanges,
  completeColumns,
  deleteColumn,
  deleteRow,
  deleteTable,
  insertColumn,
  moveColumn,
  moveRow,
  moveWholeColumn,
  parseTsv,
  setAlign,
  stepOf,
  tableFromGrid,
  toggleHeader,
} from "./table-ops";

/** Whether a place in a text lies inside one character, such as an emoji. */
const splitsCharacter = (value: string, at: number) => value.codePointAt(at - 1)! > 0xffff;

/** Only top-level Lezer GFM tables: never code, block quotes, or list items. */
export const findTables = (doc: string): Table[] => scanTables(doc).tables;

export const tableAt = (doc: string, pos: number): Table | null =>
  findTables(doc).find((table) => pos >= table.from && pos <= table.to) ?? null;

/** Problems that must stay visible before formatted output is sent. This only inspects; it does not repair any text. */
export const inspectTableStructure = (doc: string): { extraCells: boolean; missingSeparator: boolean } => tableIssues(scanTables(doc));
/** Display text and a raw offset for every displayed UTF-16 boundary. */
export const cellDisplayMap = (raw: string): { text: string; offsets: number[] } => {
  let text = "";
  const offsets = [0];
  for (let i = 0; i < raw.length; ) {
    const escaped = raw[i] === "\\" && (raw[i + 1] === "\\" || raw[i + 1] === "|");
    text += raw[i + (escaped ? 1 : 0)]!;
    i += escaped ? 2 : 1;
    offsets.push(i);
  }
  return { text, offsets };
};
/** Decode only table pipes and backslashes; leave inline Markdown source editable. */
export const displayCell = (raw: string): string => cellDisplayMap(raw).text;

/**
 * One minimal contiguous source edit from literal displayed input. Unchanged
 * escapes keep their exact bytes, including noncanonical lone backslashes.
 * `from` is the old cell's absolute start; input must NOT be pre-escaped.
 */
export const cellChanges = (raw: string, nextDisplayed: string, from: number): Change[] => {
  const { text, offsets } = cellDisplayMap(raw);
  const next = normalizeBreaks(nextDisplayed);
  if (text === next) return [];
  let prefix = 0,
    suffix = 0;
  while (prefix < text.length && prefix < next.length && text[prefix] === next[prefix]) prefix++;
  if (splitsCharacter(text, prefix) || splitsCharacter(next, prefix)) prefix--;
  while (
    suffix < text.length - prefix &&
    suffix < next.length - prefix &&
    text[text.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix++;
  if (splitsCharacter(text, text.length - suffix) || splitsCharacter(next, next.length - suffix)) suffix--;
  const end = offsets[text.length - suffix]!;
  let start = offsets[prefix]!;
  let insert = escapeCell(next.slice(prefix, next.length - suffix));
  // A lone slash can consume the inserted pipe escape without changing the
  // displayed text, yet expose a structural pipe. Check source parity too.
  const candidate = raw.slice(0, start) + insert + raw.slice(end);
  let exposedPipe = false,
    escaped = false;
  for (const ch of candidate) {
    if (ch === "|" && !escaped) exposedPipe = true;
    escaped = ch === "\\" && !escaped;
  }
  // Newly exposing a final lone slash could escape an adjacent closing pipe.
  // Existing trailing escapes in an untouched suffix retain their bytes.
  if ((displayCell(candidate) !== next || exposedPipe || (escaped && suffix === 0)) && prefix > 0) {
    prefix--;
    start = offsets[prefix]!;
    insert = escapeCell(next.slice(prefix, next.length - suffix));
  }
  let to = end;
  while (start < to && insert && raw[start] === insert[0] && !splitsCharacter(raw, start + 1) && !splitsCharacter(insert, 1)) {
    start++;
    insert = insert.slice(1);
  }
  while (
    start < to &&
    insert &&
    raw[to - 1] === insert.at(-1) &&
    !splitsCharacter(raw, to - 1) &&
    !splitsCharacter(insert, insert.length - 1)
  ) {
    to--;
    insert = insert.slice(0, -1);
  }
  return [{ from: from + start, to: from + to, insert }];
};

/**
 * Map an edit based on an old cell through intervening document changes.
 * Deletes only surviving old-source spans (iterGaps), preserving remote inserts
 * and excluding replaced/deleted identities. Returns current-document offsets.
 * The caller must first verify that the mapped range is still the same cell;
 * concurrent structural/escape edits require resyncing its displayed snapshot.
 */
export const mappedCellChanges = (raw: string, nextDisplayed: string, from: number, changes: ChangeDesc): Change[] => {
  const edit = cellChanges(raw, nextDisplayed, from)[0];
  if (!edit) return [];
  const result: Change[] = [];
  changes.iterGaps((oldFrom, newFrom, length) => {
    const a = Math.max(edit.from, oldFrom),
      b = Math.min(edit.to, oldFrom + length);
    if (a < b) result.push({ from: newFrom + a - oldFrom, to: newFrom + b - oldFrom, insert: "" });
  });
  if (edit.insert) {
    const at = changes.mapPos(edit.from, 1);
    const deletion = result.find((change) => change.from === at);
    if (deletion) deletion.insert = edit.insert;
    else result.push({ from: at, to: at, insert: edit.insert });
  }
  return result.sort((a, b) => a.from - b.from || a.to - b.to);
};

/** Spike-compatible escaped RAW input; fills ragged cells within the existing grid width. */
export const setCellText = (table: Table, row: number, col: number, next: string): Change[] =>
  writeCell(cellChanges, table, row, col, displayCell(next));

export type MenuAction =
  | "completeColumns"
  | "rowAbove"
  | "rowBelow"
  | "colLeft"
  | "colRight"
  | "deleteRow"
  | "deleteCol"
  | "moveRowUp"
  | "moveRowDown"
  | "moveColLeft"
  | "moveColRight"
  | "toggleHeader"
  | "deleteTable"
  | "alignLeft"
  | "alignCenter"
  | "alignRight";

/** How rows or columns change their place. Rows count from the header, which is 0. */
export type TableStep =
  | { kind: "insert"; axis: "row" | "column"; at: number }
  | { kind: "remove"; axis: "row" | "column"; at: number }
  | { kind: "move"; axis: "row" | "column"; from: number; to: number }
  /** The new row of each row, the header included. */
  | { kind: "sort"; places: readonly number[] };

/**
 * Edits formulas after one person changed the title of a column, in a table that has the new title. `title` is what it
 * was before their first change, `start` the table at that moment, and `shown` every title it has had since.
 */
export type RenameFormulas = (table: Table, column: number, edit: { title: string; start: Table; shown: ReadonlySet<string> }) => Change[];
/**
 * Edits formulas so that they keep naming the same cells through a step; in the coordinates before it. `loses` marks an
 * address whose line goes away, or a range that loses the line at one of its ends: the new text does not tell the old one.
 */
export type FormulaChange = Change & { loses?: true };
export type MoveFormulas = (table: Table, step: TableStep) => FormulaChange[];
/** The corners of some cells. Rows count from the header, which is 0. */
export type FormulaArea = { r0: number; r1: number; c0: number; c1: number };
/** An address or a name in a formula, finished or not, and the cells of the table that it means. */
export type FormulaReference = { from: number; to: number; area: FormulaArea };
/** The references of a formula in this row that lead to cells of its table, in the order of the text. */
export type ReadFormula = (text: string, table: Table, row: number) => FormulaReference[];
/**
 * The address that a person adds by pointing at cells, in place of the text between `from` and `to`; null where no address
 * can stand. `columns` means whole columns. `start` is where they began and `end` where they are now.
 */
export type PointFormula = (
  text: string,
  place: { from: number; to: number },
  table: Table,
  target: { start: { r: number; c: number }; end: { r: number; c: number }; columns: boolean; row: number },
) => string | null;

/**
 * Edits inside cells together with a change of rows or columns, both in the coordinates of the source. The structure is
 * planned on the edited cells, because moving a row or a column writes its text again; `cells` keeps the other edits.
 */
export const planWithCells = <Edit extends Change, CellEdit extends Change>(
  source: string,
  table: Table,
  edits: readonly CellEdit[],
  plan: (source: string, table: Table) => Edit[],
): { cells: CellEdit[]; structure: Edit[] } => planCells(findTables, source, table, edits, plan);

/**
 * Settle recognized ragged GFM tables without deleting or rewriting source.
 * Extra cells become named-grid positions with empty headers, never discarded.
 * Unrecognizable tables remain raw text for the application's check state;
 * code, quotes and lists are not repair candidates.
 */
export const repairTables = (doc: string, maxLength: number): Change[] => {
  if (!Number.isSafeInteger(maxLength) || maxLength < 0) throw new RangeError("Invalid repair text budget");
  const candidates = findTables(doc)
    .map((table) => ({ table, columns: width(table) }))
    .filter(({ table, columns }) => table.lines.some((line) => line.cells.length !== columns));
  let length = doc.length;
  // A wide row followed by many short rows can require quadratic padding.
  // Count first; leave the damage visible if the document budget cannot fit it.
  for (const { table, columns } of candidates) {
    for (const [row, line] of table.lines.entries()) {
      const count = columns - line.cells.length;
      length += count * (row === 1 ? 6 : 4) + (line.trailingPipe ? 0 : 2);
      if (length > maxLength) return [];
    }
  }
  return candidates.flatMap(({ table, columns }) =>
    table.lines.flatMap((line, row) => {
      const padding = appendCells(line, columns - line.cells.length, row === 1);
      if (padding.length) return padding;
      // Surviving peer text after append undo becomes an explicit extra cell.
      return line.trailingPipe ? [] : [{ from: line.to, to: line.to, insert: " |" }];
    }),
  );
};
