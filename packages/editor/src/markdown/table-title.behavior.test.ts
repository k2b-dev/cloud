import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { TableHost } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import { createDomTestHarness } from "../../../ui/test/dom";
import { renameTableColumn } from "../formula-references";
import { tableOptions } from "./table-options.fixture";

// The public browser entry defines Solid controls at import time.
const bootstrap = createDomTestHarness();
const { tableGrid, tableHost } = await import("@k2b/ui/text-editor");
const { createNotebookTablePresentation } = await import("./shared-tables");
const { collab, groupUndoSteps } = await import("../collab");
const { Awareness } = await import("y-protocols/awareness");
const Y = await import("yjs");
bootstrap.cleanup();

const start = "| Item | Price | Count | Sum |\n| --- | --- | --- | --- |\n| Oak | 3 | 4 | =Price*Count |\n| Ash | 5 | 6 | =SUM(Price) |";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One person's editor on a shared text, and the text of a second person. */
const mount = () => {
  const dom = createDomTestHarness();
  const doc = new Y.Doc();
  const text = doc.getText("text");
  text.insert(0, start);
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  doc.on("update", (update: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(other, update, "remote"));
  other.on("update", (update: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(doc, update, "remote"));
  // Every change is a step of its own, as after a pause.
  const undoManager = new Y.UndoManager(text, { captureTimeout: 0 });
  const awareness = new Awareness(doc);
  const adapter = createNotebookTablePresentation({ ...tableOptions() });
  const host: TableHost = {
    undo() {},
    redo() {},
    boundary: () => undoManager.stopCapturing(),
    groupUndo: () => groupUndoSteps(undoManager),
    cellLabel: (r, c) => `${r}, ${c}`,
    maxLength: 10000,
    maxPasteCells: 2000,
    onError() {},
    onRecovery() {},
    renderCell: adapter.renderCell,
    formulas: adapter.formulas,
  };
  const view = new EditorView({
    parent: dom.root,
    state: EditorState.create({
      doc: start,
      extensions: [tableHost.of(host), tableGrid(), adapter.extension, collab({ text, undoManager, awareness })],
    }),
  });
  const cell = (row: number, column: number): HTMLElement => {
    const element = dom.root.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${row}"][data-c="${column}"]`);
    if (!element) throw new Error(`Missing cell ${row}, ${column}`);
    return element;
  };
  const focused = (): HTMLElement => {
    const element = dom.root.ownerDocument.activeElement;
    if (!(element instanceof HTMLElement) || !element.classList.contains("k2b-ste-cell")) throw new Error("No cell has the focus");
    return element;
  };
  const press = (key: string, altKey = false) =>
    focused().dispatchEvent(new KeyboardEvent("keydown", { key, altKey, bubbles: true, cancelable: true }));
  return {
    undoManager,
    cell,
    focused,
    text: () => view.state.doc.toString(),
    type(value: string) {
      focused().textContent = value;
      focused().dispatchEvent(new Event("input", { bubbles: true }));
    },
    leave: {
      click: () => cell(2, 0).focus(),
      Tab: () => press("Tab"),
      "Alt+arrow": () => press("ArrowRight", true),
    },
    /** The second person's change. */
    edit(plan: (table: T.Table) => T.Change[]) {
      const shared = other.getText("text");
      const changes = plan(T.findTables(shared.toString())[0]!);
      other.transact(() => {
        for (const { from, to, insert } of changes.toSorted((a, b) => b.from - a.from)) {
          shared.delete(from, to - from);
          shared.insert(from, insert);
        }
      });
    },
    /** What the two formulas show. */
    results() {
      const column = titles(view.state.doc.toString()).indexOf("Sum");
      return [cell(1, column).textContent, cell(2, column).textContent];
    },
    async destroy() {
      view.destroy();
      awareness.destroy();
      doc.destroy();
      other.destroy();
      await Promise.resolve();
      dom.cleanup();
    },
  };
};

const tableOf = (text: string) => T.findTables(text)[0]!;
const titles = (text: string) => tableOf(text).lines[0]!.cells.map((cell) => T.displayCell(cell.text));

const right = ["12", "8"];
/** Each result is right or an error that a person sees, never another number. */
const expectNoneSilentlyWrong = (results: (string | null)[]) => {
  for (const [at, result] of results.entries()) if (result !== right[at]) expect(Number.parseFloat(result ?? "0")).toBeNaN();
};

const structures: Record<string, (table: T.Table) => T.Change[]> = {
  nothing: () => [],
  "the column moved": (table) => T.moveColumn(table, 1, 2),
  "a column inserted on the left": (table) => T.insertColumn(table, 0),
  "the column on the left deleted": (table) => T.deleteColumn(table, 0),
};

for (const own of [false, true])
  for (const leaving of ["click", "Tab", "Alt+arrow"] as const)
    describe(`${own ? "a changed" : "an unchanged"} title, left with ${leaving}`, () => {
      const expectUndone = async (h: ReturnType<typeof mount>, before: string) => {
        // A move is a step of its own, after the title.
        const steps = Number(own) + Number(leaving === "Alt+arrow");
        expect(h.undoManager.undoStack).toHaveLength(steps);
        for (let step = 0; step < steps; step++) h.undoManager.undo();
        await tick();
        expect(h.text()).toBe(before);
        expect(h.results()).toEqual(right);
      };

      for (const [other, change] of Object.entries(structures))
        test(`somebody else: ${other}`, async () => {
          const h = mount();
          try {
            h.cell(0, 1).focus();
            if (own) h.type("Cost");
            h.edit(change);
            await tick();
            h.leave[leaving]();
            await tick();
            if (h.focused().textContent === "Cost") {
              // Tab leads into the title where it stands now; the formulas wait until it is left there.
              expectNoneSilentlyWrong(h.results());
              h.leave.click();
              await tick();
            }
            expect(titles(h.text())).toContain(own ? "Cost" : "Price");
            expect(h.text()).toContain(own ? "=Cost*Count" : "=Price*Count");
            expect(h.text()).toContain(own ? "=SUM(Cost)" : "=SUM(Price)");
            expect(h.results()).toEqual(right);
            if (own && other === "the column moved") {
              // The move wrote the title anew, so it is no longer this person's own text to take back.
              while (h.undoManager.undo());
              await tick();
              expectNoneSilentlyWrong(h.results());
            } else await expectUndone(h, T.applyChanges(start, change(tableOf(start))));
          } finally {
            await h.destroy();
          }
        });

      test("somebody else: the same title changed", async () => {
        const h = mount();
        try {
          h.cell(0, 1).focus();
          if (own) h.type("Cost");
          const before = own ? "Cost" : "Price";
          const theirs = { title: before, start: tableOf(h.text()), shown: new Set([`${before}s`, `${before}s now`]) };
          const append = (title: string, more: string) =>
            h.edit((table) => {
              const cell = table.lines[0]!.cells.find((cell) => cell.text === title)!;
              return [{ from: cell.to, to: cell.to, insert: more }];
            });
          append(before, "s");
          await tick();
          h.leave[leaving]();
          await tick();
          expect(h.text()).toContain(own ? "=Costs*Count" : "=Price*Count");
          expectNoneSilentlyWrong(h.results());
          // The other person goes on and leaves last.
          append(`${before}s`, " now");
          h.edit((table) => renameTableColumn(table, titles(h.text()).indexOf(`${before}s now`), theirs));
          await tick();
          expect(h.text()).toContain(`=\`${before}s now\`*Count`);
          expect(h.text()).toContain(`=SUM(\`${before}s now\`)`);
          expect(h.results()).toEqual(right);
          while (h.undoManager.undo());
          await tick();
          expectNoneSilentlyWrong(h.results());
        } finally {
          await h.destroy();
        }
      });
    });
