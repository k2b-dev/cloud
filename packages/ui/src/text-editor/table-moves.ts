/**
 * Rows and columns that move. The server writes them anew in their new place, so nothing in the old place leads to them:
 * a cell is found again by what stands beside it.
 */
import type { ChangeDesc, ChangeSet, EditorState, Text } from "@codemirror/state";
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

/** A text without the letters that stand beside the cell they belong to. They can break the table, also between two changes. */
type Clear = { state: EditorState; without: ChangeSet; back: ChangeSet };
const cleared = new WeakMap<Text, Clear>();
/** The cells of a text whose last letters the server may not have yet. */
const unsent = new WeakMap<Text, Place[]>();
/** What a change does, with both texts cleared; `real` leads from the new one into the note. */
type Seen = { start: EditorState; state: EditorState; changes: ChangeSet; real?: ChangeDesc };
const seen = ({ changes, startState, state }: ViewUpdate): Seen => {
  const [before, after] = [cleared.get(startState.doc), cleared.get(state.doc)];
  const to = after ? changes.compose(after.without) : changes;
  return {
    start: before?.state ?? startState,
    state: after?.state ?? state,
    changes: before ? before.back.compose(to) : to,
    real: after?.back.desc,
  };
};
/** The server wrote the text at this place anew, or it is gone. */
const gone = ({ changes }: Seen, { MapMode }: TableTools, pos: number) => changes.mapPos(pos, 1, MapMode.TrackAfter) === null;

const beside = (line: Table["lines"][number], c: number) => {
  const lead = c + Number(line.leadingPipe);
  return [line.pipes[lead - 1], line.pipes[lead]].filter((pos) => pos !== undefined);
};

/** Where a cell stands after a change that somebody else made; null when it is gone. */
export const followCell = (update: ViewUpdate, tools: TableTools, index: number, spot: Spot): Place | null => {
  const { cellOf, tablesIn } = tools;
  const cells = unsent.get(update.startState.doc) ?? [];
  const loose = (r: number, c: number) => cells.some((cell) => cell.table === index && cell.r === r && cell.c === c);
  const follow = (seen: Seen): Place | null => {
    const old = tablesIn(seen.start)[index];
    const at = old ? findCell(seen, tools, old, spot, loose) : null;
    const line = old && gridLine(old, spot.r);
    const cell = line?.cells[spot.c];
    if (!at || at.moved || !cell) return at;
    // Who moves a column there and back at once leaves it in its place, but the server wrote it anew with a pipe beside it.
    const anew = beside(line, spot.c).some((pos) => gone(seen, tools, pos));
    return anew && cellOf(tablesIn(seen.state)[at.table], at)?.text !== cell.text ? { ...at, moved: true } : at;
  };
  return follow(seen(update)) ?? follow({ start: update.startState, state: update.state, changes: update.changes });
};

const findCell = (
  { changes, state }: Seen,
  { cellAtPos, MapMode, tablesIn }: TableTools,
  old: Table,
  { r, c }: Spot,
  loose: (r: number, c: number) => boolean,
): Place | null => {
  const line = gridLine(old, r);
  if (!line) return null;
  const tables = tablesIn(state);
  const alive = (pos: number | undefined) => (pos === undefined ? null : changes.mapPos(pos, 1, MapMode.TrackAfter));
  const start = (line: Table["lines"][number]) => line.pipes[0] ?? line.from;
  const begins = alive(start(line));
  const hit = begins === null ? null : (cellAtPos(state, begins + 1) ?? cellAtPos(state, begins));
  // The last letters of a cell may be missing in the text that moved.
  const same = (a: string[], b: string[], loose: (index: number) => boolean) => {
    const enough = a.some((text, index) => text && !loose(index));
    return a.every((text, index) => text === b[index] || (enough && loose(index)));
  };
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
    const texts = (table: Table, c: number) => table.lines.map((line) => line.cells[c]?.text ?? "");
    for (const beside of [right, left])
      if (beside && same(texts(old, c), texts(hit.table, beside.c), (at) => at !== 1 && loose(at && at - 1, c))) return beside;
    // The last column can have no pipe behind it.
    at = own.pipes[lead] === undefined ? (left ?? place(own.pipes.length ? -1 : 0)) : right;
  }
  // A row that was there before is another one, also when it reads the same.
  const stayed = new Set(old.lines.map((line) => alive(start(line))));
  const was = textsOf(old);
  const column = (grid: string[][], c: number) => grid.map((row) => row[c]!);
  for (const [table, now] of tables.entries()) {
    if ((hit && hit.table !== now) || rowCount(old) !== rowCount(now) || width(old) !== width(now)) continue;
    const is = textsOf(now);
    const row = hit
      ? undefined
      : nearest(is.length, r, (at) => !stayed.has(start(gridLine(now, at)!)) && same(was[r]!, is[at]!, (c) => loose(r, c)));
    if (row !== undefined) return { table, r: row, c, moved: true };
    // Two columns that changed places.
    const to = nearest(width(now), c, (at) => {
      const either = (r: number) => loose(r, c) || loose(r, at);
      return same(column(was, c), column(is, at), either) && same(column(was, at), column(is, c), either);
    });
    if (to !== undefined && (to !== c || !at)) return { table, r: hit?.r ?? r, c: to, moved: true };
  }
  return at;
};

