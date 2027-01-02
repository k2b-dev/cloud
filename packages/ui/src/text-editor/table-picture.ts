/**
 * Actions on rows and columns that the server has not confirmed yet. The table shows their result at once. The note changes
 * only with the answer of the server, so until then the result is a picture that stands in the place of the table: what a
 * person types into it waits here, and goes into the note in the same order as everything else they did.
 */
import type { Text } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { MenuAction, TableActionRefusal, TableTools, Waiting } from "./table";
import { type Change, gridLine, type Line, rowCount, type Table, width } from "./table-lines";
import { followCell, followNote, hunkOf, keepLast, sendCells } from "./table-moves";
import { actionAllowed, applyChanges, stepOf, writeCell } from "./table-ops";
import { cellAfter, planAction } from "./table-plan";

/** A row or a column keeps its number wherever it goes, and a new one has one before the note has it. */
type Id = number;
type Names = { rows: Id[]; cols: Id[] };
/** A table of the note, which row and column each of its own is, and what is drawn in its place. */
type Grid = Names & { index: number; drawn?: Names & { table: Table } };
/** The text of one table alone. */
type Shape = Names & { source: string };
/** `held`: what the cell showed when the person began. Both are Markdown. */
type Words = { row: Id; col: Id; held: string; text: string };
type Own = { grid: Grid; row: Id; col: Id /** The table before it, once it is in the note. */; before?: Shape };
/** `made`: the row or column that it adds. */
type Action = Own & { kind: "action"; action: MenuAction; made: Id };
type Typed = Own & { kind: "text"; cells: Words[] };
type Back = { kind: "undo" } | { kind: "redo" };
type Step = Action | Typed | Back;

type Queue = {
  /** False once everything is in the note. What can be tried again still follows its rows and columns. */
  active: boolean;
  grids: Grid[];
  /** Not in the note yet, in their order. Only the first one is on its way. */
  steps: Step[];
  /** In the note, and taken back from it, since the queue began. */
  done: (Action | Typed)[];
  undone: (Action | Typed)[];
  /** What the server works on now. */
  sent?: Step;
  running?: boolean;
  /** The host is asked for its own undo. */
  asks?: boolean;
  /** The note is written with the table as it has it. */
  bare?: boolean;
  due?: boolean;
  refused?: Action[];
  /** What waits until the note has everything. */
  free: (() => void)[];
};
const queues = new WeakMap<EditorView, Queue>();
const activeQueue = (view: EditorView) => {
  const queue = queues.get(view);
  return queue?.active ? queue : undefined;
};

let ids = 0;
const fresh = (count: number): Id[] => Array.from({ length: count }, () => ++ids);

type Scan = NonNullable<ReturnType<TableTools["scans"]["get"]>>;
/** The reading of each text with a picture, without it. */
const real = new WeakMap<Text, Scan>();
type Read = TableTools["tablesIn"];
/** The tables as the note has them. */
const noteTables =
  ({ scans, tablesIn }: TableTools): Read =>
  (state) => {
    const tables = tablesIn(state);
    return real.has(state.doc) ? real.get(state.doc)!.tables : (scans.get(state.doc)?.tables ?? tables);
  };
/** For everything that follows the note itself: no picture, and no choice, because that one stands in the picture. */
const withoutPicture = (view: EditorView, tools: TableTools): TableTools => {
  if (!activeQueue(view)) return tools;
  return { ...tools, tablesIn: noteTables(tools), choices: new WeakMap() };
};
const hide = (view: EditorView, { scans }: TableTools) => {
  const { doc } = view.state;
  const scan = real.get(doc);
  if (!scan) return;
  scans.set(doc, scan);
  real.delete(doc);
};

/** What a person wrote, together with what others wrote in the same cell meanwhile. */
const merge = ({ ChangeSet, Text }: TableTools, { held, text }: Words, now: string): string => {
  if (now === held || now === text) return text;
  const set = (next: string) => ChangeSet.of(hunkOf(held, next), held.length);
  const theirs = set(now);
  return set(text)
    .map(theirs)
    .apply(theirs.apply(Text.of([held])))
    .toString();
};

/** The same row or column as before the step, and a new number for a new one. */
const rename = ({ rows, cols }: Names, step: ReturnType<typeof stepOf>, made: Id): Names => {
  const next = { rows: [...rows], cols: [...cols] };
  if (!step || step.kind === "sort") return next;
  const line = step.axis === "row" ? next.rows : next.cols;
  if (step.kind === "insert") line.splice(step.at, 0, made);
  else if (step.kind === "remove") line.splice(step.at, 1);
  else line.splice(step.to, 0, ...line.splice(step.from, 1));
  return next;
};
const fit = (names: Id[], length: number) => Array.from({ length }, (_, at) => names[at] ?? -1 - at);

