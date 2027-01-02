/** Table actions in documents whose tables calculate: addresses follow, and undo brings back what was typed. */
import { describe, expect, test } from "bun:test";
import { moveTableFormulas } from "@k2b/editor/formula-references";
import type { MenuAction } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { createStructuralFixture } from "../../../../scripts/fixtures/shared-text-history";
import { actionAllowed } from "../../../ui/src/text-editor/table-ops";
import { planAction } from "../../../ui/src/text-editor/table-plan";
import { captureTableAction, planTableAction } from "./table-actions";

const source = T.tableFromGrid([
  ["Item", "Price", "Count", "Total"],
  ["Lamp", "10", "2", "=B2 * C2"],
  ["Desk", "40", "1", "=Price * Count"],
  ["Chair", "25", "4", "=$B$4 * C4"],
  ["Sum", "=SUM(B2:B4)", "=SUM(C)", "=SUM(D2:D4) + MAX(B3:C4)"],
]);
const cells = (text: string) =>
  T.findTables(text)[0]!
    .lines.filter((_, line) => line !== 1)
    .map((line) => line.cells.map((cell) => T.displayCell(cell.text)));
const formulas = (text: string) =>
  cells(text)
    .flat()
    .filter((cell) => cell.startsWith("="));

const ACTIONS: { action: MenuAction; row?: number; column?: number; expected: string[] }[] = [
  {
    action: "rowAbove",
    row: 2,
    expected: ["=B2 * C2", "=Price * Count", "=$B$5 * C5", "=SUM(B2:B5)", "=SUM(C)", "=SUM(D2:D5) + MAX(B4:C5)"],
  },
  {
    action: "rowBelow",
    row: 4,
    expected: ["=B2 * C2", "=Price * Count", "=$B$4 * C4", "=SUM(B2:B4)", "=SUM(C)", "=SUM(D2:D4) + MAX(B3:C4)"],
  },
  { action: "deleteRow", row: 3, expected: ["=B2 * C2", "=Price * Count", "=SUM(B2:B3)", "=SUM(C)", "=SUM(D2:D3) + MAX(B3:C3)"] },
  {
    action: "moveRowDown",
    row: 3,
    expected: ["=B2 * C2", "=Price * Count", "=SUM(B2:B3)", "=SUM(C)", "=SUM(D2:D3) + MAX(B3:C3)", "=$B$5 * C5"],
  },
  {
    action: "moveRowUp",
    row: 2,
    expected: ["=Price * Count", "=B3 * C3", "=$B$4 * C4", "=SUM(B2:B4)", "=SUM(C)", "=SUM(D2:D4) + MAX(B4:C4)"],
  },
  {
    action: "colLeft",
    column: 1,
    expected: ["=C2 * D2", "=Price * Count", "=$C$4 * D4", "=SUM(C2:C4)", "=SUM(D)", "=SUM(E2:E4) + MAX(C3:D4)"],
  },
  {
    action: "colRight",
    column: 3,
    expected: ["=B2 * C2", "=Price * Count", "=$B$4 * C4", "=SUM(B2:B4)", "=SUM(C)", "=SUM(D2:D4) + MAX(B3:C4)"],
  },
  { action: "deleteCol", column: 1, expected: ["=#REF! * B2", "=Price * Count", "=#REF! * B4", "=SUM(B)", "=SUM(C2:C4) + MAX(B3:B4)"] },
  {
    action: "moveColRight",
    column: 1,
    expected: ["=C2 * B2", "=Price * Count", "=$C$4 * B4", "=SUM(B)", "=SUM(C2:C4)", "=SUM(D2:D4) + MAX(B3:C4)"],
  },
  {
    action: "moveColLeft",
    column: 3,
    expected: ["=B2 * D2", "=Price * Count", "=$B$4 * D4", "=SUM(B2:B4)", "=SUM(C2:C4) + MAX(B3:D4)", "=SUM(D)"],
  },
  { action: "toggleHeader", expected: ["=B3 * C3", "=B * C", "=$B$5 * C5", "=SUM(B3:B5)", "=SUM(C)", "=SUM(D3:D5) + MAX(B4:C5)"] },
];

describe("every table action", () => {
  for (const { action, row = 1, column = 0, expected } of ACTIONS)
    test(`${action} moves the addresses, Undo restores the exact text, and Redo repeats it`, async () => {
      const f = createStructuralFixture(source, moveTableFormulas);
      try {
        await f.action(f.own, action, column, true, row);
        const changed = (await f.canonical()).text!;
        expect(formulas(changed)).toEqual(expected);
        for (const replica of f.replicas) expect(replica.text.toString()).toBe(changed);
        await f.own.history.undo();
        expect((await f.canonical()).text).toBe(source);
        await f.own.history.redo();
        expect((await f.canonical()).text).toBe(changed);
        await f.own.history.undo();
        expect((await f.canonical()).text).toBe(source);
        expect(f.own.text.toString()).toBe(source);
      } finally {
        f.destroy();
      }
    });
});

/** Types into the cell as the editor does and sends it. */
const type = async (
  f: ReturnType<typeof createStructuralFixture>,
  person: (typeof f)["own"],
  row: number,
  column: number,
  text: string,
) => {
  const cell = T.gridLine(T.findTables(person.text.toString())[0]!, row)!.cells[column]!;
  const [change] = T.cellChanges(cell.text, text, cell.from);
  const vector = Y.encodeStateVector(person.doc);
  person.manager.stopCapturing();
  person.doc.transact(() => {
    if (change!.to > change!.from) person.text.delete(change!.from, change!.to - change!.from);
    if (change!.insert) person.text.insert(change!.from, change!.insert);
  }, null);
  return f.accept(person, Y.encodeStateAsUpdate(person.doc, vector));
};