/**
 * Everything that the field knows about its cell goes along to the new place, also what Escape brings back, and so does the
 * caret of the note. False when the cell is not there: then it counts as gone, and the person gets the text back.
 */
export const moveEdit = (update: ViewUpdate, tools: TableTools, choice: Choice, at: Place): boolean => {
  const { cellOf, choices, own, tableOf } = tools;
  const { startState, view } = update;
  if (choice.edit) return moveText(update, tools, choice.edit, { ...choice.a, table: choice.table }, at);
  const before = cellOf(tools.tablesIn(startState)[choice.table], choice.a);
  const { head } = startState.selection.main;
  if (!before || head < before.from || head > before.to) return true;
  queueMicrotask(() => {
    const cell = choices.get(view) === choice && !choice.edit && cellOf(tableOf(view), choice.a);
    if (cell) own(view, () => view.dispatch({ selection: { anchor: cell.to } }));
  });
  return true;
};

/** Letters that were on their way while the server wrote their cell anew. They stand in the old place, and come along. */
export type Owed = {
  /** The cell as the server wrote it, and the letters elsewhere. */
  cell: Range;
  left: Range[];
  /** All that the person sees in the cell, and what Escape brings back. */
  source: string;
  content: string;
  /** What the other cells of the row held. The server can take letters on their way into one of them. */
  row: string[];
  /** In the text before the change that is just followed. */
  before?: { changes: ChangeSet; cell: Range; left: Range[] };
};
type Range = { from: number; to: number };

/** Where the letters of an open cell stand, or of one that the person left just now. The cell itself comes first. */
const lettersOf = ({ base, desc, from, owed }: Edit, { changes }: ViewUpdate): Range[] => {
  if (owed) {
    const { cell, left } = owed.before?.changes === changes ? owed.before : owed;
    return [cell, ...left];
  }
  return from === null ? [] : [{ from: desc.mapPos(from, -1), to: desc.mapPos(from + base.length, 1) }];
};

/** What a change left of these letters, in its new text. */
const survivors = (changes: ChangeSet, ranges: Range[]) => {
  const left: Range[] = [];
  changes.iterGaps((posA, posB, length) => {
    for (const range of ranges) {
      const [from, to] = [Math.max(posA, range.from), Math.min(posA + length, range.to)];
      if (from < to) left.push({ from: from - posA + posB, to: to - posA + posB });
    }
  });
  return left;
};

