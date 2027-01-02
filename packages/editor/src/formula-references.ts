/**
 * Keeps the formulas of a table on their cells while its rows and columns move. Pure: the browser and the server both
 * call it for the same step, so a formula reads the same wherever somebody moved a row.
 *
 * A formula keeps the text that a person typed as long as it still means the same. An address follows its cell. A range
 * keeps its cells: it grows with a row inserted inside, shrinks when one of its ends leaves, and stays when something
 * moves within it. An address whose cell is gone becomes `#REF!`.
 */
import * as T from "@k2b/ui/text-editor/model";
import { isFormula } from "./formula";
import {
  type Address,
  columnLetters,
  GONE,
  meaningOf,
  parseFormula,
  type ReferenceNode,
  titleColumns,
  writeAddress,
} from "./formula-syntax";

/** What a formula can name: the titles of the columns, and how many rows there are with the header. */
export type TableShape = { headers: readonly string[]; rows: number };
type Edit = T.FormulaChange;
type Span = { start: number; end: number };

/** Where a row or column stands after the step; null when it is gone. */
const placeAfter = (step: T.TableStep, axis: "row" | "column", index: number): number | null => {
  if (step.kind === "sort") return axis === "row" ? (step.places[index] ?? index) : index;
  if (step.axis !== axis) return index;
  if (step.kind === "insert") return index < step.at ? index : index + 1;
  if (step.kind === "remove") return index === step.at ? null : index < step.at ? index : index - 1;
  if (index === step.from) return step.to;
  if (index > step.from && index <= step.to) return index - 1;
  return index < step.from && index >= step.to ? index + 1 : index;
};

/** The line that leaves a range with the step. */
const leavingLine = (step: T.TableStep, axis: "row" | "column", { start, end }: Span): number | undefined => {
  if (step.kind === "sort" || step.axis !== axis) return undefined;
  if (step.kind === "remove") return step.at;
  const within = (at: number) => at >= start && at <= end;
  return step.kind === "move" && start !== end && within(step.from) && !within(step.to) ? step.from : undefined;
};

const spanAfter = (step: T.TableStep, axis: "row" | "column", { start, end }: Span): Span | null => {
  if (step.kind === "sort") {
    if (axis === "column") return { start, end };
    const places = step.places.slice(start, end + 1);
    return { start: places.reduce((a, b) => Math.min(a, b)), end: places.reduce((a, b) => Math.max(a, b)) };
  }
  if (step.kind === "move" && step.axis === axis && start !== end)
    if (Math.min(step.from, step.to) >= start && Math.max(step.from, step.to) <= end) return { start, end };
  const leaving = leavingLine(step, axis, { start, end });
  // The lines of a range keep their order, so its new ends are where its first and last remaining line stand.
  const first = start === leaving ? start + 1 : start;
  const last = end === leaving ? end - 1 : end;
  return first > last ? null : { start: placeAfter(step, axis, first)!, end: placeAfter(step, axis, last)! };
};

const sorted = (a: number, b: number): Span => ({ start: Math.min(a, b), end: Math.max(a, b) });
const ADDRESSES = /^[A-Za-z0-9$:]+$/;
const WORD = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export const writeTitle = (title: string): string => (WORD.test(title) ? title : `\`${title.replace(/[\\`]/g, "\\$&")}\``);

/** Titles win over addresses, so a new title can take the meaning of an address; `$` marks one that is no title. */
export const addressText = (address: Address & { row: number }, titles: ReadonlyMap<string, number>): string => {
  const text = writeAddress(address);
  return titles.has(text.toLowerCase()) ? writeAddress({ ...address, fixedColumn: true, fixedRow: true }) : text;
};

