/**
 * What a table does beyond the keys that choose and write: its menus, a paste and the formats. It loads as soon as a text
 * has a table, and takes everything it shares with the grid as `tools`; with imports of its own, the bundler would split
 * the first part of the editor.
 */
import type { EditorView } from "@codemirror/view";
import { convertHtml, parseClipboardHtml } from "./clipboard-html";
import type { InlineFormat } from "./format";
import type { MenuAction } from "./markdown-table";
import { inspectClipboard } from "./paste-text";
import type { Spot, TableTarget, TableTools } from "./table";
import { CELLS, type Change, firstRow, gridLine, hasHeader, insertRow, rowCount, type Table } from "./table-lines";
import { keepWaiting, sendCells } from "./table-moves";
import * as T from "./table-ops";

/** No ordinal fallback: only a freshly resolved table/row/column can receive focus. */
export const focusTableTarget = (view: EditorView, { choose, findWrap, tablesIn }: TableTools, target: TableTarget | null) => {
  if (!target || !view.dom.isConnected || view.state.readOnly) return;
  const tables = tablesIn(view.state);
  const index = tables.findIndex((table) => table.from === target.tableFrom);
  const table = tables[index];
  if (
    !table ||
    target.row < firstRow(table) ||
    gridLine(table, target.row)?.from !== target.rowFrom ||
    table.lines[0]?.cells[target.column]?.from !== target.columnFrom
  )
    return;
  const wrap = findWrap(view, index);
  if (wrap) choose(view, wrap, { r: target.row, c: target.column });
};

/** A change that the server makes for this person. */
type Asked = {
  /** Whether they are still where they asked for it. Who presses or types anything is somewhere else already. */
  here: () => boolean;
  /** Ends it, and what was typed meanwhile no longer waits. */
  end: () => void;
};
const ask = (view: EditorView, { choices }: TableTools, release: () => void): Asked => {
  const gesture = new AbortController();
  const { signal } = gesture;
  let stayed = true;
  // The key or the press that asked for the change does not count. A phone and dictation write without a key.
  queueMicrotask(() => {
    for (const name of ["pointerdown", "keydown", "beforeinput"])
      view.dom.addEventListener(name, () => (stayed = false), { capture: true, signal });
  });
  return {
    here: () => {
      const focused = view.dom.ownerDocument.activeElement;
      const ownsFocus =
        !focused ||
        focused === view.dom.ownerDocument.body ||
        view.dom.contains(focused) ||
        focused.closest(".k2b-gesture-menu__sheet-menu");
      return stayed && !!ownsFocus && !choices.get(view)?.composing;
    },
    end: () => {
      gesture.abort();
      release();
    },
  };
};
/** Goes to the cell that the change leads to, but only with the person. */
const goAfter = (
  view: EditorView,
  tools: TableTools,
  { here, end }: Asked,
  run: () => Promise<(() => TableTarget | null) | void>,
  follow = true,
) => {
  const failed = () => view.state.facet(tools.tableHost)?.onError("structureFailed");
  // Invocation is synchronous so a host can capture CRDT anchors before any await.
  try {
    void run()
      .then((resolve) => {
        if (follow && resolve && here()) focusTableTarget(view, tools, resolve());
      })
      .catch(failed)
      .finally(end);
  } catch {
    end();
    failed();
  }
};

type ChangeOptions = {
  /** `false` when the gesture already moved the caret out of the table: the result must not pull it back. */
  follow?: boolean;
  /** The person asked for it a moment ago. */
  asked?: Asked;
};

/** How long an action waits for the server to have what was typed just before it. */
const SENT_WITHIN_MS = 3_000;