/** What a step makes of a table. It plans with the same functions as the server. */
const run = (view: EditorView, tools: TableTools, shape: Shape, step: Action | Typed): Shape => {
  const { cellChanges, cellDisplayMap, cellOf, findTables, tableHost } = tools;
  let [table] = findTables(shape.source);
  if (!table) return shape;
  if (step.kind === "action") {
    const [r, c] = [shape.rows.indexOf(step.row), shape.cols.indexOf(step.col)];
    if (!actionAllowed(table, r, c, step.action)) return shape;
    const changes = planAction(findTables, shape.source, table, step.action, r, c, view.state.facet(tableHost)?.formulas?.move);
    const source = applyChanges(shape.source, changes);
    const [next] = findTables(source);
    if (!changes.length || !next) return shape;
    const { rows, cols } = rename(shape, stepOf(table, step.action, r, c), step.made);
    return { source, rows: fit(rows, rowCount(next)), cols: fit(cols, width(next)) };
  }
  let { source } = shape;
  const write = (changes: Change[]) => {
    const next = applyChanges(source, changes);
    const [after] = findTables(next);
    // Some words end a table. The note shows that once they are in it.
    if (!after || rowCount(after) !== shape.rows.length) return;
    [source, table] = [next, after];
  };
  const missing: [r: number, c: number, text: string][] = [];
  const changes: Change[] = [];
  for (const words of step.cells) {
    const [r, c] = [shape.rows.indexOf(words.row), shape.cols.indexOf(words.col)];
    if (r < 0 || c < 0) continue;
    const cell = cellOf(table, { r, c });
    const insert = merge(tools, words, cell?.text ?? "");
    if (cell) changes.push({ from: cell.from, to: cell.to, insert });
    else missing.push([r, c, insert]);
  }
  write(changes);
  for (const [r, c, text] of missing) write(writeCell(cellChanges, table!, r, c, cellDisplayMap(text).text));
  return { ...shape, source };
};

/** What is left of the steps once those that were taken back are gone, and the table that they begin with. */
const leftOf = ({ done, steps, undone }: Queue) => {
  const stack = done.map((step) => ({ step, noted: true }));
  const back = undone.map((step) => ({ step, noted: false }));
  const before = new Map<Grid, Shape>();
  /** The steps of each undo and redo that is not in the note yet. */
  const turns = new Map<Step, Back[]>();
  for (const step of steps) {
    if (step.kind === "action" || step.kind === "text") {
      stack.push({ step, noted: false });
      back.length = 0;
      continue;
    }
    const [from, to] = step.kind === "undo" ? [stack, back] : [back, stack];
    const last = from.pop();
    if (!last) continue;
    to.push({ step: last.step, noted: false });
    turns.set(last.step, [...(turns.get(last.step) ?? []), step]);
    if (last.noted && last.step.before) before.set(last.step.grid, last.step.before);
  }
  return { before, left: stack.flatMap(({ step, noted }) => (noted ? [] : step)), turns };
};

/** The table of the picture. Its cells say where they stand in the note, and a new one stands at the end of the row before. */
const onNote = (note: Table, grid: Grid, { cols, rows }: Shape, table: Table): Table => {
  const lines = new Map(grid.rows.map((id, r) => [id, gridLine(note, r)]));
  const columns = new Map(grid.cols.map((id, c) => [id, c]));
  let end = note.lines[1]!.to;
  const place = (line: Line, own: Line | undefined): Line => {
    end = own?.to ?? end;
    const cells = line.cells.map(({ text }, c) => {
      const cell = own?.cells[columns.get(cols[c]!) ?? -1];
      return { from: cell?.from ?? end, to: cell?.to ?? end, text };
    });
    const { from, leadingPipe, pipes, trailingPipe } = own ?? { ...line, from: end, pipes: [] };
    return { ...line, from, to: end, pipes, leadingPipe, trailingPipe, cells };
  };
  return {
    ...table,
    from: note.from,
    to: note.to,
    lines: table.lines.map((line, at) => place(line, at === 1 ? note.lines[1] : lines.get(rows[at && at - 1]!))),
  };
};

const shapeIn = (view: EditorView, tools: TableTools, { cols, index, rows }: Grid): Shape | undefined => {
  const table = noteTables(tools)(view.state)[index];
  return table && { source: view.state.sliceDoc(table.from, table.to), rows, cols };
};
const gridAt = (view: EditorView, tools: TableTools, queue: Queue, index: number): Grid => {
  const known = queue.grids.find((grid) => grid.index === index);
  if (known) return known;
  const table = noteTables(tools)(view.state)[index]!;
  const grid: Grid = { index, rows: fresh(rowCount(table)), cols: fresh(width(table)) };
  queue.grids.push(grid);
  return grid;
};
type At = { row: Id; col: Id };
/** Which row and column this is in what the person sees. */
const nameOf = (grid: Grid, { r, c }: { r: number; c: number }): At => {
  const { cols, rows } = grid.drawn ?? grid;
  return { row: rows[r] ?? -1, col: cols[c] ?? -1 };
};
const spotOf = ({ cols, rows }: Names, { col, row }: At) => {
  const [r, c] = [rows.indexOf(row), cols.indexOf(col)];
  return r < 0 || c < 0 ? undefined : { r, c };
};