const moveText = (update: ViewUpdate, tools: TableTools, edit: Edit, was: Place, at: Place): boolean => {
  const { cellOf, ChangeSet, tablesIn } = tools;
  const { startState, state, view } = update;
  const { start: clear, state: after, real } = seen(update);
  const table = tablesIn(after)[at.table];
  const found = cellOf(table, at);
  const before = cellOf(tablesIn(clear)[was.table], was);
  const old = lettersOf(edit, update);
  if (!old[0]) {
    // The field has all of it, and the note nothing yet.
    edit.back = ChangeSet.empty(state.doc.length);
    edit.desc = edit.back.desc;
    return true;
  }
  if (!table || !found || !before) return false;
  const place = (pos: number, side: number) => real?.mapPos(pos, side) ?? pos;
  // Beside the letters that are not its own yet; around them if it is empty.
  const places = [place(found.from, 1), place(found.to, -1)];
  const cell = { text: found.text, from: Math.min(...places), to: Math.max(...places) };
  const { owed } = edit;
  const { from, to } = old[0];
  const source = owed?.source ?? startState.sliceDoc(from, to);
  const content = owed?.content ?? edit.back.apply(startState.doc).sliceString(edit.back.mapPos(from, -1), edit.back.mapPos(to, 1));
  const left = survivors(update.changes, old);
  const line = gridLine(table, at.r)!;
  const row = owed?.row.slice() ?? line.cells.map(({ text }) => text);
  if (owed && at.r === was.r && at.c !== was.c) {
    // The other column brings the text of its cell, and the letters that the server had meanwhile are none of it.
    row.splice(at.c, 0, ...row.splice(was.c, 1));
    const other = line.cells[was.c];
    const text = row[was.c]!;
    const start = other ? other.text.indexOf(text) : -1;
    if (other && start >= 0) {
      const ends = [
        { from: 0, to: start },
        { from: start + text.length, to: other.text.length },
      ];
      for (const { from, to } of ends) {
        const letters = other.text.slice(from, to).trim();
        if (letters && source.includes(letters)) left.push({ from: place(other.from + from, 1), to: place(other.from + to, -1) });
      }
    }
  }
  // With the space that was just typed at its end, if the text that moved has it.
  const start = cell.from - (owed || clear !== startState ? 0 : before.from - from);
  const whole = state.sliceDoc(start, start + source.length) === source;
  edit.owed = undefined;
  if (!left.length && (whole || !owed)) {
    edit.from = whole ? start : cell.from;
    edit.base = whole ? source : cell.text;
  } else {
    edit.owed = { cell: { from: cell.from, to: cell.to }, left, source, content, row };
    edit.from = cell.from;
    edit.base = source;
    queueMicrotask(() => bringLetters(view, tools, edit));
  }
  edit.desc = ChangeSet.empty(state.doc.length).desc;
  edit.back = ChangeSet.of(
    !edit.owed && edit.wrote && content !== edit.base ? { from: edit.from, to: edit.from + edit.base.length, insert: content } : [],
    state.doc.length,
  );
  return true;
};

/** Writes all the letters in the cell, and takes them away where they were left. */
const bringLetters = (view: EditorView, tools: TableTools, edit: Edit) => {
  const { cellDisplayMap, ChangeSet, choices, fieldOf, findWrap, inTable, own, placeSelection, queueSelection } = tools;
  const { recover, show, sync } = tools;
  const { owed } = edit;
  const choice = choices.get(view);
  const active = choice?.edit === edit;
  // The cell is gone by now, and its field has the text.
  if (!owed || !(active || leftCells.get(view)?.some((left) => left.edit === edit))) return;
  edit.owed = undefined;
  const { source, content } = owed;
  if (view.state.readOnly || !view.dom.isConnected) return recover(view, cellDisplayMap(source).text);
  const { doc } = view.state;
  let { from, to } = owed.cell;
  const rest = owed.left.filter((range) => {
    if (range.to < from || range.from > to) return true;
    from = Math.min(from, range.from);
    to = Math.max(to, range.to);
    return false;
  });
  const [lead, trail] = [doc.sliceString(from - 1, from), doc.sliceString(to, to + 1)].map((beside) => (beside === "|" ? " " : ""));
  const insert = `${lead}${source}${trail}`;
  const done = !rest.length && doc.sliceString(from, to) === insert;
  const changes = ChangeSet.of(done ? [] : [...rest, { from, to, insert }], doc.length);
  if (!done) own(view, () => view.dispatch({ changes, annotations: inTable.of(true), userEvent: "input.type.compose" }));
  const start = changes.mapPos(from, -1) + lead!.length;
  sync(view, edit, start, start + source.length);
  edit.back = ChangeSet.of(content === source ? [] : { from: start, to: start + source.length, insert: content }, view.state.doc.length);
  // The letters in between can have made the table look broken for a moment.
  const wrap = choice && findWrap(view, choice.table);
  if (!wrap || !choice.field?.dataset.state) return;
  // CodeMirror can have drawn it anew, with another field.
  const field = fieldOf(wrap);
  if (active && !choice.composing) field.textContent = cellDisplayMap(source).text;
  show(view, wrap);
  const [anchor, head] = choice.edit?.caret ?? [0, 0];
  if (choice.held && !choice.composing) placeSelection(field, anchor, head);
  if (active) queueSelection(view);
};

