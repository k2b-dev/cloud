/**
 * One person alone: after any table changes and typing, undoing everything gives exactly the first text, redoing
 * everything exactly the last one, and no step between them is refused.
 */
import { describe, expect, test } from "bun:test";
import { moveTableFormulas, renameTableColumn } from "@k2b/editor/formula-references";
import type { MenuAction } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { createStructuralFixture } from "../../../../scripts/fixtures/shared-text-history";
import { captureTableSource, planTableAction } from "./table-actions";

type Fixture = ReturnType<typeof createStructuralFixture>;
type Person = Fixture["own"];
type Step =
  | { action: MenuAction; row?: number; column?: number }
  | { type: string; row: number; column: number }
  | { rename: string; column: number }
  | { markdown: string };

const table = T.tableFromGrid([
  ["Item", "Price", "Count", "Total"],
  ["Oak", "3", "2", "=B2*C2"],
  ["Ash", "5", "", "=Price*Count"],
  ["Elm", "7", "4", "=$B$4*C4"],
  ["All", "=SUM(B2:B4)", "=SUM(C)", "=SUM(D2:D4) + MAX(B3:C4)"],
]);
const source = `Before\n\n${table}\n\nAfter`;
const only = (text: string) => T.findTables(text)[0];
const name = (step: Step) => {
  if ("type" in step) return `type ${JSON.stringify(step.type)} at ${step.row},${step.column}`;
  if ("markdown" in step) return `add ${step.markdown} as Markdown`;
  if ("rename" in step) return `rename column ${step.column} to ${step.rename}`;
  return `${step.action} at ${step.row ?? 1},${step.column ?? 0}`;
};

/** Edits by hand, sent as the editor sends them. */
const write = async (f: Fixture, person: Person, edit: () => void) => {
  const vector = Y.encodeStateVector(person.doc);
  edit();
  expect((await f.accept(person, Y.encodeStateAsUpdate(person.doc, vector))).status).toBe("accepted");
};
const apply = (person: Person, changes: readonly T.Change[]) =>
  person.doc.transact(() => {
    for (const { from, to, insert } of changes.toSorted((a, b) => b.from - a.from)) {
      if (to > from) person.text.delete(from, to - from);
      if (insert) person.text.insert(from, insert);
    }
  }, null);
const typeCell = (person: Person, row: number, column: number, value: string) => {
  const cell = T.gridLine(only(person.text.toString())!, row)!.cells[column]!;
  person.manager.stopCapturing();
  apply(person, T.cellChanges(cell.text, value, cell.from));
};
/** The new title first, and the formulas with it when the person leaves the cell. */
const rename = (person: Person, column: number, title: string) => {
  const start = only(person.text.toString())!;
  const old = T.displayCell(start.lines[0]!.cells[column]!.text);
  const close = person.history.groupUndo();
  typeCell(person, 0, column, title);
  apply(person, renameTableColumn(only(person.text.toString())!, column, { title: old, start, shown: new Set([title]) }));
  close();
};

/** "Edit as Markdown" with one more row at the end. */
const editMarkdown = async (f: Fixture, person: Person, row: string) => {
  const table = only(person.text.toString())!;
  const old = person.text.toString().slice(table.from, table.to);
  const target = { tableFrom: table.from, row: 0, column: 0, rowFrom: table.from, columnFrom: table.lines[0]!.cells[0]!.from };
  const intent = captureTableSource(person.text, target, old, `${old}\n${row}`);
  const actionId = crypto.randomUUID();
  const pending = person.history.begin(actionId);
  await f.documents().change("fixture", { actor: person.actor, actionId, maxLength: 2_097_152 }, (current) => {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, current.state());
      return planTableAction(doc.getText("codemirror"), intent, 2_097_152, moveTableFormulas);
    } finally {
      doc.destroy();
    }
  });
  for (const replica of f.replicas) f.deliver(replica);
  await pending.applied;
};

/** Every character anew, not only those that differ. */
const typeAnew = async (f: Fixture, person: Person, row: number, column: number, value: string) => {
  for (const text of ["", value]) await perform(f, person, { type: text, row, column });
};

