import { expect, test } from "bun:test";
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { TableHost } from "@k2b/ui/text-editor";
import { createDomTestHarness } from "../../../ui/test/dom";
import { chooseCell, pressInTable, tableField, until } from "../../../ui/test/table-field";
import { tableOptions } from "./table-options.fixture";

// The public browser entry defines Solid controls at import time.
const bootstrap = createDomTestHarness();
const { tableGrid, tableHost } = await import("@k2b/ui/text-editor");
const { createNotebookTablePresentation } = await import("./shared-tables");
bootstrap.cleanup();

/** A table whose rows and columns move in the browser alone, as in the Notes app; `formulas: false` is Mail. */
const mount = (doc: string, formulas = true) => {
  const dom = createDomTestHarness();
  const adapter = createNotebookTablePresentation({ ...tableOptions() });
  const host: TableHost = {
    undo() {},
    redo() {},
    boundary() {},
    cellLabel: (r, c) => `${r}, ${c}`,
    maxLength: 10000,
    maxPasteCells: 2000,
    onError() {},
    onRecovery() {},
    renderCell: adapter.renderCell,
    ...(formulas ? { formulas: adapter.formulas } : {}),
  };
  const view = new EditorView({
    parent: dom.root,
    state: EditorState.create({ doc, extensions: [tableHost.of(host), tableGrid(), adapter.extension, history()] }),
  });
  const cell = (row: number, column: number): HTMLElement => {
    const element = dom.root.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${row}"][data-c="${column}"]`);
    if (!element) throw new Error(`Missing cell ${row}, ${column}`);
    return element;
  };
  return {
    view,
    cell,
    text: () => view.state.doc.toString(),
    press(row: number, column: number, key: string) {
      chooseCell(cell(row, column));
      pressInTable(dom.root, key, { altKey: true });
    },
    type(row: number, column: number, value: string) {
      chooseCell(cell(row, column));
      tableField(dom.root).textContent = value;
      tableField(dom.root).dispatchEvent(new Event("input", { bubbles: true }));
    },
    async leave(row: number, column: number) {
      chooseCell(cell(row, column));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    async destroy() {
      view.destroy();
      await Promise.resolve();
      dom.cleanup();
    },
  };
};

const table = "| Item | Price | Sum |\n| --- | --- | --- |\n| Oak | 3 | =B2*2 |\n| Ash | 5 | =SUM(B2:B3) |\n| Elm | 7 | =SUM(Price) |";

test("moving a row or a column carries the addresses along and is one undo step", async () => {
  const h = mount(table);
  try {
    h.press(1, 1, "ArrowDown");
    await until(() => h.text() !== table);
    expect(h.text()).toBe(
      "| Item | Price | Sum |\n| --- | --- | --- |\n| Ash | 5 | =SUM(B2:B3) |\n| Oak | 3 | =B3*2 |\n| Elm | 7 | =SUM(Price) |",
    );
    undo(h.view);
    expect(h.text()).toBe(table);
    h.press(1, 1, "ArrowLeft");
    expect(h.text()).toBe(
      "| Price | Item | Sum |\n| --- | --- | --- |\n| 3 | Oak | =A2*2 |\n| 5 | Ash | =SUM(A2:A3) |\n| 7 | Elm | =SUM(Price) |",
    );
    undo(h.view);
    expect(h.text()).toBe(table);
  } finally {
    await h.destroy();
  }
});

test("a new title reaches the formulas when the header cell is left, not while typing", async () => {
  const h = mount(table);
  try {
    h.type(0, 1, "Net price");
    expect(h.text()).toContain("=SUM(Price)");
    await h.leave(2, 0);
    expect(h.text()).toContain("| Item | Net price | Sum |");
    expect(h.text()).toContain("=SUM(`Net price`)");
    expect(h.text()).toContain("=SUM(B2:B3)");
    expect(h.cell(3, 2).textContent).toBe("15");
  } finally {
    await h.destroy();
  }
});

test("a header that was only chosen changes nothing", async () => {
  const h = mount(table);
  try {
    chooseCell(h.cell(0, 1));
    await h.leave(2, 0);
    expect(h.text()).toBe(table);
  } finally {
    await h.destroy();
  }
});

test("an editor without formulas moves its rows and leaves the text of the cells alone", async () => {
  const h = mount(table, false);
  try {
    h.press(1, 1, "ArrowDown");
    await until(() => h.text() !== table);
    expect(h.text()).toContain("| Oak | 3 | =B2*2 |\n| Elm");
  } finally {
    await h.destroy();
  }
});
