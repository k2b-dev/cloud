import { history, historyKeymap, redo, undo } from "@codemirror/commands";
import { ChangeSet, Transaction } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { commands } from "../src/text-editor/commands";
import { createTextEditor } from "../src/text-editor/engine";
import type { InlineFormat } from "../src/text-editor/format-labels";
import {
  applyChanges,
  deleteColumn,
  deleteRow,
  deleteTable,
  findTables,
  insertColumn,
  insertRow,
  moveColumn,
  moveRow,
} from "../src/text-editor/markdown-table";
import { textEditorMessages } from "../src/text-editor/messages";
import { formatActiveCell, type MenuAction, runMenuAction } from "../src/text-editor/table";

let editor: ReturnType<typeof createTextEditor>;
const errors: string[] = [];
const calls: string[] = [];
let tabMovesFocus = false;
let cellSelection: { anchor: number; head: number } | null = null;
const root = document.getElementById("root")!;
const labels = textEditorMessages.resolve(["en"]).t;
const load = (doc: string, collaborative = false, maxLength = 2097152, customHistory = false, formulas = false) => {
  editor?.destroy();
  tabMovesFocus = false;
  errors.length = 0;
  calls.length = 0;
  editor = createTextEditor({
    parent: root,
    doc,
    label: "Text",
    onDroppedImages: (count) => errors.push(`images:${count}`),
    // The engine always routes history to its host; the standalone path uses CodeMirror's own.
    extensions: customHistory ? [] : [history(), keymap.of(historyKeymap)],
    host: {
      cellLabel: (row, column) => labels.cellLabel({ row, column }),
      // A host that calculates has the line above its tables.
      ...(formulas ? { formulas: { move: () => [], rename: () => [] }, actionLabel: (name) => labels[name] } : {}),
      maxLength,
      tabMovesFocus: () => tabMovesFocus,
      onCellSelection: (selection) => {
        cellSelection = selection;
      },
      boundary: () => {},
      ...(customHistory
        ? { undo: () => calls.push("undo"), redo: () => calls.push("redo") }
        : { undo: () => undo(editor.view), redo: () => redo(editor.view) }),
      maxPasteCells: 2000,
      onRecovery: (text) => errors.push(`recovery:${text}`),
      // What did not work, where the person is told.
      onError: (code, action) => errors.push(code === "notLoaded" || code === "notApplied" ? `${code}:${action}` : code),
      ...(collaborative
        ? {
            structure: {
              available: () => navigator.onLine,
              perform: async (action: MenuAction) => {
                calls.push(action);
              },
            },
          }
        : {}),
    },
  });
};
const fixture = "Before\n\n| Product | Count |\n| :--- | ---: |\n| Paper | 4 |\n| Ink | 2 |\n\nAfter";
load(fixture);
window.sharedEditorHarness = {
  load,
  loadWithLine: (doc) => load(doc, false, 2097152, false, true),
  text: () => editor.view.state.doc.toString(),
  errors: () => [...errors],
  cellSelection: () => cellSelection,
  tabMovesFocus: (on: boolean) => {
    tabMovesFocus = on;
  },
  caret: () => editor.view.state.selection.main.head,
  calls: () => [...calls],
  mode: (mode: "source" | "formatted" | "plain") => editor.setMode(mode),
  readOnly: (on: boolean) => editor.setReadOnly(on),
  remote: (from: number, insert: string, to = from) =>
    editor.view.dispatch({ changes: { from, to, insert }, annotations: Transaction.addToHistory.of(false) }),
  remoteStructure: (change, at, to = 0) => {
    const source = editor.view.state.doc.toString();
    const table = findTables(source)[0]!;
    const changes = {
      insertRow: () => insertRow(table, at),
      deleteRow: () => deleteRow(table, at),
      moveRow: () => moveRow(source, table, at, to),
      insertColumn: () => insertColumn(table, at),
      deleteColumn: () => deleteColumn(table, at),
      // The server writes both columns anew, with the pipe between them (`moveColumns` in `table-actions.ts`).
      moveColumn: () => {
        const edits = moveColumn(table, at, to);
        return table.lines.map((line) => {
          const from = line.pipes[Math.min(at, to)]! + 1,
            end = line.pipes[Math.max(at, to) + 1]!;
          const own = edits.filter((edit) => edit.from >= from && edit.to <= end);
          const insert = applyChanges(
            source.slice(from, end),
            own.map((edit) => ({ ...edit, from: edit.from - from, to: edit.to - from })),
          );
          return { from, to: end, insert };
        });
      },
      swapColumn: () => moveColumn(table, at, to),
      deleteTable: () => deleteTable(table),
    }[change]();
    editor.view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
  },
  focus: () => editor.view.focus(),
  action: (action: MenuAction) => {
    const wrap = root.querySelector<HTMLElement>(".k2b-ste-table");
    if (wrap) runMenuAction(editor.view, wrap, action);
  },
  selection: (from: number, to = from) => {
    editor.view.dispatch({ selection: { anchor: from, head: to } });
    editor.view.focus();
  },
  remoteColumn: (column: number) =>
    editor.view.dispatch({ changes: deleteColumn(findTables(editor.view.state.doc.toString())[0]!, column) }),
  command: (name: keyof typeof commands) => commands[name](editor.view),
  format: (name: InlineFormat = "bold") => formatActiveCell(editor.view, name),
  swapColumn: () => {
    const state = editor.view.state;
    const remove = state.changes(deleteColumn(findTables(state.doc.toString())[0]!, 0));
    const intermediate = state.update({ changes: remove }).state;
    const table = findTables(intermediate.doc.toString())[0]!;
    const append = intermediate.changes(insertColumn(table, table.columns));
    editor.view.dispatch({ changes: remove.compose(append) });
  },
  shiftColumn: () => {
    const state = editor.view.state;
    const insert = state.changes(insertColumn(findTables(state.doc.toString())[0]!, 0));
    const intermediate = state.update({ changes: insert }).state;
    const table = findTables(intermediate.doc.toString())[0]!;
    editor.view.dispatch({ changes: insert.compose(intermediate.changes(deleteColumn(table, table.columns - 1))) });
  },
  map: (from: number, to: number, insert: string) => ChangeSet.of({ from, to, insert }, editor.view.state.doc.length).desc.toJSON(),
};
declare global {
  interface Window {
    sharedEditorHarness: {
      load: (doc: string, collaborative?: boolean, maxLength?: number, customHistory?: boolean) => void;
      /** With the line above each table. */
      loadWithLine: (doc: string) => void;
      text: () => string;
      errors: () => string[];
      tabMovesFocus: (on: boolean) => void;
      caret: () => number;
      cellSelection: () => { anchor: number; head: number } | null;
      calls: () => string[];
      mode: (mode: "source" | "formatted" | "plain") => void;
      readOnly: (on: boolean) => void;
      remote: (from: number, insert: string, to?: number) => void;
      /** Another person changes the first table: rows count from the titles. */
      remoteStructure: (
        change:
          | "insertRow"
          | "deleteRow"
          | "moveRow"
          | "insertColumn"
          | "deleteColumn"
          | "moveColumn"
          /** The same as an edit of the two cells, as the editor writes it without a server. */
          | "swapColumn"
          | "deleteTable",
        at: number,
        to?: number,
      ) => void;
      focus: () => void;
      action: (action: MenuAction) => void;
      selection: (from: number, to?: number) => void;
      remoteColumn: (column: number) => void;
      command: (name: keyof typeof commands) => boolean;
      format: (name?: InlineFormat) => boolean;
      swapColumn: () => void;
      shiftColumn: () => void;
      map: (from: number, to: number, insert: string) => unknown;
    };
  }
}
