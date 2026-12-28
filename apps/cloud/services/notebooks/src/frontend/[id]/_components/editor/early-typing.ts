/**
 * Brings into the editor what a person typed before they could write there: from the first click into the early view
 * (`early-input.ts`) until the note's document has been read. The clicked places move along with every change of the
 * text, and the letters go through the editor's own input, as if they were typed now.
 */
import { type ChangeDesc, type EditorSelection, findClusterBreak, type Text, type Transaction } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { cellAt, tableAround, tablesOf } from "@k2b/editor";
import { renameTableColumn } from "@k2b/editor/formula-references";
import { cellDisplayMap, displayCell, escapeCell, gridLine, insertRow, rowCount, type Table } from "@k2b/ui/text-editor/model";
import {
  dropEarlyTyping,
  EARLY_INPUT,
  type EarlyCell,
  type EarlyClick,
  type EarlyKey,
  type EarlyPos,
  editorRow,
  endIn,
} from "./early-input";
import { drawnAt, keepReadingPosition } from "./reading-position";
import { sameLine } from "./same-line";

type Range = { from: number; to: number };

/** The place in the text of a cell of the table that begins at a line. */
const inCell = ({ state }: EditorView, lineFrom: number, { row, column, text, offset }: EarlyCell): number | null => {
  const table = tablesOf(state).find(({ from }) => state.doc.lineAt(from).from === lineFrom);
  const cell = table && gridLine(table, row)?.cells[column];
  if (!cell) return null;
  const source = cellDisplayMap(cell.text);
  // A cell with formatting shows its source once it is edited, with the caret at its end.
  return cell.from + (source.offsets.at(source.text === text ? offset : -1) ?? cell.text.length);
};

/** Where the editor puts the caret for a click made in the early view. The rows stand at the same places in both. */
const positionOf = (view: EditorView, port: HTMLElement, click: EarlyClick): number => {
  const line = view.state.doc.line(Math.min(click.line, view.state.doc.lines));
  if (click.cell) return inCell(view, line.from, click.cell) ?? line.to;
  const inRow = () => {
    const box = editorRow(view, click)?.getBoundingClientRect();
    return box ? view.posAtCoords({ x: box.left + click.x, y: box.top + click.y }, false) : line.to;
  };
  // The person may have scrolled on since, and the editor draws only what is near the screen.
  return editorRow(view, click) ? inRow() : drawnAt(view, port, line.from, inRow);
};

/** Where a point in the drawn text stands in the note. */
const posOf = (view: EditorView, node: Node, offset: number): EarlyPos => {
  const cell = window.notebookEarlyInput?.cellOf(node, offset);
  const table = (node instanceof Element ? node : node.parentElement)?.closest(".k2b-ste-table");
  const pos = cell && table ? inCell(view, view.state.doc.lineAt(view.posAtDOM(table)).from, cell) : null;
  return { pos: pos ?? view.posAtDOM(node, offset), cell: pos !== null };
};

/** Typing replaces what is selected, but never a part of a table beyond one cell. */
const selectedText = ({ state }: EditorView, anchor: EarlyPos, head: EarlyPos): EarlyPos => {
  const cellFrom = ({ pos, cell }: EarlyPos) => {
    const table = cell && tableAround(state, pos);
    return table ? cellAt(table, pos)?.from : undefined;
  };
  return cellFrom(anchor) === cellFrom(head) ? { ...anchor, head: head.pos } : anchor;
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

const pressKey = (view: EditorView, { key, shiftKey, ctrlKey, metaKey }: EarlyKey) =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key, shiftKey, ctrlKey, metaKey }), "editor");

/** What a key does in a cell of a table, without the focus there. False once the caret has left the table. */
const pressCellKey = (view: EditorView, { key }: EarlyKey): boolean => {
  const { from, to, head: at, empty } = view.state.selection.main;
  const table = tableAround(view.state, at);
  const cell = table && cellAt(table, at);
  if (!table || !cell) return false;
  if (key === "a") {
    view.dispatch({ selection: { anchor: cell.from, head: cell.to } });
    return true;
  }
  const { text, offsets } = cellDisplayMap(view.state.sliceDoc(cell.from, cell.to));
  const offset = offsets.filter((raw) => cell.from + raw < at).length;
  const put = (display: number) => view.dispatch({ selection: { anchor: cell.from + (offsets[display] ?? 0) } });
  const beside = findClusterBreak(text, offset, key === "Delete" || key === "ArrowRight");
  if (!empty && (key === "Backspace" || key === "Delete")) view.dispatch({ changes: { from, to }, userEvent: "delete" });
  else if (key === "Backspace" || key === "Delete") {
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
    const there = inCell(view, line, { row: next, column: cell.column, text: "", offset: -1 });
    if (there !== null) view.dispatch({ selection: { anchor: there } });
  }
  return true;
};

