/**
 * A large generated collection of formulas in the spelling that existed before cell addresses. The stored results were
 * calculated by the engine of that time, one line for each table; a formula that somebody wrote back then must never
 * show another result.
 *
 * `UPDATE_FORMULA_COLLECTION=1 bun test src/formula-collection.test.ts` writes the results again. Do that only when the
 * collection itself changes, with an engine that is known to be right.
 */
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { evaluateFormula, evaluateTableCell, formatValue } from "./formula";
import { formulaCollection } from "./formula-collection.fixture";

const stored = new URL("./formula-collection.results.txt", import.meta.url);

beforeAll(() => {
  setSystemTime(new Date(2026, 9, 5, 12, 30, 15));
});
afterAll(() => {
  setSystemTime();
});

const shown = (result: ReturnType<typeof evaluateFormula>): string =>
  result.kind === "ok"
    ? `${typeof result.value}:${typeof result.value === "number" ? result.value : formatValue(result.value)}`
    : [result.code, result.suggestion ?? "", result.unread ? JSON.stringify(result.unread) : ""].join("|").replace(/\|+$/, "");

const results = () =>
  formulaCollection().map(({ headers, rows, formulas }) => [
    ...rows.flatMap((row, currentRow) =>
      headers.map((_, currentCol) => shown(evaluateTableCell(currentRow, currentCol, { headers, rows, currentRow, currentCol }))),
    ),
    ...formulas.map(({ source, row, column }) => shown(evaluateFormula(source, { headers, rows, currentRow: row, currentCol: column }))),
  ]);

test("every formula of the collection calculates what it calculated before cell addresses", async () => {
  const actual = results();
  if (Bun.env.UPDATE_FORMULA_COLLECTION) await Bun.write(stored, `${actual.map((table) => JSON.stringify(table)).join("\n")}\n`);
  const expected: string[][] = (await Bun.file(stored).text())
    .trimEnd()
    .split("\n")
    .map((table) => JSON.parse(table));
  expect(actual.length).toBe(expected.length);
  expect(actual.flat().length).toBeGreaterThan(9_000);
  const tables = formulaCollection();
  const changed = actual.flatMap((table, index) => {
    const { headers, rows, formulas } = tables[index]!;
    return table.flatMap((now, at) => {
      const before = expected[index]![at];
      if (now === before) return [];
      const cells = rows.length * headers.length;
      const source = at < cells ? rows[Math.floor(at / headers.length)]![at % headers.length] : formulas[at - cells]!.source;
      return [{ table: index, source, before, now, headers, rows }];
    });
  });
  expect({ changed: changed.length, first: changed.slice(0, 5) }).toEqual({ changed: 0, first: [] });
});