/** The cells that look the same in the next picture when they have the same text: no formula in the row, and no other side. */
const looksIn = (wrap: HTMLElement, table: Table) => {
  const rows = new Set<string | undefined>();
  for (const cell of wrap.querySelectorAll<HTMLElement>('.k2b-ste-cell[data-raw^="="]')) rows.add(cell.dataset.r);
  for (let r = 0; r < rowCount(table); r++) if (gridLine(table, r)?.cells.some(({ text }) => text.startsWith("="))) rows.add(String(r));
  return ({ dataset, parentElement }: HTMLElement) =>
    !rows.has(dataset.r) && parentElement!.style.textAlign === (table.align[Number(dataset.c)] ?? "left");
};

/** To freeze the widths of new columns lays out the whole table once more, so the person sees them first. */
const showFirst = (view: EditorView, { chosenWrap, show }: TableTools, wrap: HTMLElement) => {
  const table = wrap.querySelector("table");
  if (!table || table.dataset.fresh) return;
  table.dataset.fresh = "1";
  requestAnimationFrame(() =>
    setTimeout(() => {
      delete table.dataset.fresh;
      if (!table.dataset.sized && chosenWrap(view) === wrap) show(view, wrap);
    }),
  );
};

/** Draws the tables with all steps. The choice stays with its cell, unless the caller chooses another one anyway. */
const draw = (view: EditorView, tools: TableTools, queue: Queue, keeps = true) => {
  queue.due = false;
  const { cellDisplayMap, cellOf, choices, findTables, findWrap, inTable, lose, own, pictures, placeSelection, scans, show, tablesIn } =
    tools;
  const { renderedDocuments } = tools;
  const { tellCell, textOf } = tools;
  const choice = choices.get(view);
  const at = queue.grids.find((grid) => grid.index === choice?.table);
  const [a, b] = at ? [nameOf(at, choice!.a), nameOf(at, choice!.b)] : [];
  hide(view, tools);
  const note = tablesIn(view.state);
  const { before, left } = leftOf(queue);
  const tables = [...note];
  for (const grid of queue.grids) {
    const shape = shapeIn(view, tools, grid);
    const steps = left.filter((step) => step.grid === grid);
    grid.drawn = undefined;
    if (!shape || !(steps.length || before.has(grid))) continue;
    const next = steps.reduce((shape, step) => run(view, tools, shape, step), before.get(grid) ?? shape);
    const [table] = findTables(next.source);
    if (!table) continue;
    const picture = onNote(note[grid.index]!, grid, next, table);
    grid.drawn = { table: picture, rows: next.rows, cols: next.cols };
    tables[grid.index] = picture;
    const wrap = findWrap(view, grid.index);
    pictures.set(picture, wrap && renderedDocuments.get(wrap) === view.state.doc ? looksIn(wrap, picture) : () => false);
  }
  if (tables.some((table, index) => table !== note[index])) {
    const scan = scans.get(view.state.doc)!;
    real.set(view.state.doc, scan);
    scans.set(view.state.doc, { ...scan, tables });
  }
  const wraps = queue.grids.flatMap(({ index }) => findWrap(view, index) ?? []);
  const current = wraps.filter((wrap) => renderedDocuments.get(wrap) === view.state.doc);
  // The note is the same, but the result of a formula can be another one.
  for (const wrap of current) renderedDocuments.delete(wrap);
  for (const wrap of wraps) showFirst(view, tools, wrap);
  own(view, () => view.dispatch({ annotations: inTable.of(true) }));
  for (const wrap of current) renderedDocuments.set(wrap, view.state.doc);
  // The person is somewhere else already, and the event of it comes later.
  const active = view.dom.ownerDocument.activeElement;
  if (choice && active && active !== view.dom.ownerDocument.body && !active.matches(".k2b-ste-field")) choice.held = false;
  if (!keeps || !choice || !at || choices.get(view) !== choice) return;
  const [now, to] = [spotOf(at.drawn ?? at, a!), spotOf(at.drawn ?? at, b!)];
  const wrap = findWrap(view, at.index);
  if (!now) {
    const table = note[at.index];
    if (table) keepLast(view, { ...choice.a, from: table.from, to: table.to, gone: true });
    return lose(view, choice);
  }
  const same = now.r === choice.a.r && now.c === choice.a.c;
  [choice.a, choice.b] = [now, to ?? now];
  const { edit, field } = choice;
  // The cell shows something else, and the person has not written in it yet.
  const text = cellOf(tablesIn(view.state)[at.index], now)?.text ?? "";
  if (edit && field && !edit.wrote && choice.composing !== true && text !== edit.base && textOf(field) === cellDisplayMap(edit.base).text) {
    edit.base = text;
    field.textContent = cellDisplayMap(text).text;
    if (choice.held) placeSelection(field, ...edit.caret);
  }
  if (!wrap || !field?.dataset.state) return;
  show(view, wrap);
  if (choice.held && !same) tellCell(wrap, choice);
};
const redraw = (view: EditorView, tools: TableTools, queue: Queue) => {
  if (queue.due) return;
  queue.due = true;
  queueMicrotask(() => {
    if (queue.due && queue.active && view.dom.isConnected) draw(view, tools, queue);
  });
};

