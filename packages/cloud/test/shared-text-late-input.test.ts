/** Letters that reach the server after it moved their cell. They belong to the cell, wherever it stands by then. */
import { expect, test } from "bun:test";
import { moveTableFormulas } from "@k2b/editor/formula-references";
import type { MenuAction } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { createStructuralFixture } from "../../../scripts/fixtures/shared-text-history";

const source = "| A | B | C |\n| --- | :---: | --- |\n| one | two | three |\n| four | five | six |\n| seven | eight | nine |";
const title = ["A", "B", "C"];
const first = ["one", "two", "three"];
const second = ["four", "five", "six"];
const third = ["seven", "eight", "nine"];
const rowsOf = (text: string) =>
  T.findTables(text).map((table) =>
    Array.from({ length: T.rowCount(table) }, (_, row) => T.gridLine(table, row)!.cells.map((cell) => cell.text)),
  );
type Fixture = ReturnType<typeof createStructuralFixture>;

/**
 * One person writes, and every change is an update of its own. It reaches the server when the test sends it, and the
 * person sees nothing of the others until then.
 */
const writer = (f: Fixture) => {
  const { peer } = f;
  let base: string | null = null;
  const pending: { update: Uint8Array; base: string | null }[] = [];
  const keep = (update: Uint8Array, origin: unknown) => {
    if (peer.history.isRemoteOrigin(origin)) return;
    if (!pending.length) base = peer.cursor;
    pending.push({ update, base });
  };
  peer.doc.on("update", keep);
  const admit = async (update: Uint8Array, baseCursor: string | null) =>
    f.documents().accept("fixture", {
      snapshot: f.stored(),
      actor: peer.actor,
      update,
      baseCursor,
      restoreRevision: "0",
      originNodeId: "fixture",
      originPeerId: "peer",
    });
  return {
    pending,
    admit,
    cell(row: number, column: number) {
      return T.gridLine(T.findTables(peer.text.toString())[0]!, row)!.cells[column]!;
    },
    /** One letter after the other, at the end of the cell. */
    type(row: number, column: number, letters: string) {
      for (const letter of letters) peer.text.insert(this.cell(row, column).to, letter);
    },
    clear(row: number, column: number) {
      const { from, to } = this.cell(row, column);
      if (to > from) peer.text.delete(from, to - from);
    },
    /** As Tab in the last cell, or a paste that is longer than the table. */
    addRows(cells: string[][]) {
      const table = T.findTables(peer.text.toString())[0]!;
      peer.text.insert(table.to, cells.map((row) => `\n| ${row.join(" | ")} |`).join(""));
    },
    async send(count = pending.length, about: object = {}) {
      for (const { update, base } of pending.splice(0, count))
        expect({ ...about, status: (await admit(update, base)).status }).toEqual({ ...about, status: "accepted" });
    },
    /** The sender knows its input by the exact bytes, and the server has all of it then. */
    async settled(wanted: string[][]) {
      await this.send();
      peer.doc.off("update", keep);
      for (const replica of f.replicas) f.deliver(replica);
      const canonical = (await f.canonical()).text!;
      expect(rowsOf(canonical)).toEqual([wanted]);
      for (const { text } of f.replicas) expect(text.toString()).toBe(canonical);
    },
  };
};
const act = async (f: Fixture, acts: readonly Act[]) => {
  for (const [action, column, row] of acts) {
    f.deliver(f.own);
    await f.action(f.own, action, column, false, row);
  }
};
const within = async (run: (f: Fixture, person: ReturnType<typeof writer>) => Promise<void>, text = source, formulas = false) => {
  const f = createStructuralFixture(text, formulas ? moveTableFormulas : undefined);
  try {
    await run(f, writer(f));
  } finally {
    f.destroy();
  }
};

type Act = readonly [action: MenuAction, column: number, row: number];
const swap = <Item>(items: readonly Item[], at: number) => items.with(at, items[at + 1]!).with(at + 1, items[at]!);
const own = "own cell";
const mine = ["one", own, "three"];
const cases: [name: string, acts: Act[], wanted: string[][]][] = [
  ["a row down", [["moveRowDown", 0, 1]], [title, second, mine, third]],
  ["the next row up", [["moveRowUp", 0, 2]], [title, second, mine, third]],
  [
    "a row down twice",
    [
      ["moveRowDown", 0, 1],
      ["moveRowDown", 0, 2],
    ],
    [title, second, third, mine],
  ],
  [
    "a row there and back",
    [
      ["moveRowDown", 0, 1],
      ["moveRowUp", 0, 2],
    ],
    [title, mine, second, third],
  ],
  ["a column to the right", [["moveColRight", 1, 1]], [title, mine, second, third].map((row) => swap(row, 1))],
  ["the next column to the left", [["moveColLeft", 2, 1]], [title, mine, second, third].map((row) => swap(row, 1))],
  [
    "a column three times",
    [
      ["moveColLeft", 1, 1],
      ["moveColRight", 0, 1],
      ["moveColRight", 1, 1],
    ],
    [title, mine, second, third].map((row) => swap(row, 1)),
  ],
  [
    "the row and the column",
    [
      ["moveRowDown", 0, 1],
      ["moveColLeft", 1, 1],
    ],
    [title, second, mine, third].map((row) => swap(row, 0)),
  ],
];
const withOwn = (rows: string[][], text: string) => rows.map((row) => row.map((cell) => (cell === own ? text : cell)));

