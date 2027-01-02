/** How a menu changes the rows and columns of a table, as edits of its Markdown. The editor loads this after its first part. */
import type { MenuAction, TableStep } from "./markdown-table";
import {
  type Align,
  addCell,
  appendCells,
  type Change,
  escapeCell,
  gridLine,
  hasHeader,
  index,
  rowCount,
  type Table,
  width,
} from "./table-lines";

export const deleteRow = (table: Table, row: number): Change[] => {
  const line = gridLine(table, row),
    previous = table.lines[row];
  return row > 0 && line && previous ? [{ from: previous.to, to: line.to, insert: "" }] : [];
};
/** Move a body row, retaining every untouched row's original source and identities. */
export const moveRow = (source: string, table: Table, row: number, to: number): Change[] => {
  if (!index(row) || !index(to) || row === 0 || to === 0 || row === to) return [];
  const line = gridLine(table, row),
    target = gridLine(table, to),
    previous = table.lines[row];
  if (!line || !target || !previous) return [];
  const insertAt = row < to ? target.to : table.lines[to]!.to;
  return [
    { from: previous.to, to: line.to, insert: "" },
    { from: insertAt, to: insertAt, insert: source.slice(previous.to, line.to) },
  ].sort((a, b) => a.from - b.from);
};

/** Swap adjacent columns, including their alignment, without rewriting other cells. */
export const moveColumn = (table: Table, column: number, to: number): Change[] => {
  if (!index(column) || !index(to) || Math.abs(column - to) !== 1 || column >= table.columns || to >= table.columns) return [];
  // Complete ragged rows first, so a move cannot discard or invent a target.
  if (table.lines.some((line) => line.cells.length !== table.columns)) return [];
  return table.lines
    .flatMap((line) => {
      const a = line.cells[column]!,
        b = line.cells[to]!;
      return a.text === b.text
        ? []
        : [
            { from: a.from, to: a.to, insert: b.text },
            { from: b.from, to: b.to, insert: a.text },
          ];
    })
    .sort((a, b) => a.from - b.from);
};

/**
 * The same move, and it writes the source between the outer pipes of both cells anew, with the spaces and the pipe in
 * between. So whoever types in one of them can tell that it moved. With `moveColumn` alone, two texts would just change.
 */
export const moveWholeColumn = (source: string, table: Table, column: number, to: number): Change[] => {
  const changes = moveColumn(table, column, to);
  if (!changes.length) return [];
  const first = Math.min(column, to),
    last = Math.max(column, to);
  return table.lines.map((line) => {
    const from = line.leadingPipe ? line.pipes[first]! + 1 : first === 0 ? line.from : line.pipes[first - 1]! + 1;
    const end = (line.leadingPipe ? line.pipes[last + 1] : line.pipes[last]) ?? line.to;
    const edits = changes
      .filter((change) => change.from >= from && change.to <= end)
      .map((change) => ({ ...change, from: change.from - from, to: change.to - from }));
    return { from, to: end, insert: applyChanges(source.slice(from, end), edits) };
  });
};

/** A hidden header is an empty GFM header; its former values become the first body row. */
export const toggleHeader = (source: string, table: Table): Change[] => {
  const header = table.lines[0]!,
    separator = table.lines[1]!;
  const newline = header.lineBreak || "\n";
  const marker = source.slice(separator.from, separator.to);
  if (hasHeader(table))
    return [
      { from: table.from, to: table.from, insert: `|${"   |".repeat(table.columns)}${newline}${marker}${newline}` },
      { from: header.to, to: separator.to, insert: "" },
    ];
  const first = table.lines[2];
  if (!first || !first.cells.some((cell) => cell.text) || first.cells.length > table.columns) return [];
  const padding = appendCells(first, table.columns - first.cells.length)[0]?.insert ?? "";
  return [
    { from: table.from, to: first.from, insert: "" },
    { from: first.to, to: first.to, insert: `${padding}${newline}${marker}` },
  ];
};

/** Delete only the selected table; surrounding prose remains byte-for-byte intact. */
export const deleteTable = (table: Table): Change[] => [{ from: table.from, to: table.to, insert: "" }];