/** New numbers for the rows or columns of a change. `wanted`: how they stand after an own step, without what others did. */
const adopt = (found: (Id | undefined)[], wanted: Id[]) => {
  const free = wanted.filter((id) => !found.includes(id));
  return found.map((id, at) => {
    if (id !== undefined) return id;
    const next = free.sort((a, b) => Math.abs(wanted.indexOf(a) - at) - Math.abs(wanted.indexOf(b) - at)).shift();
    return next ?? ++ids;
  });
};

/** After every change of the note: each row and column keeps its number, and a step that the server confirmed is done. */
const followPicture = (update: ViewUpdate, tools: TableTools) => {
  const { view, changes, startState, state } = update;
  const queue = queues.get(view);
  if (!update.docChanged || !queue || !(queue.active || queue.refused)) return;
  const note = noteTables(tools);
  const bare = { ...tools, tablesIn: note };
  const [was, now] = [note(startState), note(state)];
  const choice = queue.active ? tools.choices.get(view) : undefined;
  let chosen = queue.grids.find(({ index }) => index === choice?.table);
  const table = choice && was[choice.table];
  if (choice && table && !chosen) {
    chosen = { index: choice.table, rows: fresh(rowCount(table)), cols: fresh(width(table)) };
    queue.grids.push(chosen);
  }
  const host = state.facet(tools.tableHost);
  const { sent } = queue;
  const sliceOf = (text: typeof state, table: Table) => text.sliceDoc(table.from, table.to);
  for (const grid of queue.grids) {
    const old = was[grid.index];
    if (!old) continue;
    const before: Shape = { source: sliceOf(startState, old), rows: grid.rows, cols: grid.cols };
    // What this change is if it answers the step that the server works on.
    const step = sent?.kind === "undo" ? queue.done.at(-1) : sent?.kind === "redo" ? queue.undone.at(-1) : sent;
    const answers = sent && step?.grid === grid && (step.kind === "action" || step.kind === "text");
    const expected = answers ? (sent.kind === "undo" && step.before ? step.before : run(view, tools, before, step)) : undefined;
    const index =
      was.length === now.length
        ? grid.index
        : now.findIndex(({ from }) => from === changes.mapPos(old.from, -1) || from === changes.mapPos(old.from, 1));
    const table = now[index];
    const exact = !!table && expected?.source === sliceOf(state, table);
    const told = sent?.kind === "action" ? host?.structure?.answering : host?.isUndoing;
    const landed = answers && expected && (told ? told() : exact && expected.source !== before.source);
    // The choice stands in what the person sees until it is drawn anew.
    if (queue.active) grid.drawn ??= { table: old, rows: grid.rows, cols: grid.cols };
    const from = grid.index;
    if (landed && exact) [grid.index, grid.rows, grid.cols] = [index, expected.rows, expected.cols];
    else {
      let anew = false;
      changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
        if (toA >= old.from && fromA <= old.to) anew ||= /[|\n]/.test(text.toString()) || /[|\n]/.test(startState.sliceDoc(fromA, toA));
      }, true);
      if (!anew && table && rowCount(table) === grid.rows.length && width(table) === grid.cols.length) grid.index = index;
      else {
        const places = { rows: new Map<number, Id>(), cols: new Map<number, Id>() };
        let found = -1;
        for (const [r, id] of grid.rows.entries()) {
          const place = followCell(update, bare, from, { r, c: 0 }) ?? followCell(update, bare, from, { r, c: grid.cols.length - 1 });
          if (!place) continue;
          found = place.table;
          if (!places.rows.has(place.r)) places.rows.set(place.r, id);
        }
        for (const [c, id] of grid.cols.entries()) {
          const place = followCell(update, bare, from, { r: 0, c });
          if (!place) continue;
          found = place.table;
          if (!places.cols.has(place.c)) places.cols.set(place.c, id);
        }
        const next = now[found];
        // Only the answer to the own step brings its row or column. Everything else that is new here is somebody else's.
        const known = landed ? expected : undefined;
        grid.index = found;
        grid.rows = next
          ? adopt(
              Array.from({ length: rowCount(next) }, (_, r) => places.rows.get(r)),
              known?.rows ?? [],
            )
          : [];
        grid.cols = next
          ? adopt(
              Array.from({ length: width(next) }, (_, c) => places.cols.get(c)),
              known?.cols ?? [],
            )
          : [];
      }
    }
    if (!landed) continue;
    queue.steps.splice(queue.steps.indexOf(sent), 1);
    queue.sent = undefined;
    if (sent.kind === "undo") queue.undone.push(...queue.done.splice(-1));
    else {
      if (sent.kind === "redo") queue.undone.pop();
      else queue.undone = [];
      step.before = before;
      queue.done.push(step);
    }
  }
  if (choice && chosen) choice.table = chosen.index;
  if (queue.active && !queue.bare) redraw(view, tools, queue);
};
/** Before the choice follows a change of the note, the letters on their way and the picture do. */
export const followLetters = (update: ViewUpdate, tools: TableTools) => {
  followNote(update, withoutPicture(update.view, tools));
  followPicture(update, tools);
};