describe("undo to the beginning", () => {
  const plain = T.tableFromGrid([
    ["a", "b"],
    ["1", ""],
    ["2", ""],
  ]);

  test("typed formula, new column, both undone and done again", async () => {
    const f = createStructuralFixture(plain, moveTableFormulas);
    try {
      expect((await type(f, f.own, 1, 1, "=A2 + A3")).status).toBe("accepted");
      await f.action(f.own, "colLeft", 0);
      expect(formulas(f.own.text.toString())).toEqual(["=B2 + B3"]);
      await f.own.history.undo();
      expect(formulas(f.own.text.toString())).toEqual(["=A2 + A3"]);
      await f.own.history.undo();
      expect(f.own.text.toString()).toBe(plain);
      await f.own.history.redo();
      expect(formulas(f.own.text.toString())).toEqual(["=A2 + A3"]);
      await f.accept(f.own);
      await f.own.history.redo();
      expect(formulas((await f.canonical()).text!)).toEqual(["=B2 + B3"]);
    } finally {
      f.destroy();
    }
  });

  test("a formula of my own that somebody else's new row changed is undone completely", async () => {
    const f = createStructuralFixture(plain, moveTableFormulas);
    try {
      await type(f, f.own, 1, 1, "=SUM(A2:A3)");
      await f.action(f.peer, "rowAbove", 0, true, 1);
      expect(formulas(f.own.text.toString())).toEqual(["=SUM(A3:A4)"]);
      await f.own.history.undo();
      expect(formulas(f.own.text.toString())).toEqual([]);
      expect(cells(f.own.text.toString())).toEqual([
        ["a", "b"],
        ["", ""],
        ["1", ""],
        ["2", ""],
      ]);
    } finally {
      f.destroy();
    }
  });
});

describe("several people", () => {
  test("a formula written after the step follows its undo", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      await f.action(f.own, "colLeft", 1);
      expect((await type(f, f.peer, 1, 0, "=D2 + E3")).status).toBe("accepted");
      await f.action(f.peer, "colLeft", 0);
      expect(formulas(f.own.text.toString())[0]).toBe("=E2 + F3");
      await f.own.history.undo();
      expect(formulas((await f.canonical()).text!)[0]).toBe("=D2 + E3");
    } finally {
      f.destroy();
    }
  });

  test("text that somebody types into a formula meanwhile is kept", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      const { cursor } = f.peer;
      const at = f.peer.text.toString().indexOf("=B2 * C2") + "=B2 * C2".length;
      const vector = Y.encodeStateVector(f.peer.doc);
      f.peer.text.insert(at, " + 5");
      const update = Y.encodeStateAsUpdate(f.peer.doc, vector);
      await f.action(f.own, "colLeft", 0, false);
      expect((await f.accept(f.peer, update, cursor)).status).toBe("accepted");
      expect(formulas((await f.canonical()).text!)[0]).toBe("=C2 * D2 + 5");
    } finally {
      f.destroy();
    }
  });
});

test("without the function a document keeps its formulas as text", () => {
  const doc = new Y.Doc();
  const text = doc.getText("codemirror");
  text.insert(0, source);
  const table = T.findTables(source)[0]!;
  const intent = captureTableAction(text, "colLeft", {
    tableFrom: table.from,
    row: 1,
    column: 0,
    rowFrom: T.gridLine(table, 1)!.from,
    columnFrom: table.lines[0]!.cells[0]!.from,
  });
  const changes = planTableAction(text, intent, 2_097_152);
  expect(changes.some((change) => change.formula || change.step)).toBe(false);
  expect(formulas(T.applyChanges(source, changes))).toEqual(formulas(source));
  doc.destroy();
});

test("the editor shows every action as the server plans it, in 400 random tables", () => {
  let state = 6945;
  const random = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const texts = ["", "Oak", "12,50", "=B2 * 2", "=SUM(A2:B3)", "=$C$2 & C1", "a \\| b", "**bold**", "=SUM(B)"];
  const actions = [...new Set([...ACTIONS.map(({ action }) => action), "alignLeft", "alignCenter", "alignRight"] as MenuAction[])];
  let compared = 0;
  for (let round = 0; round < 400; round++) {
    const [rows, columns] = [2 + random(4), 2 + random(4)];
    const grid = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: columns }, (_, c) => (r === 0 ? `T${c}` : texts[random(texts.length)]!)),
    );
    const source = `Before\n\n${T.tableFromGrid(grid)}\n\nAfter`;
    const doc = new Y.Doc();
    const text = doc.getText("codemirror");
    text.insert(0, source);
    const table = T.findTables(source)[0]!;
    for (const action of actions) {
      const [row, column] = [random(rows), random(columns)];
      if (!actionAllowed(table, row, column, action)) continue;
      const target = {
        tableFrom: table.from,
        rowFrom: T.gridLine(table, row)!.from,
        columnFrom: table.lines[0]!.cells[column]!.from,
        row,
        column,
      };
      const server = planTableAction(text, captureTableAction(text, action, target), 2_097_152, moveTableFormulas);
      const editor = planAction(T.findTables, source, table, action, row, column, moveTableFormulas);
      expect(T.applyChanges(source, editor)).toBe(T.applyChanges(source, server));
      compared++;
    }
    doc.destroy();
  }
  expect(compared).toBeGreaterThan(3_000);
});
