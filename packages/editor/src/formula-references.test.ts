import { describe, expect, test } from "bun:test";
import * as T from "@k2b/ui/text-editor/model";
import { evaluateFormula } from "./formula";
import { formulaEdits, moveTableFormulas, renameTableColumn, type TableShape } from "./formula-references";
import { columnLetters, GONE, parseFormula } from "./formula-syntax";

const SIZE = 7;
/** Every cell has its own number; the slow calculation moves the cells and looks where each one is. */
type Grid = number[][];
const grid: Grid = Array.from({ length: SIZE }, (_, row) => Array.from({ length: SIZE }, (_, column) => row * SIZE + column));

const applyStep = (source: Grid, step: T.TableStep): Grid => {
  if (step.kind === "sort") return step.places.map((_, now) => source[step.places.indexOf(now)]!);
  const change = <Item>(items: Item[], empty: () => Item): Item[] => {
    const next = [...items];
    if (step.kind === "insert") next.splice(step.at, 0, empty());
    else if (step.kind === "remove") next.splice(step.at, 1);
    else next.splice(step.to, 0, ...next.splice(step.from, 1));
    return next;
  };
  return step.axis === "row"
    ? change(source, () => Array.from({ length: source[0]!.length }, () => -1))
    : source.map((row) => change(row, () => -1));
};

const permutations = (items: number[]): number[][] =>
  items.length < 2 ? [items] : items.flatMap((item, at) => permutations(items.toSpliced(at, 1)).map((rest) => [item, ...rest]));

const steps: T.TableStep[] = (["row", "column"] as const).flatMap((axis) => [
  ...Array.from({ length: SIZE + 1 }, (_, at): T.TableStep => ({ kind: "insert", axis, at })),
  ...Array.from({ length: SIZE }, (_, at): T.TableStep => ({ kind: "remove", axis, at })),
  ...Array.from({ length: SIZE * SIZE }, (_, at) => ({ from: Math.floor(at / SIZE), to: at % SIZE }))
    .filter(({ from, to }) => from !== to)
    .map(({ from, to }): T.TableStep => ({ kind: "move", axis, from, to })),
]);
const sorts = permutations([1, 2, 3, 4, 5, 6]).map((places): T.TableStep => ({ kind: "sort", places: [0, ...places] }));

const columnsUntitled = (width: number): string[] => Array.from({ length: width }, () => "");
const shape = (cells: Grid): TableShape => ({ headers: columnsUntitled(cells[0]!.length), rows: cells.length });
const moved = (source: string, step: T.TableStep, after: Grid): string =>
  T.applyChanges(source, formulaEdits(source, shape(grid), shape(after), step, 0));

/** Which cells a reference names, read from its text alone. */
const cellsOf = (source: string, cells: Grid): number[] | null => {
  const text = source.slice("=SUM(".length, -1);
  if (text === GONE) return null;
  const [first, last = first] = text.split(":").map((address) => {
    const [, letter, row] = /^([A-Z])(\d+)?$/.exec(address)!;
    return { column: letter!.charCodeAt(0) - 65, row: row ? Number(row) - 1 : undefined };
  });
  return cells.flatMap((row, at) =>
    first!.row !== undefined && (at < first!.row || at > last!.row!) ? [] : row.slice(first!.column, last!.column + 1),
  );
};

/** The smallest rectangle of the new table around the cells that stay in the range. */
const expectedCells = (range: { top: number; bottom: number; left: number; right: number }, step: T.TableStep, after: Grid) => {
  const inside = new Set<number>();
  for (let row = range.top; row <= range.bottom; row++)
    for (let column = range.left; column <= range.right; column++) inside.add(grid[row]![column]!);
  if (step.kind === "move") {
    // A moved line leaves the range, unless it lands on a place that the range had or was all of it.
    const [start, end] = step.axis === "row" ? [range.top, range.bottom] : [range.left, range.right];
    if (start !== end && step.from >= start && step.from <= end && (step.to < start || step.to > end))
      for (const [at, cell] of grid.flat().entries())
        if ((step.axis === "row" ? Math.floor(at / SIZE) : at % SIZE) === step.from) inside.delete(cell);
  }
  const places = after.flatMap((row, at) => row.flatMap((cell, column) => (inside.has(cell) ? [{ row: at, column }] : [])));
  if (!places.length) return null;
  const top = Math.min(...places.map((place) => place.row));
  const bottom = Math.max(...places.map((place) => place.row));
  const left = Math.min(...places.map((place) => place.column));
  const right = Math.max(...places.map((place) => place.column));
  return after.slice(top, bottom + 1).flatMap((row) => row.slice(left, right + 1));
};