/** How long an action waits for a connection before the person hears that it did not happen. */
const CONNECTS_MS = 3_000;
/** How long words wait for the answer to an action before those that the note has a cell for go on without it. */
const ANSWERS_MS = 10_000;
const LOOK_MS = 50;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An undo leads back to where the caret of the note stood before the words, and a picture moves no caret. */
const caretTo = (view: EditorView, { choices, own }: TableTools, anchor: number | undefined) => {
  if (choices.get(view)?.held && anchor !== undefined) own(view, () => view.dispatch({ selection: { anchor } }));
};

/** Writes words into the note as it is now. What has no cell there any more comes back to the person. */
const writeWords = (view: EditorView, tools: TableTools, queue: Queue, { cells, grid }: Typed) => {
  const { cellChanges, cellDisplayMap, cellOf, recover } = tools;
  const bare = withoutPicture(view, tools);
  const table = () => bare.tablesIn(view.state)[grid.index];
  const giveBack = ({ text }: Words) => recover(view, cellDisplayMap(text).text, "cellRemoved");
  queue.bare = true;
  hide(view, tools);
  const first = cells.map((words) => table() && spotOf(grid, words)).find(Boolean);
  if (first) caretTo(view, tools, cellOf(table(), first)?.to);
  const close = view.state.facet(tools.tableHost)?.groupUndo?.();
  const whole: { words: Words; change: Change }[] = [];
  const missing: Words[] = [];
  const send = (words: Words[], changes: Change[]) => {
    const now = table();
    const { doc } = view.state;
    // Without a change the cells hold these words already.
    if (now && changes.length && !view.state.readOnly) sendCells(view, bare, now, changes);
    if (changes.length && view.state.doc === doc) words.forEach(giveBack);
  };
  for (const words of cells) {
    const spot = table() && spotOf(grid, words);
    if (!spot) {
      giveBack(words);
      continue;
    }
    const cell = cellOf(table(), spot);
    if (!cell) missing.push(words);
    else {
      const { from, insert, to } = hunkOf(cell.text, merge(tools, words, cell.text));
      if (from < to || insert) whole.push({ words, change: { from: cell.from + from, to: cell.from + to, insert } });
    }
  }
  send(
    whole.map(({ words }) => words),
    whole.map(({ change }) => change),
  );
  for (const words of missing) {
    const { r, c } = spotOf(grid, words)!;
    send([words], writeCell(cellChanges, table()!, r, c, cellDisplayMap(merge(tools, words, "")).text));
  }
  close?.();
  queue.bare = false;
};

/** The words in the open cell, if they are not in the note. */
const openWords = (view: EditorView, tools: TableTools, queue: Queue): (Words & { grid: Grid }) | undefined => {
  const { cellChanges, cellOf, choices, tablesIn, textOf } = tools;
  const choice = choices.get(view);
  if (!choice?.field || !tablesIn(view.state)[choice.table]) return;
  const grid = gridAt(view, tools, queue, choice.table);
  const held = choice.edit?.base ?? cellOf(tablesIn(view.state)[choice.table], choice.a)?.text ?? "";
  const [change] = cellChanges(held, textOf(choice.field), 0);
  if (!change) return;
  return { grid, ...nameOf(grid, choice.a), held, text: (held.slice(0, change.from) + change.insert + held.slice(change.to)).trim() };
};

/**
 * Without an answer for a long time, or without a connection, words do not wait any longer if the note has their cell as it
 * was. There the device keeps them, others see them, and the server leads them to a cell that it moved meanwhile.
 */