/** How long the last letters of a cell that the person left can be on their way. */
const SENT_MS = 3_000;
type LeftCell = { edit: Edit; at: Place; until: number };
const leftCells = new WeakMap<EditorView, LeftCell[]>();
export const leaveCell = (view: EditorView, edit: Edit, at: Place) => {
  leftCells.set(view, [...(leftCells.get(view) ?? []), { edit, at, until: Date.now() + SENT_MS }]);
};

/** Before the choice follows a change: the letters on their way do, also those of a cell that the person left just now. */
export const followLetters = (update: ViewUpdate, tools: TableTools) => {
  const { cellDisplayMap, ChangeSet, choices, recover, tablesIn, writing } = tools;
  const { changes, startState, state, view } = update;
  const mine = writing.has(view);
  const choice = choices.get(view);
  const cells = leftCells.get(view) ?? [];
  const before = seen(update);
  const open = choice?.edit?.wrote ? [{ edit: choice.edit, at: { ...choice.a, table: choice.table } }] : [];
  const all = [...open, ...cells];
  unsent.set(
    startState.doc,
    all.map(({ at }) => at),
  );
  const left = all.flatMap(({ edit, at }) => {
    const table = tablesIn(before.start)[at.table];
    const line = table && gridLine(table, at.r);
    const anew = !mine && line && [line.pipes[0] ?? line.from, ...beside(line, at.c)].some((pos) => gone(before, tools, pos));
    return survivors(changes, anew ? lettersOf(edit, update) : (edit.owed?.left ?? []));
  });
  if (left.length) {
    const without = state.update({ changes: left, filter: false });
    cleared.set(state.doc, { state: without.state, without: without.changes, back: without.changes.invert(state.doc) });
  }
  if (choice?.edit) mapOwed(choice.edit, update);
  leftCells.set(
    view,
    cells.filter((cell) => {
      const { edit, at } = cell;
      const again = choice?.edit && choice.table === at.table && choice.a.r === at.r && choice.a.c === at.c;
      if (!edit.owed && (again || Date.now() > cell.until)) return false;
      const now = followCell(update, tools, at.table, at);
      if (!now) {
        if (edit.owed) recover(view, cellDisplayMap(edit.owed.source).text, "cellRemoved");
        return false;
      }
      // Escape does not come here any more.
      edit.back = ChangeSet.empty(startState.doc.length);
      if (now.moved && !mine) {
        const [own] = lettersOf(edit, update);
        const text = edit.owed?.source ?? (own ? startState.sliceDoc(own.from, own.to) : "");
        if (!moveText(update, tools, edit, at, now)) {
          recover(view, cellDisplayMap(text).text, "cellRemoved");
          return false;
        }
      } else {
        edit.desc = edit.desc.composeDesc(changes.desc);
        mapOwed(edit, update);
      }
      cell.at = { table: now.table, r: now.r, c: now.c };
      return true;
    }),
  );
};

const mapOwed = ({ owed }: Edit, { changes }: ViewUpdate) => {
  if (!owed) return;
  owed.before = { changes, cell: owed.cell, left: owed.left };
  owed.cell = { from: changes.mapPos(owed.cell.from, -1), to: changes.mapPos(owed.cell.to, 1) };
  owed.left = owed.left
    .map(({ from, to }) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) }))
    .filter(({ from, to }) => from < to);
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