describe(`every step in a table with ${SIZE} rows and ${SIZE} columns`, () => {
  const name = (row: number, column: number) => `${columnLetters(column)}${row + 1}`;
  const spans = Array.from({ length: SIZE * SIZE }, (_, at) => ({ start: Math.floor(at / SIZE), end: at % SIZE })).filter(
    ({ start, end }) => start <= end,
  );
  const check = (step: T.TableStep, ranges: { top: number; bottom: number; left: number; right: number; source: string }[]) => {
    const after = applyStep(grid, step);
    for (const { source, ...range } of ranges) {
      const next = moved(source, step, after);
      const actual = JSON.stringify(cellsOf(next, after));
      const expected = JSON.stringify(expectedCells(range, step, after));
      if (actual !== expected) throw new Error(`${JSON.stringify(step)}: ${source} became ${next}, cells ${actual} instead of ${expected}`);
    }
  };
  const all = spans.flatMap(({ start: top, end: bottom }) =>
    spans.map(({ start: left, end: right }) => ({ top, bottom, left, right, source: `=SUM(${name(top, left)}:${name(bottom, right)})` })),
  );
  const single = grid.flatMap((cells, row) =>
    cells.map((_, column) => ({ top: row, bottom: row, left: column, right: column, source: `=SUM(${name(row, column)})` })),
  );

  test("insertions, removals and moves of rows and columns", () => {
    expect(steps).toHaveLength(2 * (8 + 7 + 42));
    expect(all).toHaveLength(784);
    for (const step of steps) check(step, [...all, ...single]);
  }, 60_000);

  test("whole columns", () => {
    const letters = spans.map(({ start: left, end: right }) => ({
      top: 1,
      bottom: SIZE - 1,
      left,
      right,
      source: `=SUM(${columnLetters(left)}:${columnLetters(right)})`,
    }));
    // Without a row the address stays whole, so only the columns are compared.
    for (const step of steps.filter((step) => step.kind !== "sort" && step.axis === "column")) {
      const after = applyStep(grid, step);
      for (const { source, ...range } of letters) {
        const next = moved(source, step, after);
        const expected = expectedCells({ ...range, top: 0 }, step, after);
        if (JSON.stringify(cellsOf(next, after)) !== JSON.stringify(expected))
          throw new Error(`${JSON.stringify(step)}: ${source} became ${next}`);
      }
    }
  });

  test("all 720 orders of the rows", () => {
    expect(sorts).toHaveLength(720);
    // Columns do not matter to a sort; all row spans in one column and in two are enough.
    const ranges = [...single.filter(({ left }) => left === 3), ...all.filter(({ left, right }) => left === 2 && right <= 3)];
    for (const step of sorts) check(step, ranges);
  }, 60_000);

  test("the results say the same as the addresses", () => {
    // Powers of two: a sum shows exactly which cells it has.
    const numbers = (cells: Grid) => cells.map((row) => row.map((cell) => (cell < 0 ? "" : String(2 ** cell))));
    for (const step of [...steps, ...sorts.filter((_, at) => at % 24 === 0)]) {
      const after = applyStep(grid, step);
      const rows = numbers(after).slice(1);
      // The formula stands in a column of its own at the end.
      const table = { headers: columnsUntitled(after[0]!.length + 1), rows, currentRow: 0, currentCol: after[0]!.length };
      for (const { source, ...range } of all.filter(({ top, right }) => top > 0 && right % 3 === 0)) {
        const next = moved(source, step, after);
        const cells = expectedCells(range, step, after);
        const result = evaluateFormula(next, table);
        const inHeader = cellsOf(next, after)?.some((cell) => after[0]!.includes(cell) && cell >= 0);
        if (inHeader) continue;
        const expected = cells?.reduce((sum, cell) => (cell < 0 ? sum : sum + 2 ** cell), 0);
        if (cells ? result.kind !== "ok" || result.value !== expected : result.kind !== "error" || result.code !== "REF_GONE")
          throw new Error(`${JSON.stringify(step)}: ${source} became ${next}: ${JSON.stringify(result)} instead of ${expected}`);
      }
    }
  }, 60_000);
});

const table = (source: string): T.Table => T.findTables(source)[0]!;
const after = (source: string, step: T.TableStep) => T.applyChanges(source, moveTableFormulas(table(source), step));
const lines = (...rows: string[][]) => T.tableFromGrid(rows);