const referenceAfter = (
  node: ReferenceNode,
  typed: string,
  before: TableShape,
  after: TableShape,
  step: T.TableStep | null,
  ownRow: number,
): string => {
  if (node.kind === "gone") return typed;
  const place = (axis: "row" | "column", index: number) => (step ? placeAfter(step, axis, index) : index);
  const columns = before.headers.length;
  const titles = titleColumns(after.headers);
  const cell = (address: Address & { row: number }): string => {
    if (address.column >= columns || address.row >= before.rows) return typed;
    const column = place("column", address.column);
    const row = place("row", address.row);
    return column === null || row === null ? GONE : addressText({ ...address, column, row }, titles);
  };
  if (node.kind === "cell") return cell(node.address);
  if (node.kind === "range") {
    const { start, end } = node;
    if (Math.max(start.column, end.column) >= columns || Math.max(start.row ?? 0, end.row ?? 0) >= before.rows) return typed;
    const across = sorted(start.column, end.column);
    const newColumns = step ? spanAfter(step, "column", across) : across;
    const down = start.row === undefined || end.row === undefined ? undefined : sorted(start.row, end.row);
    const newRows = down && step ? spanAfter(step, "row", down) : down;
    if (!newColumns || newRows === null) return GONE;
    // `D5:D2` stays in the order it was typed.
    const corner = (address: Address, other: Address): string =>
      writeAddress({
        ...address,
        column: address.column <= other.column ? newColumns.start : newColumns.end,
        ...(newRows ? { row: address.row! <= other.row! ? newRows.start : newRows.end } : {}),
      });
    if (start === end) return corner(start, end);
    return `${corner(start, end)}:${corner(end, start)}`;
  }
  const meaning = meaningOf(node, titleColumns(before.headers), columns);
  if (!meaning) return typed;
  const now = meaningOf(node, titles, after.headers.length);
  if (meaning.kind === "cell") {
    if (meaning.row >= before.rows) return typed;
    const text = cell(meaning);
    const same = now?.kind === "cell" && now.column === place("column", meaning.column) && now.row === place("row", meaning.row);
    return same ? typed : text;
  }
  const column = place("column", meaning.column);
  if (column !== null && now?.kind === "column" && now.column === column) return typed;
  // The title of a deleted column says more than #REF!, as long as nothing else answers to it.
  if (column === null) return meaning.title && !now ? typed : GONE;
  const title = after.headers[column] ?? "";
  if (meaning.title && title && titles.get(title.toLowerCase()) === column) return writeTitle(title);
  const letters = columnLetters(column);
  const taken = titles.has(letters.toLowerCase());
  if (node.list) return taken || meaning.title ? `${letters}:${letters}` : letters;
  return taken ? writeAddress({ column, row: ownRow, fixedColumn: true, fixedRow: true }) : letters;
};

/** Whether a range loses the line at one of its ends; one inside comes back when the line does. */
const isShrunk = (node: ReferenceNode, step: T.TableStep): boolean => {
  if (node.kind !== "range") return false;
  const { start, end } = node;
  const losesEnd = (axis: "row" | "column", span: Span) => {
    const line = leavingLine(step, axis, span);
    return span.start !== span.end && (line === span.start || line === span.end);
  };
  return (
    losesEnd("column", sorted(start.column, end.column)) ||
    (start.row !== undefined && end.row !== undefined && losesEnd("row", sorted(start.row, end.row)))
  );
};

/**
 * The edits after which a formula means in the table `after` what it meant in `before`. Without a step only titles
 * changed. `ownRow` is the grid row of the formula after the step.
 */
export const formulaEdits = (source: string, before: TableShape, after: TableShape, step: T.TableStep | null, ownRow: number): Edit[] => {
  const parsed = parseFormula(source);
  if (parsed.kind === "error") return [];
  return parsed.references.flatMap((node) => {
    const typed = source.slice(node.from, node.to);
    const insert = referenceAfter(node, typed, before, after, step, ownRow);
    if (insert === typed) return [];
    const loses = insert === GONE || (step && isShrunk(node, step)) ? { loses: true as const } : {};
    // A `#` after a space would start a tag.
    if (insert === GONE) return [{ from: source.slice(0, node.from).trimEnd().length, to: node.to, insert, ...loses }];
    if (!ADDRESSES.test(typed) || !ADDRESSES.test(insert)) return [{ from: node.from, to: node.to, insert, ...loses }];
    // `D3` to `E3` changes one character, so what other people type in the same formula meanwhile stays where it is.
    let start = 0;
    let end = 0;
    const length = Math.min(typed.length, insert.length) - 1;
    while (start < length && typed[start] === insert[start]) start++;
    while (end < length - start && typed.at(-1 - end) === insert.at(-1 - end)) end++;
    return [{ from: node.from + start, to: node.to - end, insert: insert.slice(start, insert.length - end), ...loses }];
  });
};

