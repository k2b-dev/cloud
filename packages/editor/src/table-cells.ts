/**
 * The shared table grid replaces a table's source with drawn cells and one input field. These extensions keep the editor's
 * caret and its one completion popup working there; `slashMenu` installs both.
 */
import {
  acceptCompletion,
  closeCompletion,
  completionStatus,
  hasNextSnippetField,
  hasPrevSnippetField,
  moveCompletionSelection,
  nextSnippetField,
  prevSnippetField,
  startCompletion,
} from "@codemirror/autocomplete";
import type { EditorState, Extension } from "@codemirror/state";
import { type EditorView, getTooltip, repositionTooltips, showTooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { isComposingKey } from "@k2b/stdlib/browser";
import { tableHost, tablesIn } from "@k2b/ui/text-editor";
import { gridLine, rowCount, type Table } from "@k2b/ui/text-editor/model";

/** The shared grid and the Markdown presentation use the same document parse. */
export const tablesOf = tablesIn;

/** The table whose source contains `pos`, including its edges. */
export const tableAround = (state: EditorState, pos: number): Table | null =>
  tablesOf(state).find((table) => pos >= table.from && pos <= table.to) ?? null;

/** Row and column of the cell whose source contains `pos`, as the grid addresses it. */
export const cellAt = (table: Table, pos: number): { row: number; column: number; from: number; to: number } | null => {
  for (let row = 0; row < rowCount(table); row++) {
    const line = gridLine(table, row);
    if (!line || pos < line.from || pos > line.to) continue;
    // While the grid shows a move that the server has not confirmed, the cells stand in another order than in the text.
    const inside = line.cells.findIndex(({ from, to }) => pos >= from && pos <= to);
    if (inside >= 0) return { row, column: inside, from: line.cells[inside]!.from, to: line.cells[inside]!.to };
    const before = line.pipes.filter((pipe) => pipe < pos).length;
    const column = Math.max(0, Math.min(line.cells.length - 1, line.leadingPipe ? before - 1 : before));
    const cell = line.cells[column];
    return cell ? { row, column, from: cell.from, to: cell.to } : null;
  }
  return null;
};

/** The rendered grid cell of a table's row and column. */
export const gridCell = (view: EditorView, table: Table, row: number, column: number): HTMLElement | null => {
  for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")) {
    if (view.posAtDOM(wrap) !== table.from) continue;
    return wrap.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${row}"][data-c="${column}"]`);
  }
  return null;
};

/**
 * A command that places the prose caret inside a table, such as inserting a
 * table, slash commands or undo, continues in that cell of the grid instead of
 * at a hidden source position. Remote mapping never moves focus.
 */
export const caretIntoTableCell = ViewPlugin.fromClass(
  class {
    update(update: ViewUpdate) {
      const explicit = update.transactions.some((tr) => tr.selection !== undefined);
      if (!(explicit || update.focusChanged) || !update.view.hasFocus) return;
      const { head } = update.state.selection.main;
      const table = tableAround(update.state, head);
      if (!table || head <= table.from || head >= table.to) return;
      const view = update.view;
      queueMicrotask(() => {
        if (!view.hasFocus || view.state.selection.main.head !== head) return;
        // The table's input field goes to the cell with the caret.
        gridCell(view, table, 0, 0)?.closest(".k2b-ste-table")?.querySelector<HTMLElement>(":scope > .k2b-ste-field")?.focus();
      });
    }
  },
);

/**
 * The table's input field writes to the same CodeMirror state as prose. Reuse its existing
 * completion sources and snippet fields, including formula/column/name sources;
 * only DOM keyboard routing and the tooltip anchor differ for a replaced table.
 */
export const tableCellCompletions: Extension = ViewPlugin.define((view) => {
  let alive = true;
  const currentCell = () => {
    const focused = view.dom.ownerDocument.activeElement;
    // A chosen cell leaves its keys to the table; only one that a person writes in completes.
    const writes = focused instanceof HTMLElement && focused.matches('.k2b-ste-field:is([data-state="over"], [data-state="open"])');
    return writes && view.contentDOM.contains(focused) ? focused : null;
  };
  const keydown = (event: KeyboardEvent) => {
    if (isComposingKey(event) || view.state.readOnly || !currentCell()) return;
    if (event.key === "Tab" && view.state.facet(tableHost)?.tabMovesFocus?.()) return;
    let handled = false;
    const open = completionStatus(view.state) === "active";
    if ((event.ctrlKey || event.metaKey) && event.code === "Space") handled = startCompletion(view);
    else if (event.key === "Escape" && open) handled = closeCompletion(view);
    else if (open && (event.key === "ArrowDown" || event.key === "ArrowUp"))
      handled = moveCompletionSelection(event.key === "ArrowDown")(view);
    else if (open && (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey))) handled = acceptCompletion(view);
    else if (event.key === "Tab") {
      if (event.shiftKey && hasPrevSnippetField(view.state)) handled = prevSnippetField(view);
      else if (!event.shiftKey && hasNextSnippetField(view.state)) handled = nextSnippetField(view);
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const position = () =>
    queueMicrotask(() => {
      if (!alive) return;
      const cell = currentCell();
      if (!cell) return;
      for (const tooltip of view.state.facet(showTooltip)) {
        const mounted = tooltip && getTooltip(view, tooltip);
        if (!mounted?.dom.classList.contains("cm-tooltip-autocomplete")) continue;
        mounted.getCoords = () => {
          const selection = cell.ownerDocument.getSelection();
          const caret = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
          return caret?.height ? caret : cell.getBoundingClientRect();
        };
      }
      // CodeMirror owns the option list and its IDs; expose the same active option
      // on the actual input so screen readers follow keyboard completion there.
      for (const name of ["aria-autocomplete", "aria-controls", "aria-activedescendant", "aria-expanded"]) {
        const value = view.contentDOM.getAttribute(name);
        if (value) cell.setAttribute(name, value);
        else cell.removeAttribute(name);
      }
      repositionTooltips(view);
    });
  view.contentDOM.addEventListener("keydown", keydown, true);
  return {
    update: position,
    destroy() {
      alive = false;
      view.contentDOM.removeEventListener("keydown", keydown, true);
    },
  };
});