const writeEarly = (view: EditorView, tools: TableTools, queue: Queue) => {
  if (view.state.readOnly || queue.steps.some(({ kind }) => kind === "undo" || kind === "redo")) return;
  const { cellOf, choices } = tools;
  const choice = choices.get(view);
  const open = choice?.composing === "waits" ? openWords(view, tools, queue) : undefined;
  let wrote = false;
  const write = (grid: Grid, cells: Words[]) => {
    const note = noteTables(tools)(view.state)[grid.index];
    const now = cells.filter((words) => {
      const spot = spotOf(grid, words);
      return spot && cellOf(note, spot)?.text === words.held;
    });
    if (!now.length) return now;
    wrote = true;
    const step: Typed = { kind: "text", grid, row: now[0]!.row, col: now[0]!.col, cells: now, before: shapeIn(view, tools, grid) };
    writeWords(view, tools, queue, step);
    queue.done.push(step);
    return now;
  };
  for (const step of [...queue.steps]) {
    if (step.kind !== "text") continue;
    const now = write(step.grid, step.cells);
    step.cells = step.cells.filter((words) => !now.includes(words));
    if (!step.cells.length) queue.steps.splice(queue.steps.indexOf(step), 1);
  }
  if (open && choice?.edit && write(open.grid, [open]).length) choice.edit.base = open.text;
  if (wrote) draw(view, tools, queue);
};

/** Chooses a cell of what the person sees, without taking the focus from somewhere else. */
const goTo = (view: EditorView, tools: TableTools, grid: Grid, at: At) => {
  const { choices, choose, findWrap, show } = tools;
  const spot = spotOf(grid.drawn ?? grid, at);
  const wrap = findWrap(view, grid.index);
  const choice = choices.get(view);
  if (!spot || !wrap || (choice?.table === grid.index && choice.a.r === spot.r && choice.a.c === spot.c)) return;
  if (!choice || choice.held) return choose(view, wrap, spot);
  Object.assign(choice, { table: grid.index, a: spot, b: spot });
  if (choice.field) show(view, wrap);
};

/**
 * The action did not happen. What was built on it goes as well, and the person gets back what they wrote there. Without
 * `refused` the server found nothing to change, and that needs no words.
 */
const takeBack = (view: EditorView, tools: TableTools, queue: Queue, step: Action, refused?: { error?: unknown }) => {
  const { cellDisplayMap, choices, recover, tableHost, textOf } = tools;
  const { left, turns } = leftOf(queue);
  const actions: Action[] = [];
  const made = new Set<Id>();
  const gone = new Set<Step>();
  const drop = (step: Step) => {
    gone.add(step);
    for (const turn of turns.get(step) ?? []) gone.add(turn);
  };
  for (const other of queue.steps) {
    if (other.kind === "undo" || other.kind === "redo") continue;
    if (other.kind === "action" && (other === step || made.has(other.row) || made.has(other.col))) {
      made.add(other.made);
      if (left.includes(other)) actions.push(other);
      drop(other);
    } else if (other.kind === "text") {
      const lost = other.cells.filter(({ col, row }) => made.has(row) || made.has(col));
      if (left.includes(other)) for (const { text } of lost) recover(view, cellDisplayMap(text).text);
      other.cells = other.cells.filter((words) => !lost.includes(words));
      if (!other.cells.length) drop(other);
    }
  }
  queue.steps = queue.steps.filter((step) => !gone.has(step));
  // The chosen cell was in the new row or column. The person goes on beside it.
  const choice = choices.get(view);
  const at = choice && nameOf(gridAt(view, tools, queue, choice.table), choice.a);
  const leaves = at && (made.has(at.row) || made.has(at.col));
  if (leaves) {
    if (choice.field && choice.composing) recover(view, textOf(choice.field));
    if (choice.field) choice.field.textContent = "";
    choice.composing = false;
    choice.edit = undefined;
    const beside = { row: made.has(at.row) ? step.row : at.row, col: made.has(at.col) ? step.col : at.col };
    const spot = spotOf(step.grid.drawn ?? step.grid, beside) ?? { r: 0, c: 0 };
    choice.a = choice.b = spot;
  }
  draw(view, tools, queue);
  if (leaves && choice.held) goTo(view, tools, step.grid, nameOf(step.grid, choice.a));
  // They took it back themselves already.
  if (!actions.length || !refused) return;
  const host = view.state.facet(tableHost);
  const error: Partial<TableActionRefusal> = refused.error instanceof Error ? refused.error : {};
  const { message, uncertain } = error;
  const retry = () => {
    if (!view.dom.isConnected || view.state.readOnly || queue.refused !== actions) return;
    queue.refused = undefined;
    tools.finish(view);
    begin(view, tools);
    queue.steps.push(...actions);
    draw(view, tools, queue, false);
    const last = actions.at(-1)!;
    const spot = spotOf(last.grid.drawn ?? last.grid, last);
    const wrap = tools.findWrap(view, last.grid.index);
    if (wrap && spot) tools.choose(view, wrap, spot);
    void pump(view, tools, queue);
  };
  queue.refused = uncertain ? undefined : actions;
  if (host?.onRefused)
    host.onRefused(
      actions.map(({ action }) => action),
      message,
      uncertain ? undefined : retry,
    );
  else host?.onError("structureFailed");
};

/** Waits until the server has everything from before and takes the next thing. False when there is no connection. */
const whenReady = async (view: EditorView, { tableHost }: TableTools) => {
  let since: number | undefined;
  for (;;) {
    const structure = view.state.facet(tableHost)?.structure;
    if (!structure || !view.dom.isConnected || view.state.readOnly) return false;
    if ((structure.ready ?? structure.available)()) return true;
    since = structure.available() ? undefined : (since ?? Date.now());
    if (since !== undefined && Date.now() - since > CONNECTS_MS) return false;
    await pause(LOOK_MS);
  }
};