/** The server plans an action only in a text it knows, so an action right after typing waits for that. */
const whenSent = (
  view: EditorView,
  tools: TableTools,
  index: number,
  r: number,
  c: number,
  action: MenuAction,
  options: ChangeOptions & { asked: Asked },
) => {
  const { tableHost, tablesIn } = tools;
  const { asked } = options;
  const read = () => {
    const table = tablesIn(view.state)[index];
    return table && { from: table.from, source: view.state.sliceDoc(table.from, table.to) };
  };
  const before = read()?.source;
  const until = Date.now() + SENT_WITHIN_MS;
  const focused = view.dom.ownerDocument.activeElement;
  const check = () => {
    const host = view.state.facet(tableHost);
    if (!host?.structure || !view.dom.isConnected) return asked.end();
    const table = read();
    // Another change came first: the row and column may be others now, and the person can press the keys again.
    if (!table || table.source !== before) {
      asked.end();
      return host.onError("structureFailed");
    }
    const follow = options.follow !== false && view.dom.ownerDocument.activeElement === focused;
    if (host.structure.available()) changeTable(view, tools, table.from, r, c, action, { follow, asked });
    else if (Date.now() < until) setTimeout(check, 50);
    else {
      asked.end();
      host.onError("structureUnavailable");
    }
  };
  setTimeout(check, 50);
};

/** Structural actions also work in source mode, without a mounted table widget. */
export const changeTable = (
  view: EditorView,
  tools: TableTools,
  tableFrom: number,
  r: number,
  c: number,
  action: MenuAction,
  options: ChangeOptions,
) => {
  const { choices, choose, dispatchChanges, findTables, findWrap, finish, tableHost, tablesIn } = tools;
  // The formulas take over a changed title first, so the action moves formulas that name their columns.
  const wrote = !options.asked && finish(view);
  const tables = tablesIn(view.state);
  const index = tables.findIndex((table) => table.from === tableFrom);
  const t = tables[index];
  if (!t || view.state.readOnly || !T.actionAllowed(t, r, c, action)) return options.asked?.end();
  const host = view.state.facet(tableHost);
  if (host?.structure) {
    const asked = options.asked ?? ask(view, tools, action.startsWith("move") ? keepWaiting(view, tools) : () => {});
    if (wrote && !host.structure.available()) return whenSent(view, tools, index, r, c, action, { ...options, asked });
    if (!host.structure.available()) {
      asked.end();
      host.onError("structureUnavailable");
      return;
    }
    const row = gridLine(t, r);
    const column = t.lines[0]?.cells[Math.min(c, t.columns - 1)];
    if (!row || !column) {
      asked.end();
      host.onError("structureFailed");
      return;
    }
    const { structure } = host;
    const target = { tableFrom: t.from, rowFrom: row.from, columnFrom: column.from, row: r, column: c };
    return goAfter(view, tools, asked, () => structure.perform(action, target), options.follow);
  }
  const ops: Record<MenuAction, (source: string, t: Table) => Change[]> = {
    completeColumns: (_, t) => T.completeColumns(t),
    rowAbove: (_, t) => insertRow(t, Math.max(0, r - 1)),
    rowBelow: (_, t) => insertRow(t, r),
    colLeft: (_, t) => T.insertColumn(t, c),
    colRight: (_, t) => T.insertColumn(t, c + 1),
    deleteRow: (_, t) => T.deleteRow(t, r),
    deleteCol: (_, t) => T.deleteColumn(t, c),
    moveRowUp: (source, t) => T.moveRow(source, t, r, r - 1),
    moveRowDown: (source, t) => T.moveRow(source, t, r, r + 1),
    moveColLeft: (source, t) => T.moveWholeColumn(source, t, c, c - 1),
    moveColRight: (source, t) => T.moveWholeColumn(source, t, c, c + 1),
    toggleHeader: (source, t) => T.toggleHeader(source, t),
    deleteTable: (_, t) => T.deleteTable(t),
    alignLeft: (_, t) => T.setAlign(t, c, "left"),
    alignCenter: (_, t) => T.setAlign(t, c, "center"),
    alignRight: (_, t) => T.setAlign(t, c, "right"),
  };
  const next = {
    moveRowUp: [r - 1, c],
    moveRowDown: [r + 1, c],
    moveColLeft: [r, c - 1],
    moveColRight: [r, c + 1],
    toggleHeader: [hasHeader(t) ? r + 1 : Math.max(0, r - 1), c],
    rowAbove: [r === 0 ? 1 : r, c],
    rowBelow: [r + 1, c],
    colLeft: [r, c],
    colRight: [r, c + 1],
    deleteRow: [Math.max(1, r - 1), c],
    deleteCol: [r, Math.max(0, c - 1)],
  } as Record<string, [number, number]>;
  // One step, together with the formulas that name these rows or columns.
  const step = T.stepOf(t, action, r, c);
  const formulas = (step && host?.formulas?.move(t, step)) ?? [];
  const { cells, structure } = T.planCells(findTables, view.state.doc.toString(), t, formulas, ops[action]);
  if (!dispatchChanges(view, [...cells, ...structure], "whole") || options.follow === false) return;
  if (action === "deleteTable") {
    choices.delete(view);
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(t.from, view.state.doc.length) } });
    return;
  }
  const target = next[action] ?? [r, c];
  const wrap = findWrap(view, index);
  // A modal sheet makes the grid inert. The choice still follows, and the focus returns when the sheet closes.
  if (wrap) choose(view, wrap, { r: target[0]!, c: target[1]! });
};