/** Insert before `at`, including at the widest row's end; pad ragged rows without dropping cells. */
export const insertColumn = (table: Table, at: number): Change[] => {
  if (!index(at) || at > width(table)) return [];
  return table.lines.flatMap((line, i) => {
    if (at >= line.cells.length) return appendCells(line, at - line.cells.length + 1, i === 1);
    const pos = line.leadingPipe ? line.pipes[at]! + 1 : at === 0 ? line.from : line.pipes[at - 1]! + 1;
    return [{ from: pos, to: pos, insert: (at === 0 && !line.leadingPipe ? "|" : "") + (i === 1 ? " --- |" : "   |") }];
  });
};
/** Complete a ragged grid without changing or removing any existing cell. */
export const completeColumns = (table: Table): Change[] => {
  const columns = width(table);
  return table.lines.flatMap((line, i) => appendCells(line, columns - line.cells.length, i === 1));
};

export const deleteColumn = (table: Table, col: number): Change[] => {
  if (!index(col) || col >= width(table) || (table.columns <= 1 && col < table.columns)) return [];
  return table.lines.flatMap((line, row) => {
    if (col >= line.cells.length) return [];
    const before = line.leadingPipe ? line.pipes[col]! : col === 0 ? line.from - 1 : line.pipes[col - 1]!;
    const after = line.leadingPipe ? line.pipes[col + 1] : line.pipes[col];
    // A blank physical line would end the table and orphan later body rows.
    // Preserve a delimiter as the explicit empty row, or insert one if absent.
    if (line.cells.length === 1 && !line.leadingPipe) {
      return [{ from: line.from, to: after ?? line.to, insert: after === undefined ? "|" : "" }];
    }
    // Keep the last delimiter when reducing to one cell. Lezer additionally
    // needs a trailing delimiter on a one-cell separator (a leading one alone
    // is not recognized), so add it only on that marker line when necessary.
    if (line.cells.length === 2 && !line.trailingPipe) {
      if (col === 1) return [{ from: before + 1, to: line.to, insert: "" }];
      if (!line.leadingPipe)
        return [{ from: line.from, to: after!, insert: "" }, ...(row === 1 ? [{ from: line.to, to: line.to, insert: "|" }] : [])];
      return [{ from: before + 1, to: after! + 1, insert: "" }, ...(row === 1 ? [{ from: line.to, to: line.to, insert: "|" }] : [])];
    }
    // With omitted outer pipes, remove the preceding delimiter for the last cell.
    if (after === undefined && col > 0) return [{ from: before, to: line.to, insert: "" }];
    if (after === undefined) return [{ from: before + 1, to: line.to, insert: "" }];
    return [{ from: before + 1, to: after + 1, insert: "" }];
  });
};

/** The step of a menu action; null when every cell keeps its place. */
export const stepOf = (table: Table, action: MenuAction, row: number, column: number): TableStep | null => {
  switch (action) {
    case "rowAbove":
      return { kind: "insert", axis: "row", at: Math.max(1, row) };
    case "rowBelow":
      return { kind: "insert", axis: "row", at: row + 1 };
    case "deleteRow":
      return { kind: "remove", axis: "row", at: row };
    case "moveRowUp":
      return { kind: "move", axis: "row", from: row, to: row - 1 };
    case "moveRowDown":
      return { kind: "move", axis: "row", from: row, to: row + 1 };
    case "colLeft":
      return { kind: "insert", axis: "column", at: column };
    case "colRight":
      return { kind: "insert", axis: "column", at: column + 1 };
    case "deleteCol":
      return { kind: "remove", axis: "column", at: column };
    case "moveColLeft":
      return { kind: "move", axis: "column", from: column, to: column - 1 };
    case "moveColRight":
      return { kind: "move", axis: "column", from: column, to: column + 1 };
    // A hidden header is an empty row above the former one.
    case "toggleHeader":
      return { kind: hasHeader(table) ? "insert" : "remove", axis: "row", at: 0 };
    default:
      return null;
  }
};

export const setAlign = (table: Table, col: number, align: Align): Change[] => {
  if (!index(col)) return [];
  const cell = table.lines[1]?.cells[col];
  if (!cell) return [];
  const result: Change[] = [];
  const left = align === "left" || align === "center",
    right = align === "right" || align === "center";
  const hasLeft = cell.text.startsWith(":"),
    hasRight = cell.text.endsWith(":");
  if (left !== hasLeft) result.push({ from: cell.from, to: cell.from + Number(hasLeft), insert: left ? ":" : "" });
  if (right !== hasRight) result.push({ from: cell.to - Number(hasRight), to: cell.to, insert: right ? ":" : "" });
  return result;
};

