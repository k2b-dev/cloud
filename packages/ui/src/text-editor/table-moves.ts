/**
 * Rows and columns that move. The server writes them anew in their new place, so nothing in the old place leads to them:
 * a cell is found again by what stands beside it.
 */
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { Choice, Edit, Place, Spot, TableTools } from "./table";
import { escapeCell, gridLine, rowCount, type Table, width } from "./table-lines";

const textsOf = (table: Table) =>
  Array.from({ length: rowCount(table) }, (_, r) =>
    Array.from({ length: width(table) }, (_, c) => {
      const text = gridLine(table, r)?.cells[c]?.text ?? "";
      // A formula can take over new addresses in the same step.
      return text.startsWith("=") ? "=" : text;
    }),
  );
const nearest = (count: number, at: number, fits: (index: number) => boolean) =>
  Array.from({ length: count }, (_, index) => index)
    .filter(fits)
    .sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];

/** Where the cell stands after a change that somebody else made; null when it is gone. */
export const followCell = (
  { changes, state }: ViewUpdate,
  { cellAtPos, MapMode, tablesIn }: TableTools,
  old: Table,
  { r, c }: Spot,
  edit?: Edit,
): Place | null => {
  const line = gridLine(old, r);
  if (!line) return null;
  const tables = tablesIn(state);
  const alive = (pos: number | undefined) => (pos === undefined ? null : changes.mapPos(pos, 1, MapMode.TrackAfter));
  const start = (line: Table["lines"][number]) => line.pipes[0] ?? line.from;
  const begins = alive(start(line));
  const hit = begins === null ? null : (cellAtPos(state, begins + 1) ?? cellAtPos(state, begins));
  let at: Place | null = null;
  if (hit) {
    // The pipes beside a cell tell its column. A row without this cell yet asks the line below the titles.
    const own = line.cells[c] ? line : old.lines[1]!;
    const next = line.cells[c] ? gridLine(hit.table, hit.r)! : hit.table.lines[1]!;
    const place = (c: number) => (c < 0 ? null : { table: tables.indexOf(hit.table), r: hit.r, c });
    const lead = c + Number(own.leadingPipe);
    const column = (pipe: number, after: number) => {
      const index = next.pipes.indexOf(alive(own.pipes[pipe]) ?? -1);
      return place(index < 0 ? -1 : index - Number(next.leadingPipe) + after);
    };
    const [right, left] = [column(lead, 0), column(lead - 1, 1)];
    const texts = (table: Table, c: number) => table.lines.map((line) => line.cells[c]?.text).join("|");
    for (const same of [right, left]) if (same && texts(hit.table, same.c) === texts(old, c)) return same;
    // The last column can have no pipe behind it.
    at = own.pipes[lead] === undefined ? (left ?? place(own.pipes.length ? -1 : 0)) : right;
  }
  // A row that was there before is another one, also when it reads the same.
  const stayed = new Set(old.lines.map((line) => alive(start(line))));
  const was = textsOf(old);
  // The last letters of the cell itself may be missing in the text that moved.
  const same = (a: string[], b: string[], own: number) => {
    const skip = edit?.wrote && a.some((text, index) => index !== own && text);
    return a.every((text, index) => text === b[index] || (skip && index === own));
  };
  const column = (grid: string[][], c: number) => grid.map((row) => row[c]!);
  for (const [table, now] of tables.entries()) {
    if ((hit && hit.table !== now) || rowCount(old) !== rowCount(now) || width(old) !== width(now)) continue;
    const is = textsOf(now);
    const row = hit ? undefined : nearest(is.length, r, (at) => !stayed.has(start(gridLine(now, at)!)) && same(was[r]!, is[at]!, c));
    if (row !== undefined) return { table, r: row, c, moved: true };
    // Two columns that changed places.
    const to = nearest(width(now), c, (at) => same(column(was, c), column(is, at), r) && same(column(was, at), column(is, c), r));
    if (to !== undefined && to !== c) return { table, r: hit?.r ?? r, c: to, moved: true };
  }
  return at;
};

/**
 * Everything that the field knows about its cell goes along to the new place, also what Escape brings back, and so does the
 * caret of the note.
 */