/** Another number of rows or columns: what is new comes from a table of that shape, and everything else stays where it is. */
export const reshapeTable = (table: HTMLTableElement, next: HTMLTableElement) => {
  const [body, fresh] = [table.tBodies[0]!, next.tBodies[0]!];
  if (table.rows[0]?.cells.length !== next.rows[0]?.cells.length && table.dataset.sized) {
    // Another number of columns finds its widths anew.
    table.querySelector("colgroup")?.remove();
    table.removeAttribute("style");
    delete table.dataset.sized;
  }
  const rowsOf = (part: Element) => part.querySelectorAll<HTMLTableRowElement>(":scope > tr");
  const rowOf = (part: Element, r?: string) => part.querySelector<HTMLTableRowElement>(`:scope > tr[data-r="${r}"]`);
  for (const row of rowsOf(body)) if (!rowOf(fresh, row.dataset.r)) row.remove();
  rowsOf(fresh).forEach((row, at) => {
    const old = rowOf(body, row.dataset.r);
    if (!old) return body.insertBefore(row, body.children[at] ?? null);
    while (old.cells.length > row.cells.length) old.lastElementChild!.remove();
    [...row.cells].forEach((cell, c) => {
      const same = old.cells[c];
      if (!same) return old.append(cell);
      // Only the first row has the handles of the columns.
      const [grip, wanted] = [same.querySelector(".k2b-ste-columnMenu"), cell.querySelector(".k2b-ste-columnMenu")];
      if (!wanted) grip?.remove();
      else if (!grip) same.append(wanted);
    });
  });
  // What is new has to learn whether it can be written in.
  table.removeAttribute("aria-readonly");
};

/** Menus that wait until the right button goes up. */
const releases = new WeakMap<EditorView, AbortController>();
/**
 * WebKit fires contextmenu on right-button down. Opening a native popover then lets that same press dismiss it on release.
 * Chrome fires after up.
 */
export const afterRelease = (view: EditorView, { button, buttons }: MouseEvent, menu: () => void) => {
  releases.get(view)?.abort();
  if (button !== 2 || !(buttons & 2)) return menu();
  const pending = new AbortController();
  const { signal } = pending;
  releases.set(view, pending);
  const document = view.dom.ownerDocument;
  document.addEventListener(
    "mouseup",
    (release) => {
      if (release.button !== 2) return;
      pending.abort();
      menu();
    },
    { signal },
  );
  document.addEventListener("pointercancel", () => pending.abort(), { signal });
  document.defaultView?.addEventListener("blur", () => pending.abort(), { signal });
};

/** The place in the source of a cell that is drawn at this point. */
export const offsetAt = (cell: HTMLElement, source: string, x: number, y: number): number => {
  const document = cell.ownerDocument;
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const [node, offset] = caret ? [caret.offsetNode, caret.offset] : [range?.startContainer, range?.startOffset ?? 0];
  // The result of a formula has no place in its source.
  if (!node || !cell.contains(node) || source.startsWith("=")) return source.length;
  const before = document.createRange();
  before.selectNodeContents(cell);
  before.setEnd(node, offset);
  // The signs of the source are not drawn, so its letters are found one after another.
  let at = 0;
  for (const letter of before.toString()) {
    const next = source.indexOf(letter, at);
    if (next < 0) return source.length;
    at = next + letter.length;
  }
  return at;
};