const gridOf = (table: T.Table): T.Cell[][] => table.lines.filter((_, line) => line !== 1).map((line) => line.cells);
export const titlesIn = (cells: readonly T.Cell[] | undefined, columns: number): string[] =>
  Array.from({ length: columns }, (_, column) => T.displayCell(cells?.[column]?.text ?? ""));

const shapeAfter = (before: TableShape, grid: readonly T.Cell[][], step: T.TableStep): TableShape => {
  if (step.kind === "sort") return before;
  const change = step.kind === "insert" ? 1 : step.kind === "remove" ? -1 : 0;
  if (step.axis === "row") {
    const headers =
      step.kind === "move" || step.at > 0 ? before.headers : titlesIn(step.kind === "insert" ? undefined : grid[1], before.headers.length);
    return { headers, rows: before.rows + change };
  }
  const headers = [...before.headers];
  if (step.kind === "insert") headers.splice(step.at, 0, "");
  else {
    const [title] = headers.splice(step.kind === "move" ? step.from : step.at, 1);
    if (step.kind === "move") headers.splice(step.to, 0, title ?? "");
  }
  return { headers, rows: before.rows };
};

const tableEdits = (table: T.Table, before: TableShape, after: TableShape, step: T.TableStep | null): Edit[] =>
  gridOf(table).flatMap((cells, row) =>
    cells.flatMap((cell) => {
      const { text, offsets } = T.cellDisplayMap(cell.text);
      if (!isFormula(text)) return [];
      return formulaEdits(text, before, after, step, (step && placeAfter(step, "row", row)) ?? row).map((edit) => ({
        ...edit,
        from: cell.from + offsets[edit.from]!,
        to: cell.from + offsets[edit.to]!,
        insert: T.escapeCell(edit.insert),
      }));
    }),
  );

/** Edits in the source of the table as it stands before the step. */
export const moveTableFormulas: T.MoveFormulas = (table, step) => {
  const grid = gridOf(table);
  const before = { headers: titlesIn(grid[0], T.width(table)), rows: grid.length };
  return tableEdits(table, before, shapeAfter(before, grid, step), step);
};

/** The names in the formulas of a table, in lower case, that no column answers to. */
const unknownNames = (table: T.Table): Set<string> => {
  const titles = titleColumns(titlesIn(table.lines[0]?.cells, T.width(table)));
  return new Set(
    gridOf(table)
      .flat()
      .flatMap((cell) => {
        const text = T.displayCell(cell.text);
        const parsed = isFormula(text) ? parseFormula(text) : null;
        return parsed?.kind === "formula" ? parsed.references : [];
      })
      .flatMap((node) => (node.kind === "col" && !meaningOf(node, titles, T.width(table)) ? [node.name.toLowerCase()] : [])),
  );
};

/** Edits in a table after a person changed the title of a column: formulas that named the old one name the new one. */
export const renameTableColumn: T.RenameFormulas = (table, column, { title, start, shown }) => {
  const after = { headers: titlesIn(table.lines[0]?.cells, T.width(table)), rows: T.rowCount(table) };
  const from = (previous: string) =>
    tableEdits(table, { ...after, headers: after.headers.map((now, at) => (at === column ? previous : now)) }, after, null);
  const edits = from(title);
  // Somebody else who left the title earlier gave the formulas what it was then. A name that was unknown before is none.
  const unknown = unknownNames(table);
  const before = unknownNames(start);
  for (const other of new Set([...shown].map((name) => name.toLowerCase())))
    if (other !== title.toLowerCase() && unknown.has(other) && !before.has(other))
      edits.push(...from(other).filter((edit) => !edits.some((known) => known.from === edit.from)));
  return edits.sort((a, b) => a.from - b.from);
};