for (const [name, acts, wanted] of cases) {
  for (const sent of [0, 2, 5])
    test(`somebody moves ${name} while a word is on its way, ${sent} of 5 letters before: it stands once and in order in its cell`, () =>
      within(async (f, person) => {
        person.type(1, 1, "abcde");
        await person.send(sent);
        await act(f, acts);
        await person.settled(withOwn(wanted, "twoabcde"));
      }));
  test(`somebody moves ${name} between the letters of a word that replaces another one: nothing of the old word comes back`, () =>
    within(async (f, person) => {
      person.clear(1, 1);
      person.type(1, 1, "abcd");
      for (const step of acts) {
        await person.send(1);
        await act(f, [step]);
      }
      await person.settled(withOwn(wanted, "abcd"));
    }));
  test(`somebody moves ${name}, and the person presses undo at that moment: the old word stands there once, and nothing beside it`, () =>
    within(async (f, person) => {
      person.clear(1, 1);
      person.type(1, 1, "ab");
      f.peer.manager.stopCapturing();
      while (f.peer.manager.undoStack.length) f.peer.manager.undo();
      await person.send(2);
      await act(f, acts);
      await person.settled(withOwn(wanted, "two"));
    }));
  test(`somebody moves ${name} while the connection is broken: the whole state of the editor brings every letter to its cell`, () =>
    within(async (f, person) => {
      const base = f.peer.cursor;
      person.clear(1, 1);
      person.type(1, 1, "ab");
      await person.send(2);
      person.type(1, 1, "cd");
      await act(f, acts);
      person.pending.length = 0;
      expect((await person.admit(Y.encodeStateAsUpdate(f.peer.doc), base)).status).toBe("accepted");
      await person.settled(withOwn(wanted, "abcd"));
    }));
}

test("letters in an empty cell, before the first letter, and in a cell without spaces go along", () =>
  within(async (f, person) => {
    person.type(1, 0, "x");
    f.peer.text.insert(person.cell(1, 1).from, "y");
    person.type(2, 1, "z");
    await act(f, [["moveColRight", 0, 1]]);
    await person.settled([
      ["B", "A"],
      ["ytwo", "x"],
      ["z", "q"],
    ]);
  }, "|A|B|\n|---|---|\n||two|\n|q||"));

test("somebody else's letters in the moved cell stay, and the order is the one in which they were typed", () =>
  within(async (f, person) => {
    person.type(1, 1, "ab");
    await act(f, [["moveRowDown", 0, 1]]);
    f.own.text.insert(f.own.text.toString().indexOf("two") + 3, "Z");
    expect(
      (
        await f.documents().accept("fixture", {
          snapshot: f.stored(),
          actor: f.own.actor,
          update: Y.encodeStateAsUpdate(f.own.doc),
          baseCursor: f.own.cursor,
          restoreRevision: "0",
          originNodeId: "fixture",
          originPeerId: "own",
        })
      ).status,
    ).toBe("accepted");
    await person.settled([title, second, ["one", "twoabZ", "three"], third]);
  }));

test("the address in a formula follows the move, and what is typed over the formula replaces all of it", () =>
  within(
    async (f, person) => {
      person.type(1, 1, "0");
      person.clear(2, 1);
      person.type(2, 1, "7");
      await act(f, [["moveRowDown", 0, 1]]);
      await person.settled([
        ["A", "B"],
        ["2", "7"],
        ["1", "=A3*20"],
      ]);
    },
    "| A | B |\n| --- | --- |\n| 1 | =A2*2 |\n| 2 | =A3*3 |",
    true,
  ));

for (const acts of [
  [["moveColRight", 0, 1]],
  [
    ["moveColRight", 0, 1],
    ["moveColRight", 1, 1],
  ],
  [
    ["moveColRight", 0, 1],
    ["moveColLeft", 1, 1],
  ],
] as Act[][])
  test(`a row added after ${acts.length} column moves of which it does not know yet: each word stands under its title`, () =>
    within(async (f, person) => {
      person.addRows([["", "", ""]]);
      person.type(4, 0, "underA");
      person.type(4, 2, "underC");
      await person.send(1);
      person.addRows([
        ["a1", "b1", "c1"],
        ["a2", "b2", "c2"],
        ["a3", "b3", "c3"],
      ]);
      await act(f, acts);
      const rows = [title, first, second, third, ["underA", "", "underC"], ["a1", "b1", "c1"], ["a2", "b2", "c2"], ["a3", "b3", "c3"]];
      const order = acts.reduce((order, [action, column]) => swap(order, action === "moveColRight" ? column : column - 1), [0, 1, 2]);
      await person.settled(rows.map((row) => order.map((column) => row[column]!)));
    }));