const fits = (text: string, step: Step): boolean => {
  const table = only(text);
  if (!table) return false;
  if ("markdown" in step) return table.columns === 4;
  const rows = T.rowCount(table);
  const column = step.column ?? 0;
  if (column >= table.columns) return false;
  if ("rename" in step) return true;
  const row = step.row ?? 1;
  if (row >= rows) return false;
  if ("type" in step) return column < T.gridLine(table, row)!.cells.length;
  if (step.action === "moveRowUp") return row > 1;
  if (step.action === "moveRowDown") return row < rows - 1;
  if (step.action === "moveColLeft") return column > 0;
  if (step.action === "moveColRight") return column < table.columns - 1;
  if (step.action === "deleteCol") return table.columns > 1;
  return true;
};
/** A step that leaves the text as it was, such as an alignment that is set already, is none. */
const changes = (text: string, step: Step): boolean => {
  if (!("action" in step)) return true;
  const table = only(text)!;
  if (step.action === "toggleHeader") return T.toggleHeader(text, table).length > 0;
  if (step.action === "alignCenter") return T.setAlign(table, step.column ?? 0, "center").length > 0;
  if (step.action === "alignRight") return T.setAlign(table, step.column ?? 0, "right").length > 0;
  return true;
};
const perform = async (f: Fixture, person: Person, step: Step) => {
  if ("action" in step) await f.action(person, step.action, step.column ?? 0, true, step.row ?? 1);
  else if ("markdown" in step) await editMarkdown(f, person, step.markdown);
  else if ("type" in step) await write(f, person, () => typeCell(person, step.row, step.column, step.type));
  else await write(f, person, () => rename(person, step.column, step.rename));
};
const move = async (f: Fixture, person: Person, direction: "undo" | "redo") => {
  if (person.history.nextStructural(direction)) {
    await person.history[direction]();
    for (const replica of f.replicas) f.deliver(replica);
    return;
  }
  const vector = Y.encodeStateVector(person.doc);
  await person.history[direction]();
  expect((await f.accept(person, Y.encodeStateAsUpdate(person.doc, vector))).status).toBe("accepted");
};

/** What goes wrong, or null. `steps` that do not fit the table at their turn are left out. */
const problem = async (steps: readonly Step[]): Promise<string | null> => {
  const f = createStructuralFixture(source, moveTableFormulas);
  const done: string[] = [];
  let at = "";
  try {
    const texts = [source];
    for (const step of steps) {
      const text = f.own.text.toString();
      if (!fits(text, step) || !changes(text, step)) continue;
      at = name(step);
      await perform(f, f.own, step);
      done.push(at);
      if (f.own.text.toString() !== text) texts.push(f.own.text.toString());
      else return null;
    }
    const last = texts.length - 1;
    const walk = [
      ...Array.from({ length: last }, (_, index) => ["undo", last - index - 1] as const),
      ...Array.from({ length: last }, (_, index) => ["redo", index + 1] as const),
      ...Array.from({ length: last }, (_, index) => ["undo", last - index - 1] as const),
    ];
    for (const [direction, index] of walk) {
      at = `${direction} to ${index}`;
      await move(f, f.own, direction);
      for (const text of [f.own.text.toString(), f.peer.text.toString(), (await f.canonical()).text])
        if (text !== texts[index]) return `${done.join(", ")}: ${at} gives\n${text}\ninstead of\n${texts[index]}`;
    }
    return null;
  } catch (error) {
    return `${done.join(", ")}: ${at} fails: ${error instanceof Error ? error.message : error}`;
  } finally {
    f.destroy();
  }
};

const STEPS: Step[] = [
  { action: "deleteRow", row: 1 },
  { action: "deleteRow", row: 2 },
  { action: "deleteRow", row: 3 },
  { action: "rowAbove", row: 1 },
  { action: "rowAbove", row: 3 },
  { action: "rowBelow", row: 4 },
  { action: "moveRowUp", row: 2 },
  { action: "moveRowUp", row: 4 },
  { action: "moveRowDown", row: 1 },
  { action: "moveRowDown", row: 3 },
  { action: "deleteCol", column: 1 },
  { action: "deleteCol", column: 2 },
  { action: "colLeft", column: 0 },
  { action: "colLeft", column: 1 },
  { action: "colRight", column: 3 },
  { action: "moveColLeft", column: 1 },
  { action: "moveColLeft", column: 3 },
  { action: "moveColRight", column: 1 },
  { action: "toggleHeader" },
  { action: "alignCenter", column: 1 },
  { action: "alignRight", column: 3 },
  { action: "deleteTable" },
  { type: "12", row: 1, column: 1 },
  { type: "6", row: 2, column: 2 },
  { type: "", row: 3, column: 1 },
  { type: "=SUM(B2:B3)*C4", row: 4, column: 0 },
  { rename: "Net price", column: 1 },
  { rename: "Pieces", column: 2 },
  { markdown: "| Yew | 9 | 1 | =B6*C6 |" },
];

describe("two steps of one person, undone twice and done again twice", () => {
  for (const first of STEPS)
    test(`${name(first)}, then every other step`, async () => {
      const problems: string[] = [];
      for (const second of STEPS) {
        const wrong = await problem([first, second]);
        if (wrong) problems.push(wrong);
      }
      expect(problems).toEqual([]);
    }, 60_000);
});

