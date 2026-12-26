/**
 * Brings into the editor what a person typed before they could write there: from the first click into the early view
 * (`early-input.ts`) until the note's document has been read. The clicked places move along with every change of the
 * text, and the letters go through the editor's own input, as if they were typed now.
 */
import { type EditorSelection, findClusterBreak } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { cellAt, tableAround, tablesOf } from "@k2b/editor";
import { cellDisplayMap, escapeCell, gridLine, insertRow, rowCount } from "@k2b/ui/text-editor/model";
import { dropEarlyTyping, EARLY_INPUT, type EarlyCell, type EarlyClick, type EarlyKey, type EarlyStep, editorRow } from "./early-input";
import { drawFirstScreen, keepReadingPosition } from "./reading-position";

type Range = { from: number; to: number };

/** The place in the text of a cell of the table that begins at a line. */
const inCell = ({ state }: EditorView, lineFrom: number, { row, column, offset }: EarlyCell): number | null => {
  const table = tablesOf(state).find(({ from }) => state.doc.lineAt(from).from === lineFrom);
  const cell = table && gridLine(table, row)?.cells[column];
  if (!cell) return null;
  const { offsets } = cellDisplayMap(cell.text);
  return cell.from + (offsets.at(offset) ?? cell.text.length);
};

/** Where the editor puts the caret for a click made in the early view. The rows stand at the same places in both. */
const positionOf = (view: EditorView, click: EarlyClick): number => {
  const line = view.state.doc.line(Math.min(click.line, view.state.doc.lines));
  if (click.cell) return inCell(view, line.from, click.cell) ?? line.to;
  let row = editorRow(view, click);
  if (!row) {
    // The person scrolled on since, and the editor draws only what is near the screen.
    view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    drawFirstScreen(view);
    row = editorRow(view, click);
  }
  if (!row) return line.to;
  const box = row.getBoundingClientRect();
  return view.posAtCoords({ x: box.left + click.x, y: box.top + click.y }, false);
};

/** Words at once, and every other sign alone: brackets, lists and tasks watch single signs. */
const TYPED = /[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*|[^]/gu;

const typeText = (view: EditorView, text: string) => {
  for (const [part] of text.matchAll(TYPED)) {
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.update(view.state.replaceSelection(part), { userEvent: "input.type" });
    if (!view.state.facet(EditorView.inputHandler).some((handle) => handle(view, from, to, part, insert))) view.dispatch(insert());
  }
};

const pressKey = (view: EditorView, { key, shiftKey, ctrlKey }: EarlyKey) =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key, shiftKey, ctrlKey }), "editor");

/** What a key does in a cell of a table, without the focus there. False once the caret has left the table. */
const pressCellKey = (view: EditorView, { key }: EarlyKey): boolean => {
  const at = view.state.selection.main.head;
  const table = tableAround(view.state, at);
  const cell = table && cellAt(table, at);
  if (!table || !cell) return false;
  const { text, offsets } = cellDisplayMap(view.state.sliceDoc(cell.from, cell.to));
  const offset = offsets.filter((raw) => cell.from + raw < at).length;
  const put = (display: number) => view.dispatch({ selection: { anchor: cell.from + (offsets[display] ?? 0) } });
  const beside = findClusterBreak(text, offset, key === "Delete" || key === "ArrowRight");
  if (key === "Backspace" || key === "Delete") {
    const [from, to] = [Math.min(offset, beside), Math.max(offset, beside)].map((display) => cell.from + (offsets[display] ?? 0));
    if (from !== to) view.dispatch({ changes: { from: from!, to }, userEvent: "delete" });
  } else if (key === "Home" || key === "End") put(key === "Home" ? 0 : text.length);
  else if (key === "ArrowLeft" || key === "ArrowRight") put(beside);
  else {
    const last = rowCount(table) - 1;
    const next = cell.row + (key === "ArrowUp" ? -1 : 1);
    const empty = gridLine(table, last)?.cells.every(({ text }) => !text);
    if (next > last && (key !== "Enter" || (last > 1 && empty))) {
      // As a list, a table ends with a second Enter.
      const end = table.to === view.state.doc.length;
      view.dispatch({
        changes: end ? { from: table.to, insert: "\n\n" } : undefined,
        selection: { anchor: table.to + (end ? 2 : 1) },
        userEvent: "input",
      });
      return false;
    }
    if (next > last) view.dispatch({ changes: insertRow(table, last), userEvent: "input.table.structure" });
    const line = view.state.doc.lineAt(table.from).from;
    const there = inCell(view, line, { row: next, column: cell.column, offset: -1 });
    if (there !== null) view.dispatch({ selection: { anchor: there } });
  }
  return true;
};