export const moveEdit = (update: ViewUpdate, tools: TableTools, choice: Choice, at: Place) => {
  const { cellOf, ChangeSet, choices, commit, inTable, own, placeSelection, tablesIn, textOf } = tools;
  const { changes, startState, state, view } = update;
  const { edit } = choice;
  const cell = cellOf(tablesIn(state)[at.table], at);
  const before = cellOf(tablesIn(startState)[choice.table], choice.a);
  if (!cell || !before) return;
  if (!edit) {
    const { head } = startState.selection.main;
    if (head < before.from || head > before.to) return;
    return queueMicrotask(() => {
      if (choices.get(view) === choice && view.state.doc === state.doc) own(view, () => view.dispatch({ selection: { anchor: cell.to } }));
    });
  }
  if (edit.from === null) return;
  const from = edit.desc.mapPos(edit.from, -1),
    to = edit.desc.mapPos(edit.from + edit.base.length, 1);
  const source = startState.sliceDoc(from, to);
  const content = edit.back.apply(startState.doc).sliceString(edit.back.mapPos(from, -1), edit.back.mapPos(to, 1));
  // With the space that was just typed at its end, if the text that moved has it.
  const start = cell.from - (before.from - from);
  const whole = state.sliceDoc(start, start + source.length) === source;
  edit.from = whole ? start : cell.from;
  edit.base = whole ? source : cell.text;
  edit.desc = ChangeSet.empty(state.doc.length).desc;
  edit.back = ChangeSet.of(
    edit.wrote && content !== edit.base ? { from: edit.from, to: edit.from + edit.base.length, insert: content } : [],
    state.doc.length,
  );
  // The last letters were on their way while the server wrote the cell anew. They stand in the old place, and come along.
  const left: { from: number; to: number }[] = [];
  changes.iterGaps((posA, posB, length) => {
    const [a, b] = [Math.max(posA, from), Math.min(posA + length, to)];
    if (startState.sliceDoc(a, b).trim()) left.push({ from: a - posA + posB, to: b - posA + posB });
  });
  const field = choice.field!;
  const text = textOf(field);
  if (!left.length || choice.composing) return;
  const caret = edit.caret;
  queueMicrotask(() => {
    if (choices.get(view) !== choice || choice.edit !== edit || view.state.doc !== state.doc) return;
    const back = edit.back.map(ChangeSet.of(left, state.doc.length).desc);
    own(view, () => view.dispatch({ changes: left, annotations: inTable.of(true), userEvent: "input.type.compose" }));
    edit.back = back;
    field.textContent = text;
    placeSelection(field, ...caret);
    commit(view);
  });
};

/** How long after the last letter a person gets back what they typed. */
const REST_MS = 1_000;

/** A cell can go in the middle of a word. Its field takes the rest as well, until the person stops for a moment or leaves. */
export const keepRest = (view: EditorView, { homeless, placeSelection, recover, textOf }: TableTools, field: HTMLElement, text: string) => {
  const listening = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const end = () => {
    clearTimeout(timer);
    listening.abort();
    homeless.delete(field);
    const text = textOf(field);
    field.textContent = "";
    if (field.parentElement === view.dom) field.remove();
    recover(view, text);
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(end, REST_MS);
  };
  field.textContent = text;
  if (!field.isConnected) {
    // The table is gone as well. Out of sight, but still there for the letters that come.
    field.style.cssText = "height:1px;overflow:hidden";
    view.dom.append(field);
  }
  placeSelection(field, text.length);
  homeless.set(field, end);
  for (const name of ["input", "compositionend"]) field.addEventListener(name, wait, { signal: listening.signal });
  field.addEventListener("blur", end, { signal: listening.signal });
  wait();
};

/** How long what a person types may wait for the server. */
const WAITS_MS = 3_000;

/**
 * While the server moves a row or a column for this person, it writes the text that it knows. Letters typed meanwhile would
 * stay behind in the old place, so they wait in the field, or here when the person goes on to another cell.
 */
export const keepWaiting = (view: EditorView, tools: TableTools): (() => void) => {
  const { cellChanges, cellOf, choices, commit, follow, recover, setCellText, tablesIn, textOf, waits, writeCells } = tools;
  if (waits.has(view)) return () => {};
  let left: { at: Place; text: string }[] = [];
  let last = choices.get(view)?.field;
  const release = () => {
    clearTimeout(timer);
    if (!waits.delete(view)) return;
    const choice = choices.get(view);
    if (!view.dom.isConnected) {
      if (last) recover(view, textOf(last));
      return left.forEach(({ text }) => recover(view, text));
    }
    for (const { at, text } of left) {
      const table = tablesIn(view.state)[at.table]!;
      const cell = cellOf(table, at);
      writeCells(view, table, cell ? cellChanges(cell.text, text, cell.from) : setCellText(table, at.r, at.c, escapeCell(text)));
    }
    if (choice?.composing !== "waits") return;
    choice.composing = false;
    commit(view);
  };
  const timer = setTimeout(release, WAITS_MS);
  waits.set(view, {
    leave: () => {
      const { a, field, table } = choices.get(view)!;
      last = field;
      left.push({ at: { ...a, table }, text: textOf(field!) });
      field!.textContent = "";
    },
    follow: (update) => {
      left = left.flatMap(({ at, text }) => {
        const now = follow(update, at.table, at);
        if (!now) recover(view, text, "cellRemoved");
        return now ? { at: now, text } : [];
      });
    },
  });
  return release;
};