/** Another person deleted the clicked line: the letters get a paragraph between what stood before and after it. */
const ownLine = (view: EditorView, step: EarlyPos) => {
  // Never above the title, where they would become it.
  step.pos ||= view.state.doc.length;
  const line = view.state.doc.lineAt(step.pos);
  if (step.cell || !line.length || (step.pos !== line.from && step.pos !== line.to)) return;
  const before = step.pos === line.from;
  view.dispatch({ changes: { from: step.pos, insert: "\n\n" }, userEvent: "input" });
  step.pos = before ? line.from : line.to + 2;
};

/** Whether a change deletes the text around a place, or the whole line it stands in. */
const deletes = (changes: ChangeDesc, doc: Text, pos: number) => {
  const line = doc.lineAt(pos);
  let gone = false;
  changes.iterChangedRanges((from, to) => {
    if ((from < pos && to > pos) || (line.length > 0 && from <= line.from && to >= line.to)) gone = true;
  });
  return gone;
};

export const followEarlyTyping = (options: {
  noteId: string;
  /** The text that the early view shows. */
  text: string;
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
  /** The title of a column that is being typed, and the table before that. */
  let title: { at: number; column: number; was: string; start: Table } | null = null;
  /** The person's own selection, while the letters go elsewhere. */
  let kept: EditorSelection | null = null;
  const typing = () => {
    const typing = window.notebookEarlyInput?.typing;
    return typing?.note === options.noteId ? typing : null;
  };

  /** Clicks become places in the text at once, so they follow each change from then on. */
  const resolve = (view: EditorView) => {
    const early = typing();
    const port = options.port();
    if (!port || !early?.steps.some((step) => "click" in step || "selected" in step)) return;
    early.near = () => view.dom;
    const now = view.state.doc.toString();
    // The text may be another one already, and a line cannot always be told in it.
    const lost = (line: number): EarlyPos => ({
      pos: view.state.doc.line(Math.min(line, view.state.doc.lines)).to,
      cell: false,
      gone: true,
    });
    early.steps = early.steps.map((step) => {
      if ("click" in step) {
        const { click, extend } = step;
        const line = sameLine(options.text, now, click.line);
        return line === null ? lost(click.line) : { pos: positionOf(view, port, { ...click, line }), cell: !!click.cell, extend };
      }
      if (!("selected" in step)) return step;
      const { anchor, head } = step.selected;
      const [first, last] = [anchor, head].map((place) => {
        const line = sameLine(options.text, now, place.line);
        if (line === null) return null;
        const find = () => {
          const end = endIn(editorRow(view, { ...place, line }), place);
          return end && posOf(view, end.node, end.offset);
        };
        return editorRow(view, { ...place, line }) ? find() : drawnAt(view, port, view.state.doc.line(line).from, find);
      });
      return first && last ? selectedText(view, first, last) : lost(anchor.line);
    });
  };

  /** Formulas name a column by its title, so they take over the new one, as when it is typed in the finished editor. */
  const closeTitle = (view: EditorView) => {
    const table = title && tableAround(view.state, title.at);
    if (title && table)
      view.dispatch({
        changes: renameTableColumn(table, title.column, { title: title.was, start: title.start, shown: new Set() }),
        userEvent: "input.type",
      });
    title = null;
  };
  const openTitle = (view: EditorView) => {
    const at = view.state.selection.main.head;
    const table = cell ? tableAround(view.state, at) : null;
    const typed = table && cellAt(table, at);
    if (!table || typed?.row !== 0) return;
    const was = displayCell(view.state.sliceDoc(typed.from, typed.to));
    title = { at: typed.from, column: typed.column, was, start: table };
  };

  const write = (view: EditorView, text: string) => {
    const at = shown ?? view.state.selection.main;
    if (!shown && !cell) return typeText(view, text);
    const insert = view.state.toText(cell ? escapeCell(text) : text);
    if (view.state.sliceDoc(at.from, at.to) !== insert.toString())
      view.dispatch({ changes: { from: at.from, to: at.to, insert }, userEvent: "input.type" });
    view.dispatch({ selection: { anchor: at.from + insert.length } });
  };

  const run = (view: EditorView, step: EarlyPos | { text: string } | EarlyKey) => {
    if ("text" in step) {
      write(view, step.text);
      shown = null;
      return;
    }
    closeTitle(view);
    if ("pos" in step) {
      const table = step.cell ? tableAround(view.state, step.pos) : null;
      const at = table && cellAt(table, step.pos);
      const within = (pos: number) => (at ? Math.max(at.from, Math.min(pos, at.to)) : pos);
      const head = within(step.head ?? step.pos);
      const before = view.state.selection.main.anchor;
      // From one cell of a table to another place, nothing is selected.
      const extend = step.extend && cell === !!at && within(before) === before;
      cell = !!at;
      view.dispatch({ selection: { anchor: extend ? before : within(step.pos), head } });
    } else if (cell) cell = pressCellKey(view, step);
    else pressKey(view, step);
    openTitle(view);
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
    // Any other field was chosen or any text selected since. The editor has the focus by itself when the person let it
    // write in this tab only.
    const ours = active === field || (!shown && (view.hasFocus || active === document.body) && view.state.selection.main.empty);
    const last = field.value;
    const top = port.scrollTop;
    const restore = keepReadingPosition(view, port);
    if (!ours) kept = view.state.selection;
    let seen = !!shown && onScreen(view);
    // One after the other, because the places still ahead move with the letters written before them.
    for (let step = early.steps.shift(); step; step = early.steps.shift()) {
      if ("click" in step || "selected" in step) continue;
      if ("pos" in step && step.gone && (last || early.steps.some((next) => "key" in next || ("text" in next && next.text))))
        ownLine(view, step);
      run(view, step);
      if ("pos" in step) seen = onScreen(view);
    }
    if (busy) {
      // Selected text goes with the first letter, not with a dead key alone.
      if (last || shown) {
        const { from, to } = view.state.selection.main;
        shown ??= { from, to };
        write(view, last);
        shown = { from: shown.from, to: view.state.selection.main.head };
      }
    } else {
      field.value = "";
      run(view, { text: last });
      closeTitle(view);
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
      const { head } = view.state.selection.main;
      const table = cell ? tableAround(view.state, head) : null;
      const blanks = head - ((table && cellAt(table, head)?.to) ?? head);
      queueMicrotask(() => {
        // The text of a cell ends without the blanks after which the person goes on typing.
        if (blanks > 0) document.execCommand("insertText", false, " ".repeat(blanks));
        if (!seen) port.scrollTop = top;
      });
    }
    dropEarlyTyping(options.noteId);
  };

  /** The editor stands there, but takes no input yet. */
  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!view || !options.settling() || !(target instanceof Element)) return;
    window.notebookEarlyInput?.selectWhole(event);
    if (document.getSelection()?.isCollapsed === false || !view.state.selection.main.empty || !view.scrollDOM.contains(target)) return;
    const input = window.notebookEarlyInput;
    const place = input?.cellAt(event);
    if (place === null) return;
    const table = target.closest(".k2b-ste-table");
    const pos = place && table ? inCell(view, view.state.doc.lineAt(view.posAtDOM(table)).from, place) : null;
    const { dom } = view;
    input?.write(
      options.noteId,
      { pos: pos ?? view.posAtCoords({ x: event.clientX, y: event.clientY }, false), cell: pos !== null },
      event,
      () => dom,
    );
  };
  /** The same for text selected there, by the first key that replaces it. */
  const onKeyDown = (event: KeyboardEvent) => {
    const input = window.notebookEarlyInput;
    if (!view || !options.settling() || !input?.overwrites(event)) return;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection()!;
    const { dom, contentDOM } = view;
    if (!anchorNode || !focusNode || !contentDOM.contains(anchorNode) || !contentDOM.contains(focusNode)) return;
    const [anchor, head] = [posOf(view, anchorNode, anchorOffset), posOf(view, focusNode, focusOffset)];
    input.write(options.noteId, selectedText(view, anchor, head), event, () => dom);
  };
  // After the key or the composition that it tells of has ended.
  const told = () => setTimeout(() => view?.dom.isConnected && deliver(view));
  window.addEventListener(EARLY_INPUT, told);
  /** Finds the clicked places at once, before a press changes the text. The letters come after the presses. */
  const replay = (current: EditorView) => {
    if (!view) {
      options.port()?.addEventListener("click", onClick);
      window.addEventListener("keydown", onKeyDown, true);
    }
    view = current;
    resolve(view);
    told();
  };

  return {
    /** The text changed: what waits stays at its place. `compared` as in `followEarlyPresses`. */
    moved: (tr: Transaction, compared: boolean) => {
      const { changes, newDoc: after } = tr;
      const before = tr.startState.doc;
      // Letters written at the same place before stand before these.
      const side = tr.isUserEvent("input") ? 1 : -1;
      const move = (pos: number, side: 1 | -1) => {
        const line = before.lineAt(pos);
        const same = compared ? sameLine(before.toString(), after.toString(), line.number) : null;
        const now = same === null ? null : after.line(same);
        return now?.text === line.text
          ? { pos: pos + now.from - line.from, gone: false }
          : { pos: changes.mapPos(pos, side), gone: deletes(changes, before, pos) };
      };
      for (const step of typing()?.steps ?? []) {
        if (!("pos" in step)) continue;
        const { pos, head } = step;
        // What comes to the edge of a selection is not selected.
        const now = move(pos, head === undefined ? side : head > pos ? 1 : -1);
        step.pos = now.pos;
        step.gone ||= now.gone;
        if (head !== undefined) step.head = step.gone ? undefined : move(head, head > pos ? -1 : 1).pos;
      }
      if (shown) shown = { from: changes.mapPos(shown.from, -1), to: changes.mapPos(shown.to, 1) };
      if (title) title.at = changes.mapPos(title.at, -1);
      kept = kept?.map(changes) ?? null;
    },
    replay,
    stop: () => {
      window.removeEventListener(EARLY_INPUT, told);
      options.port()?.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKeyDown, true);
      dropEarlyTyping(options.noteId);
    },
  };
};