/** Cells one paste may write; larger blocks are refused visibly instead of running thousands of transactions. */
const MAX_PASTE_CELLS = 2000;

/** `raw`: the cells hold source, as the table's own copy does, not the text a person reads. */
const pasteGrid = (view: EditorView, tools: TableTools, wrap: HTMLElement, at: Spot, grid: string[][], raw = false) => {
  const { cellChanges, cellDisplayMap, ChangeSet, choose, currentTable, findTables, tableHost, Text } = tools;
  const host = view.state.facet(tableHost);
  const cellCount = grid.reduce((n, row) => n + row.length, 0);
  if (view.state.readOnly) return;
  if (cellCount > (host?.maxPasteCells ?? MAX_PASTE_CELLS)) {
    host?.onError("pasteTooLarge");
    wrap.dispatchEvent(new CustomEvent("k2b-ste-paste-too-large", { bubbles: true, detail: { cells: cellCount, max: MAX_PASTE_CELLS } }));
    return;
  }
  const initial = currentTable(view, wrap);
  if (!initial) return;
  // One transaction gives paste a single undo step and avoids a partial paste.
  const before = view.state.sliceDoc(initial.from, initial.to);
  let text = before;
  let composed = ChangeSet.empty(text.length);
  let t = findTables(text)[0]!;
  const apply = (changes: Change[]) => {
    const set = ChangeSet.of(
      changes.map((change) => ({ ...change, insert: Text.of(change.insert.split("\n")) })),
      text.length,
    );
    text = set.apply(Text.of(text.split("\n"))).toString();
    composed = composed.compose(set);
    t = findTables(text)[0]!;
  };
  const columns = at.c + Math.max(...grid.map((row) => row.length));
  const wider = columns > initial.columns;
  while (t.columns < columns) apply(T.insertColumn(t, t.columns));
  const missing = at.r + grid.length - rowCount(t);
  if (missing > 0) apply(insertRow(t, rowCount(t) - 1).map((change) => ({ ...change, insert: change.insert.repeat(missing) })));
  if (grid.some((row, i) => gridLine(t, at.r + i)!.cells.length < at.c + row.length)) apply(T.completeColumns(t));
  // A cell whose text still waits takes the value there, so the older text does not come back over it.
  const waiting = wider ? undefined : tools.waits.get(view);
  const index = tools.tablesIn(view.state).indexOf(initial);
  apply(
    grid.flatMap((row, i) =>
      row.flatMap((value, j) => {
        const text = raw ? cellDisplayMap(value).text : value;
        const held = waiting?.write({ table: index, r: at.r + i, c: at.c + j }, text);
        return held ? [] : T.writeCell(cellChanges, t, at.r + i, at.c + j, text);
      }),
    ),
  );
  if (wider && host?.structure) {
    // Only the host adds columns to a table that others write in.
    const { available, replaceSource } = host.structure;
    if (!replaceSource || !available()) return host.onError("structureUnavailable");
    const [header] = initial.lines;
    const target = { tableFrom: initial.from, rowFrom: header!.from, columnFrom: header!.cells[0]!.from, row: 0, column: 0 };
    // It writes the whole table anew, so letters wait until then, and every cell is found again in that text.
    const asked = ask(view, tools, keepWaiting(view, tools, text));
    return goAfter(view, tools, asked, () => replaceSource(target, before, text, { row: at.r, column: at.c }));
  }
  const changes: Change[] = [];
  composed.iterChanges((from, to, _newFrom, _newTo, insert) =>
    changes.push({ from: initial.from + from, to: initial.from + to, insert: insert.toString() }),
  );
  sendCells(view, tools, initial, changes);
  choose(view, wrap, at, { r: at.r + grid.length - 1, c: columns - 1 });
};

/** The cells that a table copied. Any page can write this type, so everything else counts as no cells. */
const copiedCells = (json: string): string[][] | null => {
  try {
    const grid: unknown = JSON.parse(json);
    const row = (cells: unknown): cells is string[] =>
      Array.isArray(cells) && cells.length > 0 && cells.every((cell) => typeof cell === "string" && !/[\r\n]/.test(cell));
    return Array.isArray(grid) && grid.length > 0 && grid.every(row) ? grid : null;
  } catch {
    return null;
  }
};