test("a new row stays at the end when somebody moves the last row up at that moment", () =>
  within(async (f, person) => {
    person.addRows([["", "", ""]]);
    person.type(4, 1, "new");
    await act(f, [["moveRowUp", 0, 3]]);
    await person.settled([title, first, third, second, ["", "new", ""]]);
  }));

test("a new row of somebody else does not stop letters that were on their way", () =>
  within(async (f, person) => {
    const mover = T.insertRow(T.findTables(f.own.text.toString())[0]!, 3)[0]!;
    person.type(3, 1, "abc");
    f.own.text.insert(mover.from, mover.insert);
    expect((await f.accept(f.own)).status).toBe("accepted");
    f.peer.cursor = f.events.at(-1)!.cursor;
    await person.settled([title, first, second, ["seven", "eightabc", "nine"], ["", "", ""]]);
  }));

test("an input that is sent again after the server answered changes nothing, and is confirmed by its own bytes", () =>
  within(async (f, person) => {
    person.clear(1, 1);
    person.type(1, 1, "ab");
    const sent = [...person.pending];
    await act(f, [["moveRowDown", 0, 1]]);
    await person.send();
    const before = (await f.canonical()).text;
    for (const { update, base } of sent) {
      expect((await person.admit(update, base)).status).toBe("accepted");
      expect(f.events.at(-1)!.data.payload).toBe(Buffer.from(update).toString("base64"));
    }
    expect((await f.canonical()).text).toBe(before);
    await person.settled([title, second, ["one", "ab", "three"], third]);
  }));

test("an editor from before the update brings its letters along itself: they still stand there once", () =>
  within(async (f, person) => {
    const base = f.peer.cursor;
    person.clear(1, 1);
    person.type(1, 1, "ab");
    await act(f, [["moveRowDown", 0, 1]]);
    f.deliver(f.peer);
    // It takes them away from the old place and writes them in the new one, instead of the old word.
    f.peer.doc.transact(() => {
      const at = f.peer.text.toString().indexOf("ab");
      f.peer.text.delete(at, 2);
      const cell = person.cell(2, 1);
      f.peer.text.delete(cell.from, cell.to - cell.from);
      f.peer.text.insert(cell.from, "ab");
    });
    person.type(2, 1, "cd");
    for (const entry of person.pending) entry.base = base;
    await act(f, [["moveRowDown", 0, 2]]);
    await person.settled([title, second, third, ["one", "abcd", "three"]]);
  }));

test("letters for a cell that is gone still come back to the person instead of standing somewhere else", () =>
  within(async (f, person) => {
    person.type(1, 1, "ab");
    await act(f, [
      ["moveRowDown", 0, 1],
      ["deleteRow", 0, 2],
    ]);
    const before = (await f.canonical()).text;
    const [{ update, base }] = person.pending as [(typeof person.pending)[number]];
    expect((await person.admit(update, base)).status).toBe("recoveryRequired");
    expect((await f.canonical()).text).toBe(before);
  }));

for (const [name, acts, rows, column] of [
  ["its column to the left", [["moveColLeft", 1, 1]], [title, first, second, third].map((row) => swap(row, 0)), 0],
  ["its column to the right", [["moveColRight", 1, 1]], [title, first, second, third].map((row) => swap(row, 1)), 2],
  ["its row", [["moveRowDown", 0, 1]], [title, second, first, third], 1],
  [
    "its column and its row",
    [
      ["moveColLeft", 1, 1],
      ["moveRowDown", 0, 1],
    ],
    [title, second, first, third].map((row) => swap(row, 0)),
    0,
  ],
] satisfies [name: string, acts: Act[], rows: string[][], column: number][])
  for (const how of ["more letters", "another word", "another word and undo"])
    test(`somebody moves ${name} and then deletes the column, and ${how} for its cell come later: they go into no other cell`, () =>
      within(async (f, person) => {
        if (how !== "more letters") person.clear(1, 1);
        person.type(1, 1, "ab");
        if (how === "another word and undo") {
          f.peer.manager.stopCapturing();
          while (f.peer.manager.undoStack.length) f.peer.manager.undo();
        }
        const late = [...person.pending];
        await act(f, [...acts, ["deleteCol", column, 1]]);
        const gone = rows.map((row) => row.toSpliced(column, 1));
        // What only takes letters away can still arrive. The first letter cannot.
        const first = late.findIndex(({ update }) => Y.decodeUpdate(update).structs.length);
        for (const { update, base } of late.slice(0, first)) await person.admit(update, base);
        expect((await person.admit(late[first]!.update, late[first]!.base)).status).toBe("recoveryRequired");
        expect(rowsOf((await f.canonical()).text!)).toEqual([gone]);
      }));