describe("up to six steps of one person", () => {
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const ACTIONS: MenuAction[] = [
    ...(["deleteRow", "rowAbove", "rowBelow", "moveRowUp", "moveRowDown", "deleteCol", "colLeft", "colRight"] as const),
    ...(["moveColLeft", "moveColRight", "toggleHeader", "alignCenter"] as const),
  ];
  for (let part = 0; part < 10; part++)
    test(`sequences ${part * 40 + 1} to ${part * 40 + 40}`, async () => {
      const problems: string[] = [];
      for (let index = 0; index < 40; index++) {
        const next = random(6946 + part * 40 + index);
        const below = (limit: number) => Math.floor(next() * limit);
        const steps = Array.from({ length: 3 + below(4) }, (): Step => {
          const row = 1 + below(5);
          const column = below(5);
          const kind = below(10);
          if (kind < 6) return { action: ACTIONS[below(ACTIONS.length)]!, row, column };
          if (kind < 9) return { type: ["9", "", "=SUM(B2:B4)", "=C3+D2", "=Price*2", "a \\| b"][below(6)]!, row, column };
          return { rename: ["Net", "Sum of all", "Price"][below(3)]!, column };
        });
        const wrong = await problem(steps);
        if (wrong) problems.push(wrong);
      }
      expect(problems).toEqual([]);
    }, 60_000);
});

describe("another person has written in between", () => {
  const total = (text: string) => T.displayCell(only(text)!.lines.at(-1)!.cells[3]!.text);
  const refused = async (f: Fixture) => {
    const text = f.own.text.toString();
    const depth = f.own.history.undoDepth();
    await expect(f.own.history.undo()).rejects.toThrow();
    expect(f.own.text.toString()).toBe(text);
    expect((await f.canonical()).text).toBe(text);
    expect(f.own.history.undoDepth()).toBe(depth);
  };

  test("a sum gets its first row back while they fill in another cell", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      await perform(f, f.own, { action: "deleteRow", row: 1 });
      expect(total(f.own.text.toString())).toBe("=SUM(D2:D3) + MAX(B2:C3)");
      await perform(f, f.peer, { type: "8", row: 1, column: 2 });
      await move(f, f.own, "undo");
      expect((await f.canonical()).text).toBe(source.replace("| Ash | 5 |  |", "| Ash | 5 | 8 |"));
    } finally {
      f.destroy();
    }
  });

  test("undo refuses and changes nothing when it cannot give a sum its row back", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      await perform(f, f.own, { action: "deleteRow", row: 1 });
      await typeAnew(f, f.peer, 3, 3, "=SUM(D2:D3)");
      await refused(f);
    } finally {
      f.destroy();
    }
  });

  for (const action of ["rowBelow", "colRight", "deleteRow"] as const)
    test(`undo of ${action} refuses and changes nothing where the table became text of a list item`, async () => {
      const f = createStructuralFixture(`- Paper\n\n${table}\n\n${table}`, moveTableFormulas);
      try {
        await perform(f, f.own, { action, row: 1 });
        await write(f, f.peer, () => f.peer.text.delete("- Paper\n".length, 1));
        expect(T.findTables(f.own.text.toString())).toHaveLength(1);
        await refused(f);
      } finally {
        f.destroy();
      }
    });

  test("undo refuses to take a row out of a sum that they wrote", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      await perform(f, f.own, { action: "rowBelow", row: 4 });
      await perform(f, f.peer, { type: "=SUM(B2:B6)", row: 1, column: 2 });
      await refused(f);
    } finally {
      f.destroy();
    }
  });

  test("the steps before a refused one stay reachable, and it gets another try after them", async () => {
    const f = createStructuralFixture(source, moveTableFormulas);
    try {
      await perform(f, f.own, { type: "Fir", row: 3, column: 0 });
      await perform(f, f.own, { action: "deleteRow", row: 1 });
      await perform(f, f.peer, { action: "rowBelow", row: 3 });
      await refused(f);
      await move(f, f.own, "undo");
      expect((await f.canonical()).text).not.toContain("| Fir |");
      expect(f.own.history.undoDepth()).toBe(1);
      await refused(f);
      await move(f, f.peer, "undo");
      await move(f, f.own, "undo");
      expect((await f.canonical()).text).toBe(source);
      await move(f, f.own, "redo");
      await move(f, f.own, "redo");
      expect((await f.canonical()).text).not.toContain("| Oak |");
      expect((await f.canonical()).text).toContain("| Fir |");
      await move(f, f.own, "undo");
      await move(f, f.own, "undo");
      expect((await f.canonical()).text).toBe(source);
    } finally {
      f.destroy();
    }
  });
});