/** First grid row is the header; pad short rows, preserve every extra cell. */
export const tableFromGrid = (grid: string[][]): string => {
  const columns = grid.reduce((max, row) => Math.max(max, row.length), 1);
  const rows = (grid.length ? grid : [[]]).map(
    (row) => `| ${Array.from({ length: columns }, (_, col) => escapeCell(row[col] ?? "")).join(" | ")} |`,
  );
  rows.splice(1, 0, `|${" --- |".repeat(columns)}`);
  return rows.join("\n");
};

/** Quoted TSV (including doubled quotes and embedded newlines). Invalid quotes stay raw. */
export const parseTsv = (text: string): string[][] | null => {
  if (!text.includes("\t")) return null;
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else cell += ch;
    } else if (ch === '"' && cell === "" && !closed) quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
      closed = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      closed = false;
    } else if (closed) return null;
    else cell += ch;
  }
  if (quoted) return null;
  if (cell !== "" || row.length || closed) {
    row.push(cell);
    rows.push(row);
  }
  return rows.length ? rows : null;
};

/** Source identities, never visual row indexes, decide menu and shortcut boundaries. */
export const actionAllowed = (t: Table, r: number, c: number, action: MenuAction): boolean => {
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rowCount(t) || c < 0 || c >= width(t)) return false;
  switch (action) {
    case "rowAbove":
    case "deleteRow":
      return r > 0;
    case "moveRowUp":
      return r > 1;
    case "moveRowDown":
      return r > 0 && r < rowCount(t) - 1;
    case "deleteCol":
      return t.columns > 1 || c >= t.columns;
    case "moveColLeft":
    case "moveColRight":
      return (
        c < t.columns && (action === "moveColLeft" ? c > 0 : c < t.columns - 1) && t.lines.every((line) => line.cells.length === t.columns)
      );
    case "toggleHeader":
      return hasHeader(t) || !!(t.lines[2]?.cells.some((cell) => cell.text) && t.lines[2].cells.length <= t.columns);
    default:
      return true;
  }
};

/** Apply sorted or unsorted, non-overlapping edits in old-document coordinates. */
export const applyChanges = (doc: string, changes: Change[]): string => {
  const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let result = "",
    pos = 0;
  for (const change of sorted) {
    if (!index(change.from) || !index(change.to) || change.from < pos || change.to < change.from || change.to > doc.length)
      throw new RangeError("Invalid or overlapping table changes");
    result += doc.slice(pos, change.from) + change.insert;
    pos = change.to;
  }
  return result + doc.slice(pos);
};

/** Displayed text for one cell, also for one that a short row lacks. `cellChanges` comes as an argument, as below. */
export const writeCell = (
  cellChanges: (raw: string, next: string, from: number) => Change[],
  table: Table,
  row: number,
  column: number,
  text: string,
): Change[] => {
  const cell = gridLine(table, row)?.cells[column];
  if (cell) return cellChanges(cell.text, text, cell.from);
  const change = addCell(table, row, column, escapeCell(text));
  return change ? [change] : [];
};

/** `planWithCells` of the table model; `findTables` comes as an argument, so that this file needs no parser. */
export const planCells = <Edit extends Change, CellEdit extends Change>(
  findTables: (doc: string) => Table[],
  source: string,
  table: Table,
  edits: readonly CellEdit[],
  plan: (source: string, table: Table) => Edit[],
): { cells: CellEdit[]; structure: Edit[] } => {
  if (!edits.length) return { cells: [], structure: plan(source, table) };
  const sorted = [...edits].sort((a, b) => a.from - b.from);
  const edited = applyChanges(source, sorted);
  const target = findTables(edited).find((candidate) => candidate.from === table.from);
  if (!target) return { cells: [], structure: plan(source, table) };
  // The ends of a structural edit are ends of cells, so they never lie inside an edited part.
  const inSource = (at: number): number => {
    let shift = 0;
    for (const edit of sorted) {
      if (edit.from + shift + edit.insert.length > at) break;
      shift += edit.insert.length - (edit.to - edit.from);
    }
    return at - shift;
  };
  const structure = plan(edited, target).map((edit) => ({ ...edit, from: inSource(edit.from), to: inSource(edit.to) }));
  const cells = structure.length ? sorted.filter((cell) => !structure.some((edit) => cell.from >= edit.from && cell.to <= edit.to)) : [];
  return { cells, structure };
};