test("somebody moves a column and then deletes it: letters for every cell beside it still arrive there", async () => {
  for (const clear of [false, true])
    for (const column of [0, 2])
      await within(async (f, person) => {
        if (clear) person.clear(2, column);
        person.type(2, column, "abc");
        await person.send(1);
        await act(f, [
          ["moveColLeft", 1, 1],
          ["deleteCol", 0, 1],
        ]);
        const rows = [title, first, second, third].map((row) => row.toSpliced(1, 1));
        rows[2] = rows[2]!.with(column / 2, clear ? "abc" : `${second[column]}abc`);
        await person.settled(rows);
      });
});

for (const [name, acts, wanted] of [
  ["a column", [["moveColRight", 1, 1]], [title, first, second, third].map((row) => swap(row, 1))],
  [
    "a row and a column",
    [
      ["moveRowDown", 0, 1],
      ["moveColLeft", 1, 1],
    ],
    [title, second, first, third].map((row) => swap(row, 0)),
  ],
] satisfies [name: string, acts: Act[], wanted: string[][]][])
  for (const sent of [0, 1, 2, 3, 4])
    test(`somebody moves ${name} while undo brings a word back in pieces, ${sent} of 4 steps before: the word is whole`, () =>
      within(async (f, person) => {
        const { from } = person.cell(1, 1);
        f.peer.text.delete(from + 1, 1);
        person.clear(1, 1);
        if (sent < 3) await person.send(sent);
        if (sent < 3) await act(f, acts.slice(0, 1));
        f.peer.manager.undo();
        f.peer.manager.undo();
        if (sent > 2) await person.send(sent);
        await act(f, sent < 3 ? acts.slice(1) : acts);
        await person.settled(wanted);
      }));

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/**
 * Each cell is a thing of its own: a move changes its place and never what it holds. Two rows that get to the same place at
 * the same time may stand in either order, so the rows are compared without it.
 */
test("150 random runs: one person types, deletes, undoes and adds rows, and the other one moves rows and columns all the time", async () => {
  for (let seed = 1; seed <= 150; seed++) {
    await within(async (f, person) => {
      const next = random(seed);
      const pick = (count: number) => Math.floor(next() * count);
      const log: string[] = [];
      let columns = [0, 1, 2];
      /** How many steps undo can take back before it reaches a row. */
      let undoable = 0;
      for (let step = 0; step < 24; step++) {
        const [row, column] = [1 + pick(T.rowCount(T.findTables(f.peer.text.toString())[0]!) - 1), pick(3)];
        const { from, to } = person.cell(row, column);
        const action = pick(9);
        if (action < 3) {
          person.type(row, column, "abcdefgh"[step % 8]!);
          undoable++;
          log.push(`type ${row},${column}`);
        } else if (action === 3 && to > from) {
          if (next() < 0.3) person.clear(row, column);
          else f.peer.text.delete(from + pick(to - from), 1);
          undoable++;
          log.push(`delete ${row},${column}`);
        } else if (action === 4) {
          person.addRows([["", "", `r${step}`]]);
          undoable = 0;
          log.push("add a row");
        } else if (action === 5 && undoable) {
          f.peer.manager.undo();
          undoable--;
          log.push("undo");
        } else if (action === 6) {
          const count = pick(4);
          await person.send(count, { seed, log });
          log.push(`send ${count}`);
        } else if (action > 6) {
          f.deliver(f.own);
          const at = next() < 0.5 ? 0 : 1;
          if (next() < 0.5) {
            const row = 1 + pick(T.rowCount(T.findTables(f.own.text.toString())[0]!) - 2);
            await f.action(f.own, "moveRowDown", 0, false, row);
            log.push(`move row ${row}`);
          } else {
            await f.action(f.own, "moveColRight", at, false, 1);
            columns = swap(columns, at);
            log.push(`move column ${at}`);
          }
        }
      }
      await person.send(undefined, { seed, log });
      const rows = rowsOf((await f.canonical()).text!).flat();
      const wanted = rowsOf(f.peer.text.toString())[0]!.map((row) => columns.map((column) => row[column]!));
      const sorted = (rows: string[][]) => rows.map((row) => row.join("|")).sort();
      expect({ seed, log, title: rows[0], rows: sorted(rows) }).toEqual({ seed, log, title: wanted[0], rows: sorted(wanted) });
    });
  }
}, 120_000);
