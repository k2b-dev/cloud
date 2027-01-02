/**
 * The shared table grid replaces a table's source with drawn cells and one input field. These extensions keep the editor's
 * caret and its one completion popup working there; `slashMenu` installs both.
 */
import {
  acceptCompletion,
  closeCompletion,
  completionStatus,
  currentCompletions,
  hasNextSnippetField,
  hasPrevSnippetField,
  moveCompletionSelection,
  nextSnippetField,
  prevSnippetField,
  selectedCompletionIndex,
  setSelectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { type EditorState, type Extension, Prec } from "@codemirror/state";
import { type EditorView, getTooltip, repositionTooltips, showTooltip, tooltips, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { isComposingKey } from "@k2b/stdlib/browser";
import { tableHost, tablesIn } from "@k2b/ui/text-editor";
import { gridLine, rowCount, type Table } from "@k2b/ui/text-editor/model";
import type { WaitingCompletion } from "./markdown/_lib/formula-caret";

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

/** Between the suggestions and the cell that they belong to. It is part of the place, so a list cut to the room keeps it. */
const GAP = 5;
/**
 * Where the suggestions may not lie: on the cell that a person writes in. Below the line above a table they would often
 * cover that cell, so then they stand below the cell.
 */
const besideCell = (input: HTMLElement, list: HTMLElement): DOMRect => {
  const box = input.getBoundingClientRect();
  const beside = (bottom: number) => new DOMRect(box.left, box.top - GAP, box.width, bottom - box.top + 2 * GAP);
  const field = input.closest(".k2b-ste-block")?.querySelector(".k2b-ste-field");
  if (!field || field === input) return beside(box.bottom);
  const cell = field.getBoundingClientRect();
  const covers =
    cell.bottom > box.bottom &&
    cell.top < box.bottom + GAP + list.offsetHeight &&
    cell.right > box.left &&
    cell.left < box.left + list.offsetWidth;
  return beside(covers ? cell.bottom : box.bottom);
};

/** The part of the window that shows, also above the keyboard of a phone. */
const visibleSpace = ({ dom }: EditorView) => {
  const { documentElement: page, defaultView } = dom.ownerDocument;
  const visible = defaultView?.visualViewport;
  const top = visible?.offsetTop ?? 0,
    left = visible?.offsetLeft ?? 0;
  return {
    top,
    left,
    bottom: Math.min(page.clientHeight, top + (visible?.height ?? Infinity)),
    right: Math.min(page.clientWidth, left + (visible?.width ?? Infinity)),
  };
};

/**
 * The table's input field writes to the same CodeMirror state as prose. Reuse its existing
 * completion sources and snippet fields, including formula/column/name sources;
 * only DOM keyboard routing and the tooltip anchor differ for a replaced table.
 */
const cellCompletions = ViewPlugin.define((view) => {
  let alive = true;
  const currentCell = () => {
    const focused = view.dom.ownerDocument.activeElement;
    // A chosen cell leaves its keys to the table; only one that a person writes in completes, there or in the line above.
    const writes =
      focused instanceof HTMLElement && focused.matches('.k2b-ste-field:is([data-state="over"], [data-state="open"]), .k2b-ste-line-input');
    return writes && view.contentDOM.contains(focused) ? focused : null;
  };
  const keydown = (event: KeyboardEvent) => {
    if (isComposingKey(event) || view.state.readOnly || !currentCell()) return;
    if (event.key === "Tab" && view.state.facet(tableHost)?.tabMovesFocus?.()) return;
    let handled = false;
    const open = completionStatus(view.state) === "active";
    if ((event.ctrlKey || event.metaKey) && event.code === "Space") handled = startCompletion(view);
    else if (event.key === "Escape" && open) handled = closeCompletion(view);
    // With Alt the arrows choose a cell for an open formula.
    else if (open && !event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp"))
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
        mounted.getCoords = () => besideCell(cell, mounted.dom);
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
  /** A new list whose entries wait for the person has none chosen. */
  const wait = ({ state, startState }: ViewUpdate) => {
    const options = currentCompletions(state) as readonly WaitingCompletion[];
    if (options[0]?.waits && options !== currentCompletions(startState) && (selectedCompletionIndex(state) ?? -1) >= 0)
      queueMicrotask(() => {
        if (alive && currentCompletions(view.state)[0] === options[0]) view.dispatch({ effects: setSelectedCompletion(-1) });
      });
  };
  view.contentDOM.addEventListener("keydown", keydown, true);
  // Who points at a cell needs no suggestion for its address.
  const pointed = () => void closeCompletion(view);
  view.contentDOM.addEventListener("k2b-ste-formula-point", pointed);
  const viewport = view.dom.ownerDocument.defaultView?.visualViewport;
  const moved = () => repositionTooltips(view);
  viewport?.addEventListener("resize", moved);
  return {
    update(update) {
      wait(update);
      position();
    },
    destroy() {
      alive = false;
      viewport?.removeEventListener("resize", moved);
      view.contentDOM.removeEventListener("keydown", keydown, true);
      view.contentDOM.removeEventListener("k2b-ste-formula-point", pointed);
    },
  };
});

export const tableCellCompletions: Extension = [cellCompletions, Prec.lowest(tooltips({ tooltipSpace: visibleSpace }))];