/** Brings one step after the other into the note. */
const pump = async (view: EditorView, tools: TableTools, queue: Queue) => {
  const { tableHost } = tools;
  const isReady = () => {
    const structure = view.state.facet(tableHost)?.structure;
    return !!structure && !view.state.readOnly && (structure.ready ?? structure.available)();
  };
  if (queue.running) return;
  queue.running = true;
  while (queue.steps.length && view.dom.isConnected) {
    const step = queue.steps[0]!;
    if (step.kind === "text") {
      step.before = shapeIn(view, tools, step.grid);
      queue.steps.shift();
      writeWords(view, tools, queue, step);
      queue.done.push(step);
      queue.undone = [];
      draw(view, tools, queue);
      continue;
    }
    const host = view.state.facet(tableHost);
    const online = isReady() || (await whenReady(view, tools));
    if (!view.dom.isConnected) break;
    queue.sent = step;
    const watch = setInterval(() => {
      if (queue.sent === step && (!host?.structure?.available() || Date.now() - started > ANSWERS_MS)) writeEarly(view, tools, queue);
    }, CONNECTS_MS / 3);
    const started = Date.now();
    let refused: { error?: unknown } | undefined;
    try {
      if (step.kind !== "action") {
        // The host tells about a failure itself.
        if (!online) host?.onError("structureUnavailable");
        else {
          queue.asks = true;
          const answer = host?.[step.kind]();
          queue.asks = false;
          await answer;
        }
      } else if (!online) refused = {};
      else {
        const table = noteTables(tools)(view.state)[step.grid.index];
        const spot = spotOf(step.grid, step);
        if (!table || !spot || !actionAllowed(table, spot.r, spot.c, step.action)) refused = {};
        else {
          const { c, r } = spot;
          const columnFrom = table.lines[0]?.cells[Math.min(c, table.columns - 1)]!.from ?? table.from;
          const target = { tableFrom: table.from, rowFrom: gridLine(table, r)!.from, columnFrom, row: r, column: c };
          const resolve = await host!.structure!.perform(step.action, target);
          // Somebody else can have added one in the same place at the same moment. The server says which one it is.
          const at = queue.done.at(-1) === step ? resolve?.() : null;
          const names = /^row/.test(step.action) ? step.grid.rows : step.grid.cols;
          const index = /^row/.test(step.action) ? at?.row : at?.column;
          const made = names.indexOf(step.made);
          if (index !== undefined && made >= 0 && names[index] !== undefined) [names[made], names[index]] = [names[index], step.made];
        }
      }
    } catch (error) {
      queue.asks = false;
      if (step.kind === "action") refused = { error };
    } finally {
      clearInterval(watch);
    }
    queue.sent = undefined;
    if (!view.dom.isConnected) break;
    if (refused && step.kind === "action") {
      takeBack(view, tools, queue, step, refused);
      continue;
    }
    // Nothing had to change, so nothing came.
    if (queue.steps.includes(step) && step.kind === "action") {
      takeBack(view, tools, queue, step);
      continue;
    }
    queue.steps = queue.steps.filter((other) => other !== step);
    draw(view, tools, queue);
  }
  end(view, tools, queue);
};

/** Everything is in the note, or the editor is gone. From here on letters go into the note as they come. */
const end = (view: EditorView, tools: TableTools, queue: Queue) => {
  const { cellDisplayMap, cellOf, ChangeSet, choices, commit, recover, tablesIn, tableHost, textOf, waits } = tools;
  const choice = choices.get(view);
  queue.active = queue.running = false;
  waits.delete(view);
  if (!view.dom.isConnected) {
    for (const step of leftOf(queue).left)
      if (step.kind === "text") for (const { text } of step.cells) recover(view, cellDisplayMap(text).text);
    queue.steps = [];
    return;
  }
  hide(view, tools);
  for (const grid of queue.grids) grid.drawn = undefined;
  Object.assign(queue, { done: [], undone: [] });
  if (!queue.refused) queue.grids = [];
  if (choice) caretTo(view, tools, cellOf(tablesIn(view.state)[choice.table], choice.a)?.to);
  const { doc } = view.state;
  const { edit } = choice ?? {};
  if (choice && edit) {
    const cell = cellOf(tablesIn(view.state)[choice.table], choice.a);
    const now = cell?.text ?? "";
    const { from, insert, to } = hunkOf(edit.base, now);
    edit.from = cell?.from ?? null;
    edit.back = ChangeSet.empty(doc.length);
    // What others wrote in the cell since the field opened.
    const others = cell && (from < to || insert) ? { from: cell.from + from, to: cell.from + to, insert } : [];
    edit.desc = ChangeSet.of(others, doc.length - now.length + (cell ? edit.base.length : now.length)).desc;
    if (!cell) edit.base = "";
  }
  if (choice?.composing === "waits") {
    choice.composing = false;
    if (edit || (choice.field && textOf(choice.field))) commit(view);
  }
  tools.queueSelection(view);
  for (const run of queue.free.splice(0)) run();
  view.state.facet(tableHost)?.onWaiting?.(false);
};