/** A paste into the chosen or open cell. */
export const pasteCells = (view: EditorView, tools: TableTools, wrap: HTMLElement, event: ClipboardEvent) => {
  const { areaOf, choices, findTables, finish, tableHost } = tools;
  const data = event.clipboardData;
  const choice = choices.get(view);
  if (view.state.readOnly || !data) return;
  // The cell is gone, and its field only takes text.
  if (!choice) return void document.execCommand("insertText", false, data.getData("text/plain"));
  const host = view.state.facet(tableHost);
  const clipboard = inspectClipboard(
    data,
    { maxLength: host?.maxLength ?? Infinity, maxPasteCells: host?.maxPasteCells ?? MAX_PASTE_CELLS },
    findTables,
  );
  if ("error" in clipboard) return host?.onError(clipboard.error);
  const { html, text, images, files } = clipboard;
  if (images) host?.onDroppedImages?.(images, files);
  const copied = copiedCells(data.getData(CELLS));
  const grid = copied ?? (html ? htmlTableGrid(html) : null) ?? T.parseTsv(text);
  const inline = ((html && convertHtml(html, false)?.markdown) || text).replace(/\s*\r?\n\s*/g, " ");
  const { r0, r1, c0, c1 } = areaOf(choice);
  if (choice.edit && !(grid && (grid.length > 1 || grid[0]!.length > 1))) document.execCommand("insertText", false, inline);
  else if (grid && (grid.length > 1 || grid[0]!.length > 1)) {
    finish(view);
    pasteGrid(view, tools, wrap, { r: r0, c: c0 }, grid, !!copied);
  } else if (copied || inline) {
    // One value fills every chosen cell.
    const value = copied?.[0]?.[0] ?? inline;
    pasteGrid(
      view,
      tools,
      wrap,
      { r: r0, c: c0 },
      Array.from({ length: r1 - r0 + 1 }, () => Array.from({ length: c1 - c0 + 1 }, () => value)),
      !!copied,
    );
  }
};

/** First `<table>` of pasted HTML as a grid (Excel, Sheets, Word, web pages). */
const htmlTableGrid = (html: string): string[][] | null => {
  const doc = parseClipboardHtml(html);
  const table = doc.querySelector("table");
  if (!table) return null;
  const rows = [...table.querySelectorAll("tr")].map((tr) =>
    [...tr.querySelectorAll("th,td")].map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim()),
  );
  return rows.filter((row) => row.length).length ? rows.filter((row) => row.length) : null;
};

/**
 * Formats the selection in the open cell, or everything in the chosen ones, instead of the hidden caret of the text.
 * `before`: what the field held when the person asked for it. What they typed since then gets the format.
 */