describe("what a formula says after a step", () => {
  const insert = (axis: "row" | "column", at: number): T.TableStep => ({ kind: "insert", axis, at });
  const remove = (axis: "row" | "column", at: number): T.TableStep => ({ kind: "remove", axis, at });
  const formula = (source: string, step: T.TableStep, headers = ["Item", "Price", "E", "Total"]) => {
    const text = lines(headers, ["a", "1", "2", source], ["b", "3", "4", ""], ["c", "5", "6", ""]);
    return T.displayCell(table(after(text, step)).lines[2]!.cells[3]!.text);
  };

  test("$ stays, titles stay, and everything else in the formula stays", () => {
    expect(formula('=$B$2 +  b3*Price = "B2"', insert("row", 1))).toBe('=$B$3 +  B4*Price = "B2"');
    expect(formula("=SUM(Price) + SUM(B) + B", insert("column", 0))).toBe("=SUM(Price) + SUM(C) + C");
    expect(formula("=SUM(D4:B2)", insert("row", 2))).toBe("=SUM(D5:B2)");
    expect(formula("=B2 + (", insert("row", 1))).toBe("=B2 + (");
    expect(formula("=B99 + Z1", insert("row", 1))).toBe("=B99 + Z1");
  });

  test("a deleted cell leaves #REF!, never as something that looks like a tag", () => {
    expect(formula("=1 + B2", remove("column", 1))).toBe("=1 +#REF!");
    expect(formula("=SUM(B2:B4)", remove("column", 1))).toBe("=SUM(#REF!)");
    expect(formula("=SUM(B2:B4)", remove("row", 3))).toBe("=SUM(B2:B3)");
    expect(formula("=SUM(Price)", remove("column", 1))).toBe("=SUM(Price)");
    expect(parseFormula("=1 +#REF!").kind).toBe("formula");
  });

  test("a title never takes the meaning of an address", () => {
    // Column E of the title is the third one; the fifth column may be called by its letter only while no title is E.
    expect(formula("=SUM(E)", insert("column", 0))).toBe("=SUM(E)");
    const wide = lines(["a", "b", "c", "E", ""], ["1", "2", "3", "=SUM(E:E)", "=D2"]);
    expect(T.displayCell(table(after(wide, insert("column", 0))).lines[2]!.cells[3]!.text)).toBe("=SUM(F:F)");
    const taken = lines(["x", "", "B"], ["1", "2", "=SUM(A) + A2 + A"]);
    // The first column becomes B, and a title is B: only the full address still names it.
    expect(T.displayCell(table(after(taken, insert("column", 0))).lines[2]!.cells[2]!.text)).toBe("=SUM(B:B) + B2 + $B$2");
  });

  test("hiding the header gives formulas letters instead of titles", () => {
    const text = lines(["Item", "Unit price"], ["a", "1"], ["b", "=SUM(`Unit price`) + B2"]);
    const hidden = after(text, insert("row", 0));
    expect(T.displayCell(table(hidden).lines[3]!.cells[1]!.text)).toBe("=SUM(B:B) + B3");
  });

  test("a new title reaches the formulas that name the old one", () => {
    const rename = (from: string, to: string, source: string, shown = [to]) => {
      const text = lines(["Item", to, "Other"], ["a", "1", source]);
      const start = table(lines(["Item", from, "Other"], ["a", "1", source.includes("Gone") ? source : ""]));
      const changes = renameTableColumn(table(text), 1, { title: from, start, shown: new Set(shown) });
      return T.displayCell(table(T.applyChanges(text, changes)).lines[2]!.cells[2]!.text);
    };
    expect(rename("Price", "Cost", "=SUM(Price) + price * 2")).toBe("=SUM(Cost) + Cost * 2");
    expect(rename("Price", "Net | price", "=SUM(Price)")).toBe("=SUM(`Net | price`)");
    expect(rename("Net price", "Price", "=SUM(`Net price`)")).toBe("=SUM(Price)");
    expect(rename("Price", "", "=SUM(Price) + Price")).toBe("=SUM(B:B) + B");
    expect(rename("Price", "Item", "=SUM(Price)")).toBe("=SUM(B:B)");
    expect(rename("Price", "Cost", '=Other = "Price"')).toBe('=Other = "Price"');
    expect(rename("Price", "A", "=SUM(A:A) + SUM(A)")).toBe("=SUM(A:A) + SUM(A:A)");
    // Somebody else left the title while it was half typed.
    expect(rename("Price", "Cost", "=SUM(Co) + Price", ["C", "Co", "Cost"])).toBe("=SUM(Cost) + Cost");
    // A name that was already unknown before stays an error, and another column keeps its name.
    expect(rename("Price", "Gone too", "=SUM(Gone)", ["Gone", "Gone too"])).toBe("=SUM(Gone)");
    expect(rename("Price", "Others", "=SUM(Other)", ["Other", "Others"])).toBe("=SUM(Other)");
  });

  test("an edit touches only the characters that change", () => {
    const text = lines(["a", "b"], ["1", "=SUM(A2:A3) + A2"], ["2", ""]);
    expect(moveTableFormulas(table(text), insert("row", 1)).map(({ insert }) => insert)).toEqual(["3:A4", "3"]);
    expect(moveTableFormulas(table(text), insert("row", 3))).toEqual([]);
  });
});