const begin = (view: EditorView, tools: TableTools): Queue => {
  const known = queues.get(view);
  if (known?.active) return known;
  const queue: Queue = known ?? { active: true, grids: [], steps: [], done: [], undone: [], free: [] };
  queue.active = true;
  queue.refused = undefined;
  queues.set(view, queue);
  const push = (...steps: Step[]) => {
    queue.steps.push(...steps);
    redraw(view, tools, queue);
    void pump(view, tools, queue);
  };
  const write = (cells: (Words & { grid: Grid })[]) => {
    const [first] = cells;
    if (first) push({ kind: "text", grid: first.grid, row: first.row, col: first.col, cells });
  };
  const waiting: Waiting = {
    picture: true,
    leave: () => {
      const words = openWords(view, tools, queue);
      const { field } = tools.choices.get(view)!;
      if (field) field.textContent = "";
      if (words) write([words]);
    },
    follow: () => {},
    clear: () => fillCells(view, tools, () => ""),
    dictate: (text) => !!tools.choices.get(view)?.held && document.execCommand("insertText", false, text),
    turn: (kind) => {
      if (queue.asks) return false;
      if (openWords(view, tools, queue)) tools.finish(view);
      const { left } = leftOf(queue);
      const back = kind === "undo" ? (left.at(-1) ?? queue.done.at(-1)) : undefined;
      queue.steps.push({ kind });
      draw(view, tools, queue);
      if (back) goTo(view, tools, back.grid, back.kind === "text" ? back.cells[0]! : back);
      void pump(view, tools, queue);
      return true;
    },
  };
  tools.waits.set(view, waiting);
  view.state.facet(tools.tableHost)?.onWaiting?.(true);
  return queue;
};

/** Gives the chosen cells other texts, in Markdown, while actions wait. */
export const fillCells = (
  view: EditorView,
  tools: TableTools,
  textAt: (r: number, c: number) => string | undefined,
  to?: { r: number; c: number },
) => {
  const { areaOf, cellOf, choices, choose, findWrap, tableOf, waits } = tools;
  const queue = activeQueue(view);
  const choice = choices.get(view);
  const table = tableOf(view);
  if (!queue || !choice || !table || !waits.has(view)) return;
  const { a, b } = choice;
  const area = areaOf(choice);
  const { c0, r0 } = area;
  const { r: r1, c: c1 } = to ?? { r: area.r1, c: area.c1 };
  const grid = gridAt(view, tools, queue, choice.table);
  const cells: Words[] = [];
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const held = cellOf(table, { r, c })?.text ?? "";
      const text = textAt(r - r0, c - c0);
      if (text !== undefined && text !== held) cells.push({ ...nameOf(grid, { r, c }), held, text });
    }
  if (cells.length) {
    queue.steps.push({ kind: "text", grid, row: cells[0]!.row, col: cells[0]!.col, cells });
    draw(view, tools, queue);
    void pump(view, tools, queue);
  }
  const wrap = findWrap(view, grid.index);
  if (wrap) choose(view, wrap, to ? { r: r0, c: c0 } : a, to ?? b);
};

/** Shows an action at once and sends it to the server when its turn comes. */
export const showAction = (
  view: EditorView,
  tools: TableTools,
  index: number,
  at: { r: number; c: number },
  action: MenuAction,
  follow: boolean,
) => {
  const { choose, findWrap, tablesIn } = tools;
  const queue = begin(view, tools);
  const grid = gridAt(view, tools, queue, index);
  const next = cellAfter(tablesIn(view.state)[index]!, action, at.r, at.c);
  queue.steps.push({ kind: "action", grid, action, ...nameOf(grid, at), made: ++ids });
  draw(view, tools, queue, !follow);
  const wrap = findWrap(view, index);
  if (wrap && follow) choose(view, wrap, next);
  void pump(view, tools, queue);
};

/** Runs something that only the note itself can take, once it has everything. False when it has that now. */
export const afterPicture = (view: EditorView, run: () => void): boolean => {
  const queue = activeQueue(view);
  queue?.free.push(run);
  return !!queue;
};
/** Where this cell is later on, in the note; undefined when it is gone. */
export const followSpot = (view: EditorView, tools: TableTools, index: number, at: { r: number; c: number }) => {
  const queue = activeQueue(view)!;
  const grid = gridAt(view, tools, queue, index);
  const name = nameOf(grid, at);
  return () => {
    const spot = spotOf(grid, name);
    return spot && { table: grid.index, ...spot };
  };
};