export const followEarlyTyping = (options: {
  noteId: string;
  port: () => HTMLElement | undefined;
  /** The note's document has not been read yet, and nothing speaks against writing in it. */
  settling: () => boolean;
  writable: () => boolean;
}) => {
  let view: EditorView | undefined;
  /** What an input method is still composing already stands here, and changes with it. */
  let shown: Range | null = null;
  /** The caret is in a cell of a table. */
  let cell = false;
  /** The person's own selection, while the letters go elsewhere. */
  let kept: EditorSelection | null = null;
  const typing = () => {
    const typing = window.notebookEarlyInput?.typing;
    return typing?.note === options.noteId ? typing : null;
  };

  /** Clicks become places in the text at once, so they follow each change from then on. */
  const resolve = (view: EditorView) => {
    const early = typing();
    if (!early?.steps.some((step) => "click" in step)) return;
    const port = options.port();
    const restore = port && keepReadingPosition(view, port);
    early.near = () => view.dom;
    early.steps = early.steps.map((step) => ("click" in step ? { pos: positionOf(view, step.click), cell: !!step.click.cell } : step));
    restore?.();
  };

  const write = (view: EditorView, text: string) => {
    const at = shown ?? view.state.selection.main;
    if (!shown && !cell) return typeText(view, text);
    const insert = view.state.toText(cell ? escapeCell(text) : text);
    if (view.state.sliceDoc(at.from, at.to) !== insert.toString())
      view.dispatch({ changes: { from: at.from, to: at.to, insert }, userEvent: "input.type" });
    view.dispatch({ selection: { anchor: at.from + insert.length } });
  };

  const run = (view: EditorView, step: Exclude<EarlyStep, { click: EarlyClick }>) => {
    if ("text" in step) {
      write(view, step.text);
      shown = null;
    } else if ("pos" in step) {
      cell = step.cell;
      view.dispatch({ selection: { anchor: step.pos } });
    } else if (cell) cell = pressCellKey(view, step);
    else pressKey(view, step);
  };

  const onScreen = (view: EditorView) => {
    const port = options.port()?.getBoundingClientRect();
    const caret = view.coordsAtPos(view.state.selection.main.head);
    return !!port && !!caret && caret.top >= port.top && caret.bottom <= port.bottom;
  };

  const deliver = (view: EditorView) => {
    const early = typing();
    const port = options.port();
    if (!early || !port || !options.writable()) return;
    const { field, busy } = early;
    const active = document.activeElement;
    // Any other field was chosen since. The editor has the focus by itself when the person let it write in this tab only.
    const ours = active === field || (!shown && (view.hasFocus || (active === document.body && view.state.selection.main.empty)));
    const steps = early.steps.splice(0);
    const last = field.value;
    const top = port.scrollTop;
    const restore = keepReadingPosition(view, port);
    if (!ours) kept = view.state.selection;
    let seen = !!shown && onScreen(view);
    for (const step of steps) {
      if ("click" in step) continue;
      run(view, step);
      if ("pos" in step) seen = onScreen(view);
    }
    if (busy) {
      const from = shown?.from ?? view.state.selection.main.from;
      shown ??= { from, to: from };
      write(view, last);
      shown = { from, to: view.state.selection.main.head };
    } else {
      field.value = "";
      run(view, { text: last });
    }
    if (kept) view.dispatch({ selection: kept });
    kept = null;
    restore();
    if (ours && seen && !onScreen(view)) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    if (busy) return;
    if (ours) {
      view.focus();
      // With the focus, so the others see the caret, and a table takes it into its cell.
      view.dispatch({ selection: view.state.selection });
      const blank = cell && / +$/.exec(last)?.[0];
      queueMicrotask(() => {
        // The text of a cell ends without the blank after which the person goes on typing.
        if (blank) document.execCommand("insertText", false, blank);
        if (!seen) port.scrollTop = top;
      });
    }
    dropEarlyTyping(options.noteId);
  };

  const replay = (current: EditorView) => {
    if (!view) options.port()?.addEventListener("click", onClick);
    view = current;
    resolve(view);
    deliver(view);
  };
  /** The editor stands there, but takes no input yet. */
  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!view || !options.settling() || !(target instanceof Element) || target.closest("a, button, input, summary")) return;
    if (document.getSelection()?.isCollapsed === false || !view.state.selection.main.empty || !view.scrollDOM.contains(target)) return;
    const input = window.notebookEarlyInput;
    const table = target.closest(".k2b-ste-table");
    const place = input?.cellAt(event);
    const pos = place && table ? inCell(view, view.state.doc.lineAt(view.posAtDOM(table)).from, place) : null;
    const { dom } = view;
    input?.write(
      options.noteId,
      { pos: pos ?? view.posAtCoords({ x: event.clientX, y: event.clientY }, false), cell: pos !== null },
      event,
      () => dom,
    );
  };
  // After the key or the composition that it tells of has ended.
  const told = () => setTimeout(() => view?.dom.isConnected && deliver(view));
  window.addEventListener(EARLY_INPUT, told);

  return {
    extension: EditorView.updateListener.of(({ docChanged, changes }) => {
      if (!docChanged) return;
      for (const step of typing()?.steps ?? []) if ("pos" in step) step.pos = changes.mapPos(step.pos);
      if (shown) shown = { from: changes.mapPos(shown.from, -1), to: changes.mapPos(shown.to, 1) };
      kept = kept?.map(changes) ?? null;
    }),
    replay,
    stop: () => {
      window.removeEventListener(EARLY_INPUT, told);
      options.port()?.removeEventListener("click", onClick);
      dropEarlyTyping(options.noteId);
    },
  };
};