export const formatCells = (
  view: EditorView,
  tools: TableTools,
  wrap: HTMLElement,
  name: InlineFormat,
  before: { text: string; caret: [number, number] },
): void => {
  const {
    areaOf,
    cellAtPos,
    cellChanges,
    cellDisplayMap,
    cellOf,
    ChangeSet,
    choices,
    dispatchChanges,
    EditorSelection,
    EditorState,
    fieldOf,
  } = tools;
  const { findTables, formatLabels, formatMarker, inlineFormat, open, queueSelection, selectionOffsets, show, sources } = tools;
  const { sync, tableHost, tableOf, textOf, titleOf, write } = tools;
  const source = sources.get(wrap);
  if (source?.element.contains(view.dom.ownerDocument.activeElement)) {
    if (!view.state.readOnly && !source.editor.state.readOnly) source.editor.dispatch(inlineFormat(source.editor.state, name));
    return;
  }
  const choice = choices.get(view);
  const table = tableOf(view);
  if (!choice || !table || view.state.readOnly) return;
  const { edit } = choice;
  const field = fieldOf(wrap);
  // Half a word is not in the note yet.
  if (choice.composing === true)
    return field.addEventListener("compositionend", () => formatCells(view, tools, wrap, name, before), { once: true });
  if (edit && field.ownerDocument.activeElement === field) edit.caret = selectionOffsets(field);
  const text = textOf(field);
  /** The letters typed since then, and the caret in them. */
  let typed: { from: number; to: number; caret: [number, number] } | undefined;
  if (edit && text !== before.text) {
    const from = Math.min(...before.caret);
    const rest = before.text.slice(Math.max(...before.caret));
    const to = text.length - rest.length;
    if (to < from || text.slice(0, from) !== before.text.slice(0, from) || text.slice(to) !== rest)
      return view.state.facet(tableHost)?.onError("structureFailed");
    typed = { from, to, caret: edit.caret };
  }
  let doc = view.state.doc;
  let first = ChangeSet.empty(doc.length);
  const ranges: ReturnType<typeof EditorSelection.range>[] = [];
  if (edit && edit.from !== null) {
    const { offsets } = cellDisplayMap(edit.base);
    const position = (offset: number) => edit.from! + (offsets[offset] ?? edit.base.length);
    const [anchor, head] = typed ? [typed.from, typed.to] : edit.caret;
    ranges.push(EditorSelection.range(position(anchor), position(head)));
    if (typed) typed.caret = [position(typed.caret[0]) - position(anchor), position(typed.caret[1]) - position(anchor)];
  } else {
    const { r0, r1, c0, c1 } = areaOf(choice);
    const one = r0 === r1 && c0 === c1;
    let t = table;
    if (one && !cellOf(t, choice.a)) {
      // A short row gets its cell together with the format.
      first = view.state.changes(T.writeCell(cellChanges, t, r0, c0, ""));
      doc = first.apply(doc);
      t = findTables(doc.toString()).find(({ from }) => from === table.from)!;
    }
    const marker = formatMarker(name);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        // A format goes around text in the note. One that still waits is not there yet.
        if (tools.waits.get(view)?.typed({ table: choice.table, r, c }) !== undefined)
          return view.state.facet(tableHost)?.onError("structureUnavailable");
        const cell = cellOf(t, { r, c });
        if (!cell || (!cell.text && !one)) continue;
        // A cell that has the format already loses it.
        const inside = marker && cell.text.length > 2 * marker.length && cell.text.startsWith(marker) && cell.text.endsWith(marker);
        const by = inside ? marker.length : 0;
        ranges.push(EditorSelection.range(cell.from + by, cell.to - by));
      }
  }
  if (!ranges.length) return;
  const base = EditorState.create({
    doc,
    selection: EditorSelection.create(ranges),
    extensions: [EditorState.allowMultipleSelections.of(true), formatLabels.of(view.state.facet(formatLabels))],
  });
  const formatted = base.update(inlineFormat(base, name));
  const changes: Change[] = [];
  first.compose(formatted.changes).iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert: insert.toString() }));
  // An empty cell and a link need more typing, so the cell opens for it.
  if (!edit && ranges.length === 1 && (ranges[0]!.empty || name === "link")) open(view, wrap);
  const now = choice.edit;
  const { main } = formatted.newSelection;
  // The person goes on typing where they are; the address of a link is the next thing to type anyway.
  const inside = (at: number) => Math.max(main.from, Math.min(main.from + at, main.to));
  const [anchor, head]: [number, number] =
    typed && name !== "link" ? [inside(typed.caret[0]), inside(typed.caret[1])] : [main.anchor, main.head];
  if (!now) {
    sendCells(view, tools, table, changes);
    show(view, wrap);
    return;
  }
  now.title ??= choice.a.r === 0 ? { title: titleOf(table, choice.a.c), start: table, shown: new Set() } : undefined;
  if (!now.wrote) now.closeUndo = view.state.facet(tableHost)?.groupUndo?.();
  if (!dispatchChanges(view, changes, "whole", { anchor, head })) return;
  now.wrote = true;
  const hit = cellAtPos(view.state, head);
  if (!hit) return;
  now.title?.shown.add(titleOf(hit.table, hit.c));
  sync(view, now, hit.cell.from, hit.cell.to);
  show(view, wrap);
  fieldOf(wrap).focus({ preventScroll: true });
  write(fieldOf(wrap), now, { anchor, head });
  queueSelection(view);
};
