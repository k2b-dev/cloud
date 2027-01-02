/**
 * Rows and columns that move. The server writes them anew in their new place, so nothing in the old place leads to them:
 * a cell is found again by what stands beside it.
 */
import type { ChangeDesc, ChangeSet, ChangeSpec, EditorState, Text } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { Choice, Edit, Place, Spot, TableTools, Waiting } from "./table";
import { type Change, gridLine, rowCount, type Table, width } from "./table-lines";
import { writeCell } from "./table-ops";

/**
 * The one gate for text that was held back and is written later: letters on their way while a cell moved, letters that
 * waited for the server, and a paste that waited for this part. It goes in only while the editor can be written to, and
 * only where the cell still holds what this person's cell held. Otherwise the person gets all of it back.
 */
export const mayWrite = (view: EditorView, now: string | undefined, held: readonly string[]) =>
  view.dom.isConnected && !view.state.readOnly && now !== undefined && held.includes(now);

const plain = (text: string) => (text.startsWith("=") ? "=" : text);
const grids = new WeakMap<Table, string[][]>();
/** The cells of every row. A formula can take over new addresses in the same step, so each one reads the same. */
const textsOf = (table: Table) => {
  const known = grids.get(table);
  if (known) return known;
  const texts = Array.from({ length: rowCount(table) }, (_, r) =>
    Array.from({ length: width(table) }, (_, c) => plain(gridLine(table, r)?.cells[c]?.text ?? "")),
  );
  grids.set(table, texts);
  return texts;
};

type Range = { from: number; to: number };
/** A text without the letters that stand beside the cell they belong to. They can break the table, also between two changes. */
type Clear = { state: EditorState; without: ChangeSet; back: ChangeSet };
const cleared = new WeakMap<Text, Clear>();
/** Whether letters in a wrong place hide a table or make a new one, so that the tables have other numbers until they are gone. */
export const isTorn = (state: EditorState, tablesIn: TableTools["tablesIn"]): boolean => {
  const clear = cleared.get(state.doc);
  return !!clear && tablesIn(clear.state).length !== tablesIn(state).length;
};
/** What this person's cell held, one text after another. The server knows one of them. */
const heldIn = new WeakMap<Edit, string[]>();
const hold = (edit: Edit, text: string) => {
  const held = heldIn.get(edit);
  if (!held) heldIn.set(edit, [text]);
  else if (held.at(-1) !== text) held.push(text);
};
/**
 * Where the letters stand that this person typed in a cell, before the change that is just followed and after it. Only they
 * are taken out of the note again. What stood in the cell before, or came from others, stays there, and so does everything
 * that is not known for certain.
 */
const typedAt = new WeakMap<Edit, { was: Range[]; now: Range[] }>();
const setTyped = (edit: Edit, now: Range[]) => typedAt.set(edit, { was: typedAt.get(edit)?.was ?? [], now });
/** What they typed there, one text after another, until the server has it. */
const typedTexts = new WeakMap<Edit, string[]>();
/** The same for each text that the cell held: which part of it they typed. */
const typedOf = new WeakMap<Edit, Map<string, Range[]>>();
/** Every letter for itself becomes one range again. */
const joined = (ranges: Range[]) => {
  const all: Range[] = [];
  for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = all.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else if (from < to) all.push({ from, to });
  }
  return all;
};
const shift = (ranges: Range[], by: number) => ranges.map(({ from, to }) => ({ from: from + by, to: to + by }));
/** The part of a text that is not in the one before it. */
const differs = (old: string, now: string): Range[] => {
  let [from, end] = [0, 0];
  while (from < Math.min(old.length, now.length) && old[from] === now[from]) from++;
  while (end < Math.min(old.length, now.length) - from && old.at(-1 - end) === now.at(-1 - end)) end++;
  return from < now.length - end ? [{ from, to: now.length - end }] : [];
};
/** Whether a place in a text lies inside one character, such as an emoji. */
const splitsCharacter = (value: string, at: number) => value.codePointAt(at - 1)! > 0xffff;
/** What makes one text out of the one before it. */
const hunkOf = (old: string, now: string) => {
  let [from, end] = [0, 0];
  while (from < Math.min(old.length, now.length) && old[from] === now[from]) from++;
  if (splitsCharacter(old, from) || splitsCharacter(now, from)) from--;
  while (end < Math.min(old.length, now.length) - from && old.at(-1 - end) === now.at(-1 - end)) end++;
  if (splitsCharacter(old, old.length - end) || splitsCharacter(now, now.length - end)) end--;
  return { from, to: old.length - end, insert: now.slice(from, now.length - end) };
};
/** The cells of a text whose last letters the server may not have yet. */
const unsent = new WeakMap<Text, Map<string, Edit>>();
const bare = (text: string) => text.replace(/\s/g, "");
/** The letters of a text that another one lacks, each of them counted. */
const without = (text: string, other: string) => {
  const has = new Map<string, number>();
  for (const letter of bare(other)) has.set(letter, (has.get(letter) ?? 0) + 1);
  return [...bare(text)].filter((letter) => {
    const count = has.get(letter) ?? 0;
    has.set(letter, count - 1);
    return count < 1;
  });
};
/** What stands around a text in a longer one. */
const added = (text: string, now: string) => {
  const at = now.indexOf(text);
  return at < 0 ? undefined : [now.slice(0, at), now.slice(at + text.length)];
};
const keyOf = ({ table, r, c }: Place) => `${table},${r},${c}`;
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

/** The pipes beside a cell, and where its row begins. The server writes one of them anew with everything that it moves. */
const edges = (line: Table["lines"][number], c: number) => {
  const lead = c + Number(line.leadingPipe);
  return [line.pipes[0] ?? line.from, line.pipes[lead - 1], line.pipes[lead]].filter((pos) => pos !== undefined);
};
const alive = ({ changes }: Seen, { MapMode }: TableTools, pos: number | undefined) =>
  pos === undefined ? null : changes.mapPos(pos, 1, MapMode.TrackAfter);

/** The text of a table that the server is writing anew for this person, as a paste that needs more columns. */
const replacing = new WeakMap<EditorView, string>();

/** Where a cell stands after a change that somebody else made; null when it is gone, or when it could be another one. */
export const followCell = (update: ViewUpdate, tools: TableTools, index: number, spot: Spot): Place | null => {
  const cells = unsent.get(update.startState.doc);
  const held = (r: number, c: number) => {
    const edit = cells?.get(keyOf({ table: index, r, c }));
    return edit && heldIn.get(edit)?.map(plain);
  };
  const text = replacing.get(update.view);
  const follow = (seen: Seen) => {
    const old = tools.tablesIn(seen.start)[index];
    if (!old) return null;
    // A paste of this person that the server just wrote: every cell keeps its row and column.
    const [from, to] = [seen.changes.mapPos(old.from, -1), seen.changes.mapPos(old.to, 1)];
    const holds = (state: EditorState, at: number) => text !== undefined && state.sliceDoc(at, at + text.length) === text;
    const table = holds(seen.start, old.from)
      ? -1
      : tools.tablesIn(seen.state).findIndex((now) => from <= now.from && now.from <= to && holds(seen.state, now.from));
    return table < 0 ? findCell(seen, tools, old, spot, held) : { table, ...spot, moved: true as const };
  };
  return follow(seen(update)) ?? follow({ start: update.startState, state: update.state, changes: update.changes });
};

const fresh = (changes: ChangeSet, pos: number) => {
  let found = false;
  changes.iterChangedRanges((_from, _to, from, to) => (found ||= from <= pos && pos < to), true);
  return found;
};

const findCell = (
  seen: Seen,
  tools: TableTools,
  old: Table,
  { r, c }: Spot,
  held: (r: number, c: number) => string[] | undefined,
): Place | null => {
  const { cellAtPos, tablesIn } = tools;
  const line = gridLine(old, r);
  if (!line) return null;
  const tables = tablesIn(seen.state);
  const begins = alive(seen, tools, line.pipes[0] ?? line.from);
  const hit = begins === null ? null : (cellAtPos(seen.state, begins + 1) ?? cellAtPos(seen.state, begins));
  // A row without this cell yet asks the line below the titles.
  const own = line.cells[c] ? line : old.lines[1]!;
  const next = hit && (line.cells[c] ? gridLine(hit.table, hit.r)! : hit.table.lines[1]!);
  const there = (c: number, moved?: boolean): Place => ({ table: tables.indexOf(hit!.table), r: hit!.r, c, ...(moved && { moved }) });
  const sides: number[] = [];
  let same: Place | null = null;
  if (hit && next) {
    // The pipes beside a cell tell its column. The last one can have none behind it.
    const lead = c + Number(own.leadingPipe);
    for (const [pipe, after] of [
      [lead, 0],
      [lead - 1, 1],
    ] as const) {
      const index = next.pipes.indexOf(alive(seen, tools, own.pipes[pipe]) ?? -1);
      const column = index - Number(next.leadingPipe) + after;
      if (index >= 0 && column >= 0) sides.push(column);
    }
    if (!own.pipes.length) sides.push(0);
    // Nothing beside it was written anew, so it is the same cell, whatever somebody wrote in it. Only two columns can have
    // changed all their texts with each other.
    if (sides.length && edges(own, c).every((pos) => alive(seen, tools, pos) !== null) && sides.every((side) => side === sides[0]))
      same = there(sides[0]!);
    // A row that this person added while the column moved keeps its pipes, and the server puts its cells below their titles.
    const titled = edges(old.lines[1]!, c).every((pos) => alive(seen, tools, pos) !== null);
    if (same && titled && (gridLine(hit.table, hit.r)?.cells[same.c]?.text ?? "") === (line.cells[c]?.text ?? "")) return same;
  }
  // From here on only what the cells hold can tell. The last letters of this person can be missing in what moved.
  const was = textsOf(old);
  const equal = (count: number, a: (i: number) => string, b: (i: number) => string, held: (i: number) => string[] | undefined) => {
    let [exact, certain] = [true, false];
    for (let i = 0; i < count; i++) {
      const [text, now, known] = [a(i), b(i), held(i)];
      if (text === now) certain ||= !!text && !known;
      // Somebody else can write in it while it moves.
      else if (known?.includes(now) || (known && text && now.includes(text))) exact = false;
      else return false;
    }
    return exact || certain;
  };
  const column = (is: string[][], from: number, to: number) =>
    equal(
      is.length,
      (r) => was[r]![from]!,
      (r) => is[r]![to]!,
      (r) => held(r, from),
    );
  const mine = held(r, c) ?? [];
  // The nearest of those that fit, and before that the one that has more of what this person typed.
  const best = (count: number, at: number, fits: (index: number) => boolean, text: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => index)
      .filter(fits)
      .sort((a, b) => mine.lastIndexOf(text(b)) - mine.lastIndexOf(text(a)) || Math.abs(a - at) - Math.abs(b - at))[0];
  if (hit && !same && rowCount(old) === rowCount(hit.table)) {
    const is = textsOf(hit.table);
    // One of two columns that read the same is gone. Nothing tells which one it was.
    const twin = [c - 1, c + 1].some((at) => was.every((row) => row[at] === row[c]));
    if (twin && width(hit.table) < width(old)) return null;
    // A column beside it came or went, or it moved there and back. Letters that it lost on the way have to come along.
    const side = best(
      is[0]!.length,
      c,
      (at) => sides.includes(at) && column(is, c, at),
      (at) => is[hit.r]![at]!,
    );
    // Two moves that arrive at once can bring it back to where it was, with every letter written anew.
    const cell = line.cells[c];
    const anew = !!cell && alive(seen, tools, cell.from) === null;
    if (side !== undefined) return there(side, anew || is[hit.r]![side] !== was[r]![c]);
  }
  for (const [table, now] of tables.entries()) {
    if ((hit && hit.table !== now) || rowCount(old) !== rowCount(now) || width(old) !== width(now)) continue;
    const is = textsOf(now);
    const start = (r: number) => gridLine(now, r)!.pipes[0] ?? gridLine(now, r)!.from;
    const row = hit
      ? undefined
      : best(
          is.length,
          r,
          (at) =>
            // Only what this change brought can have moved. A row that was there before is another one, also when it reads the same.
            fresh(seen.changes, start(at)) &&
            equal(
              is[at]!.length,
              (c) => was[r]![c]!,
              (c) => is[at]![c]!,
              (c) => held(r, c),
            ),
          (at) => is[at]![c]!,
        );
    if (row !== undefined) return { table, r: row, c, moved: true };
    if (!hit && !fresh(seen.changes, start(r))) continue;
    // Two columns that changed places.
    const to = best(
      width(now),
      c,
      (at) => at !== same?.c && column(is, c, at) && column(is, at, c),
      (at) => is[hit?.r ?? r]![at]!,
    );
    if (to !== undefined) return { table, r: hit?.r ?? r, c: to, moved: true };
  }
  return same ?? findMoved(seen, tables, old, { r, c }, held, hit);
};

/**
 * Several moves that arrive in one step can change the row and the column of a cell, or the order of all columns. Then the
 * other texts of its row and of its column stand together with it in another order. Null when that is true for two places.
 */
const findMoved = (
  seen: Seen,
  tables: Table[],
  old: Table,
  { r, c }: Spot,
  held: (r: number, c: number) => string[] | undefined,
  hit: { table: Table; r: number } | null,
): Place | null => {
  const was = textsOf(old);
  const text = was[r]?.[c];
  if (text === undefined) return null;
  const known = held(r, c) ?? [];
  const row = was[r]!.filter((_, c) => !held(r, c)).sort();
  const column = was
    .map((cells) => cells[c]!)
    .filter((_, r) => !held(r, c))
    .sort();
  if (!row.some(Boolean) || !column.some(Boolean)) return null;
  /** All of these texts are there, each as often as it was. */
  const has = (now: string[], texts: string[]) => {
    const rest = [...now];
    return texts.every((text) => {
      const at = rest.indexOf(text);
      if (at >= 0) rest.splice(at, 1);
      return at >= 0;
    });
  };
  const places: Place[] = [];
  for (const [table, now] of tables.entries()) {
    if ((hit && hit.table !== now) || rowCount(old) !== rowCount(now) || width(old) !== width(now)) continue;
    const is = textsOf(now);
    for (const [at, cells] of is.entries()) {
      const line = gridLine(now, at)!;
      if (hit ? at !== hit.r : !fresh(seen.changes, line.pipes[0] ?? line.from)) continue;
      if (!has(cells, row)) continue;
      for (const [to, cell] of cells.entries())
        if (
          (cell === text || known.includes(cell) || (text && cell.includes(text))) &&
          has(
            is.map((cells) => cells[to]!),
            column,
          )
        )
          places.push({ table, r: at, c: to, moved: true });
    }
  }
  return places.length === 1 ? places[0]! : null;
};

/**
 * Everything that the field knows about its cell goes along to the new place, also what Escape brings back, and so does the
 * caret of the note. False when that is not certain: then the cell counts as gone, and the person gets the text back.
 */
export const moveEdit = (update: ViewUpdate, tools: TableTools, choice: Choice, at: Place): boolean => {
  const { cellOf, choices, own, tableOf } = tools;
  const { startState, view } = update;
  if (choice.edit) {
    // While the field waits, it does not show what others write in the cell. Its text would replace that.
    const [own] = lettersOf(choice.edit, update);
    const unseen = choice.composing && own && startState.sliceDoc(own.from, own.to) !== choice.edit.base;
    if (!unseen && moveText(update, tools, choice.edit, { ...choice.a, table: choice.table }, at)) return true;
    givesUp.get(view)?.(choice.edit);
    return false;
  }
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
  /** What this person typed of the source. */
  typed: Range[];
  /** In the text before the change that is just followed. */
  before?: { changes: ChangeSet; cell: Range; left: Range[] };
};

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
const mapRanges = (ranges: Range[], changes: ChangeDesc) =>
  ranges.map(({ from, to }) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) })).filter(({ from, to }) => from < to);

/** How long the last letters can be on their way. */
const SENT_MS = 3_000;
/** How many of them count, the last ones, so that a look for them stays short. */
const MOST = 32;
/** Letters beside a cell that is not certain any more. The person gets them back, so they do not stay with another cell. */
const strays = new WeakMap<EditorView, Range[]>();
/** Letters that were taken away from where they were left. Until the server knows that, it can write them into another cell. */
const ghosts = new WeakMap<EditorView, { text: string; until: number; old: boolean }[]>();
/** `old`: the person replaced it. Alone in a cell it can be what the server rightly has there. */
const rememberTexts = (view: EditorView, texts: string[], old = false) => {
  const until = Date.now() + SENT_MS;
  ghosts.set(view, [...(ghosts.get(view) ?? []), ...texts.filter(Boolean).map((text) => ({ text, until, old }))]);
};
const remember = (view: EditorView, ranges: Range[]) =>
  rememberTexts(
    view,
    ranges.map(({ from, to }) => bare(view.state.doc.sliceString(from, to))),
  );
/**
 * All that this person typed in a cell, also what they replaced since. The server can know only that, and copy it into
 * another cell before it hears of the rest.
 */
const typedIn = (edit: Edit) => {
  const texts = [...new Set(typedTexts.get(edit) ?? [])];
  return texts.filter((text) => !texts.some((other) => other !== text && other.includes(text)));
};
/** The person got these letters back, so nothing of them may stay with the text of somebody else. */
const rememberEdit = (view: EditorView, edit: Edit, letters: readonly string[]) => {
  rememberTexts(view, [...letters]);
  rememberTexts(
    view,
    typedIn(edit).filter((typed) => !letters.includes(typed)),
    true,
  );
};
/** Whether a text consists of parts of these letters, each of them used once at most. */
const madeOf = (text: string, letters: readonly string[]) => {
  let steps = 0;
  const from = (text: string, letters: readonly string[]): boolean =>
    !text ||
    (steps++ < 500 &&
      letters.some((some, index) => {
        let size = Math.min(text.length, some.length);
        while (size && !some.includes(text.slice(0, size))) size--;
        const rest = letters.filter((_, other) => other !== index);
        return size > 0 && from(text.slice(size), rest);
      }));
  return from(text, letters);
};
type Mine = { edit: Edit; at: Place };
/** The texts of all cells before a change that do not belong to this person, and one for no text. */
const textsBefore = (tables: readonly Table[], own: Mine[]) => {
  const texts = new Set([""]);
  for (const [table, now] of tables.entries()) {
    for (const { text } of now.lines[1]!.cells) texts.add(text);
    for (let r = 0; r < rowCount(now); r++)
      for (const [c, { text }] of gridLine(now, r)!.cells.entries())
        if (!own.some(({ at }) => at.table === table && at.r === r && at.c === c)) texts.add(text);
  }
  return texts;
};
type Cell = Table["lines"][number]["cells"][number];
/** What stands in a cell beside one of the texts, the longest ones first, if `covers` says that it is this person's. */
const beside = (cell: Cell, texts: readonly string[], covers: (more: string, text: string) => boolean): Range[] => {
  for (const text of texts) {
    const [lead = "", trail = ""] = added(text, cell.text) ?? [];
    const more = bare(lead + trail);
    if (!more || !covers(more, text)) continue;
    return [
      { from: cell.from, to: cell.from + lead.length },
      { from: cell.to - trail.length, to: cell.to },
    ].filter(({ from, to }) => from < to);
  }
  return [];
};
const longestFirst = (texts: Iterable<string>) => [...texts].sort((a, b) => b.length - a.length);
/**
 * Letters of this person that the server took for the text of another cell when it wrote that one anew: the cell holds one
 * of the `texts`, and beside that only what `covers` says is theirs. `keep`: where their own cells begin, and their texts.
 * `typed`: what a cell of theirs held that is not found again, and which part of that they typed.
 */
const swallowed = (
  seen: Seen,
  { tablesIn }: TableTools,
  texts: Set<string>,
  covers: (more: string, others: Cell[], text: string) => boolean,
  keep?: Map<number, string[]>,
  typed?: Map<string, Range[]>,
): Range[] => {
  const ranges: Range[] = [];
  const longest = longestFirst(texts);
  for (const { cells, pipes } of tablesIn(seen.state).flatMap(({ lines }) => lines))
    for (const cell of cells) {
      const held = keep?.get(cell.from);
      if (held ? held.includes(cell.text) : texts.has(cell.text)) continue;
      const edges = [pipes.filter((pos) => pos < cell.from).at(-1), pipes.find((pos) => pos >= cell.to)];
      if (!edges.some((pos) => pos !== undefined && fresh(seen.changes, pos))) continue;
      const others = cells.filter((other) => other !== cell);
      const own = held ? undefined : typed?.get(cell.text);
      if (own) {
        const letters = bare(own.map(({ from, to }) => cell.text.slice(from, to)).join(""));
        if (covers(letters, others, letters === bare(cell.text) ? "" : cell.text)) ranges.push(...shift(own, cell.from));
        continue;
      }
      ranges.push(...beside(cell, held ? longestFirst(held) : longest, (more, text) => covers(more, others, text)));
    }
  const place = (pos: number, side: number) => seen.real?.mapPos(pos, side) ?? pos;
  return ranges.map(({ from, to }) => ({ from: place(from, 1), to: place(to, -1) }));
};
/**
 * Letters go along with a cell that somebody else moved. That is no step of this person: an undo of what they wrote in the
 * next cell would put the letters back where the cell stood before.
 */
const followCellMove = (view: EditorView, { inTable, own, tableHost }: TableTools, changes: ChangeSpec) => {
  const write = () => own(view, () => view.dispatch({ changes, annotations: inTable.of(true), userEvent: "input.type.compose" }));
  const host = view.state.facet(tableHost);
  if (host?.withoutUndo) host.withoutUndo(write);
  else write();
};
const takeAway = (view: EditorView, tools: TableTools, ranges: Range[]) => {
  const waiting = strays.get(view);
  if (!ranges.length && !waiting?.length) return;
  strays.set(view, [...(waiting ?? []), ...ranges]);
  remember(view, ranges);
  queueMicrotask(() => {
    const changes = strays.get(view);
    // They wait until the editor can be written to again.
    if (view.state.readOnly) return;
    strays.delete(view);
    if (!changes?.length || !view.dom.isConnected) return;
    followCellMove(view, tools, changes);
  });
};

/** Gives up a cell that is not certain any more: only what this person typed goes out of the note. */
const givesUp = new WeakMap<EditorView, (edit: Edit) => void>();
const moveText = (update: ViewUpdate, tools: TableTools, edit: Edit, was: Place, at: Place): boolean => {
  const { ChangeSet, tablesIn } = tools;
  const { startState, state, view } = update;
  const { start: clear, state: after, real } = seen(update);
  const old = lettersOf(edit, update);
  if (!old[0]) {
    // The field has all of it, and the note nothing yet.
    edit.back = ChangeSet.empty(state.doc.length);
    edit.desc = edit.back.desc;
    return true;
  }
  const line = gridLine(tablesIn(after)[at.table]!, at.r);
  const found = line?.cells[at.c];
  const before = gridLine(tablesIn(clear)[was.table]!, was.r);
  const cell = before?.cells[was.c];
  const left = survivors(update.changes, old);
  if (!line || !found || !cell) return false;
  if (!(found.text === cell.text || heldIn.get(edit)?.includes(found.text))) {
    // Somebody else wrote beside all of it. That belongs to the cell now, and Escape leaves it there.
    const lead = cell.text && !left.length && !edit.owed && clear === startState && after === state ? found.text.indexOf(cell.text) : -1;
    if (lead < 0) return false;
    const { from, to } = old[0];
    const content = edit.back.apply(startState.doc).sliceString(edit.back.mapPos(from, -1), edit.back.mapPos(to, 1)).trim();
    const insert = found.text.slice(0, lead) + content + found.text.slice(lead + cell.text.length);
    setTyped(edit, shift(typedAt.get(edit)?.was ?? [], found.from + lead - cell.from));
    Object.assign(edit, { from: found.from, base: found.text, desc: ChangeSet.empty(state.doc.length).desc });
    edit.back = ChangeSet.of(edit.wrote && insert !== found.text ? [{ from: found.from, to: found.to, insert }] : [], state.doc.length);
    return true;
  }
  const place = (pos: number, side: number) => real?.mapPos(pos, side) ?? pos;
  // Beside the letters that are not its own yet; around them if it is empty.
  const places = [place(found.from, 1), place(found.to, -1)];
  const [first, last] = [Math.min(...places), Math.max(...places)];
  const { owed } = edit;
  const { from, to } = old[0];
  const source = owed?.source ?? startState.sliceDoc(from, to);
  const content = owed?.content ?? edit.back.apply(startState.doc).sliceString(edit.back.mapPos(from, -1), edit.back.mapPos(to, 1));
  // With the space that was just typed at its end, if the text that moved has it.
  const start = first - (owed || clear !== startState ? 0 : cell.from - from);
  const inside = (typedAt.get(edit)?.was ?? []).filter((range) => from <= range.from && range.to <= to);
  const typed = owed?.typed ?? shift(inside, -from);
  const whole = !left.length && state.sliceDoc(start, start + source.length) === source;
  edit.owed = whole ? undefined : { cell: { from: first, to: last }, left, source, content, typed };
  if (whole) setTyped(edit, shift(typed, start));
  edit.from = whole ? start : first;
  edit.base = source;
  if (edit.owed) queueMicrotask(() => bringLetters(view, tools, edit));
  edit.desc = ChangeSet.empty(state.doc.length).desc;
  edit.back = ChangeSet.of(
    whole && edit.wrote && content !== source ? { from: start, to: start + source.length, insert: content } : [],
    state.doc.length,
  );
  return true;
};

/** The changes from one text of a cell to another one. The words between what this person typed stay as they are. */
const rewrite = (old: string, now: string, typed: Range[]) => {
  const hunks: { from: number; to: number; insert: string }[] = [];
  let [a, b] = [0, 0];
  const add = (toA: number, toB: number) => {
    const { from, to, insert } = hunkOf(old.slice(a, toA), now.slice(b, toB));
    if (from < to || insert) hunks.push({ from: a + from, to: a + to, insert });
  };
  for (const [index, { from }] of [...typed, { from: now.length }].entries()) {
    const start = typed[index - 1]?.to ?? 0;
    const word = now.slice(start, from).trim();
    const at = word ? old.indexOf(word, a) : -1;
    if (at < 0) continue;
    const place = now.indexOf(word, start);
    add(at, place);
    [a, b] = [at + word.length, place + word.length];
  }
  add(old.length, now.length);
  return hunks;
};

/** Writes all the letters in the cell, and takes them away where they were left. */
const bringLetters = (view: EditorView, tools: TableTools, edit: Edit) => {
  const { cellDisplayMap, ChangeSet, choices, chosenWrap, fieldOf, inTable, lose, own, placeSelection, queueSelection } = tools;
  const { recover, show, sync } = tools;
  const { owed } = edit;
  const choice = choices.get(view);
  const active = choice?.edit === edit;
  // The cell is gone by now, and the person has the text.
  if (!owed || !(active || leftCells.get(view)?.some((left) => left.edit === edit))) return;
  edit.owed = undefined;
  const { source, content } = owed;
  const { doc } = view.state;
  let { from, to } = owed.cell;
  // What the cell holds without the letters that stand in it.
  let now = "";
  let at = from;
  for (const range of [...owed.left].sort((a, b) => a.from - b.from)) {
    if (range.to <= from || range.from >= to) continue;
    now += doc.sliceString(at, Math.max(at, range.from));
    at = Math.max(at, range.to);
  }
  now += doc.sliceString(at, Math.max(at, to));
  const giveBack = () => {
    takeAway(view, tools, typedAt.get(edit)?.now ?? []);
    if (active) return lose(view, choice);
    leftCells.set(
      view,
      leftCells.get(view)!.filter((left) => left.edit !== edit),
    );
    recover(view, cellDisplayMap(source).text, "cellRemoved");
  };
  if (!mayWrite(view, now.trim(), heldIn.get(edit) ?? [])) return giveBack();
  const rest = owed.left.filter((range) => {
    if (range.to < from || range.from > to) return true;
    from = Math.min(from, range.from);
    to = Math.max(to, range.to);
    return false;
  });
  const [lead, trail] = [doc.sliceString(from - 1, from), doc.sliceString(to, to + 1)].map((beside) => (beside === "|" ? " " : ""));
  const written = rewrite(doc.sliceString(from, to), `${lead}${source}${trail}`, shift(owed.typed, lead!.length)).map((hunk) => ({
    from: from + hunk.from,
    to: from + hunk.to,
    insert: hunk.insert,
  }));
  const gone = [...rest, ...written];
  // The editor writes only letters that it takes away in the same step. The others stand elsewhere already.
  if (without(written.map(({ insert }) => insert).join(""), gone.map(({ from, to }) => doc.sliceString(from, to)).join("")).length)
    return giveBack();
  const changes = ChangeSet.of(gone, doc.length);
  remember(view, typedAt.get(edit)?.now ?? []);
  if (gone.length) {
    // While the person still writes there, it belongs to their step, and one undo takes the whole word back.
    if (active) own(view, () => view.dispatch({ changes, annotations: inTable.of(true), userEvent: "input.type.compose" }));
    else followCellMove(view, tools, changes);
  }
  const start = changes.mapPos(from, -1) + lead!.length;
  sync(view, edit, start, start + source.length);
  setTyped(edit, shift(owed.typed, start));
  edit.back = ChangeSet.of(content === source ? [] : { from: start, to: start + source.length, insert: content }, view.state.doc.length);
  // The letters in between can have made the table look broken for a moment.
  const wrap = choice && chosenWrap(view);
  if (!wrap || !choice.field?.dataset.state) return;
  // CodeMirror can have drawn it anew, with another field.
  const field = fieldOf(wrap);
  show(view, wrap);
  if (active && !choice.composing) field.textContent = cellDisplayMap(source).text;
  const [anchor, head] = choice.edit?.caret ?? [0, 0];
  // New text in a field loses its caret, and the next letter would go to its beginning.
  if ((choice.held || field.ownerDocument.activeElement === field) && !choice.composing) placeSelection(field, anchor, head);
  if (active) queueSelection(view);
};

type LeftCell = { edit: Edit; at: Place; until: number };
const leftCells = new WeakMap<EditorView, LeftCell[]>();
const leaveAll = (view: EditorView, cells: { edit: Edit; at: Place }[]) => {
  const until = Date.now() + SENT_MS;
  const next = new Map(cells.map((cell) => [keyOf(cell.at), { ...cell, until }]));
  const rest = (leftCells.get(view) ?? []).filter((left) => {
    const again = left.edit.owed ? undefined : next.get(keyOf(left.at));
    if (again) join(left.edit, again.edit);
    return !again;
  });
  leftCells.set(view, [...rest, ...next.values()]);
};
/** The person writes in the same cell again, so what it held before still counts. */
const join = (left: Edit, edit: Edit) => {
  const held = heldIn.get(edit) ?? [];
  heldIn.set(edit, [...(heldIn.get(left) ?? []).filter((text) => !held.includes(text)), ...held]);
  typedTexts.set(edit, [...(typedTexts.get(left) ?? []), ...(typedTexts.get(edit) ?? [])]);
  typedOf.set(edit, new Map([...(typedOf.get(left) ?? []), ...(typedOf.get(edit) ?? [])]));
  setTyped(edit, joined([...(typedAt.get(left)?.now ?? []), ...(typedAt.get(edit)?.now ?? [])]));
};
export const leaveCell = (view: EditorView, edit: Edit, at: Place) => leaveAll(view, [{ edit, at }]);
/** Writes text that comes into cells in one piece, such as a paste. It is on its way as well. */
export const sendCells = (view: EditorView, tools: TableTools, table: Table, changes: Change[]): boolean => {
  const { cellOf, ChangeSet, tablesIn, writeCells } = tools;
  const index = tablesIn(view.state).indexOf(table);
  const { doc } = view.state;
  writeCells(view, table, changes);
  if (view.state.doc === doc) return false;
  const now = tablesIn(view.state)[index];
  const back = ChangeSet.empty(view.state.doc.length);
  const sent: { edit: Edit; at: Place }[] = [];
  for (let r = 0; now && r < rowCount(now); r++)
    for (const [c, cell] of gridLine(now, r)!.cells.entries()) {
      const held = cellOf(table, { r, c })?.text ?? "";
      if (cell.text === held) continue;
      const edit: Edit = { over: true, base: cell.text, from: cell.from, desc: back.desc, back, wrote: true, caret: [0, 0] };
      heldIn.set(edit, [held]);
      setTyped(edit, shift(differs(held, cell.text), cell.from));
      sent.push({ edit, at: { table: index, r, c } });
    }
  leaveAll(view, sent);
  return true;
};

/** Letters beside a table can make it look broken for a moment. Then it is drawn anew, and its new field takes over. */
const keepField = (
  view: EditorView,
  { cellDisplayMap, choices, chosenWrap, fieldOf, own, placeSelection, show, sync, textOf }: TableTools,
) => {
  const choice = choices.get(view);
  const field = choice?.field;
  if (!field) return;
  const { held } = choice;
  const text = textOf(field);
  queueMicrotask(() => {
    const wrap = choices.get(view) === choice && !field.isConnected && chosenWrap(view);
    const { composing, edit } = choice;
    if (!wrap || edit?.owed || (choice.field !== field && !composing)) return;
    const next = fieldOf(wrap);
    const active = view.dom.ownerDocument.activeElement;
    choice.held = held && (!active || active === view.dom.ownerDocument.body || view.dom.contains(active));
    // It takes the text along, and then shows what others wrote in the cell.
    show(view, wrap);
    if (edit && !composing && edit.from !== null) {
      sync(view, edit, edit.desc.mapPos(edit.from, -1), edit.desc.mapPos(edit.from + edit.base.length, 1));
      next.textContent = cellDisplayMap(edit.base).text;
    }
    const [anchor, head] = edit && !composing ? edit.caret : [text.length, text.length];
    if (choice.held) own(view, () => placeSelection(next, anchor, head));
  });
};

/**
 * This part of the editor can come after the first letters. What Escape takes back tells which ones they are, and what the
 * cell held before them.
 */
const catchUp = ({ startState }: ViewUpdate, edit: Edit, cell: Range | undefined) => {
  const { back } = edit;
  if (!cell || !edit.wrote || heldIn.has(edit)) return;
  hold(edit, back.apply(startState.doc).sliceString(back.mapPos(cell.from, -1), back.mapPos(cell.to, 1)).trim());
  const now: Range[] = [];
  back.iterChanges((from, to) => {
    if (from < to) now.push({ from, to });
  });
  setTyped(edit, now);
};

/** The letters that this person typed go along with a change, and those that they type now count as well. Returns their texts. */
const followTyped = (update: ViewUpdate, edit: Edit, sent: boolean): string[] => {
  const { changes, startState, state, transactions } = update;
  const { owed } = edit;
  const was = typedAt.get(edit)?.now ?? [];
  const now = survivors(changes, was);
  const [cell] = lettersOf(edit, update);
  if (cell && !owed && transactions.some((tr) => tr.isUserEvent("input"))) {
    const old = bare(heldIn.get(edit)![0]!);
    const [from, to] = [changes.mapPos(cell.from, -1), changes.mapPos(cell.to, 1)];
    // Escape brings back what the cell held before.
    const isOld = (from: number, to: number) => bare(state.sliceDoc(from, to)) === old;
    changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      if (from <= fromB && toB <= to && !isOld(fromB, toB)) now.push({ from: fromB, to: toB });
    }, true);
    if (isOld(from, to)) now.length = 0;
  }
  typedAt.set(edit, { was, now: joined(now) });
  const texts = owed
    ? owed.typed.map(({ from, to }) => owed.source.slice(from, to))
    : was.map(({ from, to }) => startState.sliceDoc(from, to));
  const typed = texts.map(bare).filter(Boolean);
  // The server can still copy what they replaced, but only until it has heard of that.
  typedTexts.set(edit, sent ? typed : [...new Set([...(typedTexts.get(edit) ?? []), ...typed])]);
  if (cell && !owed) {
    const source = startState.sliceDoc(cell.from, cell.to);
    const text = source.trim();
    const parts = shift(was, -cell.from - source.indexOf(text)).map(({ from, to }) => ({
      from: Math.max(0, from),
      to: Math.min(text.length, to),
    }));
    const texts = new Map(sent ? [] : typedOf.get(edit));
    if (text && parts.length) texts.set(text, joined(parts));
    typedOf.set(edit, texts);
  }
  return typed;
};

/**
 * The cell that the person chose last in each editor, and where its table stands. It goes along with every change, also after
 * the person got the text back. `gone`: the cell was deleted, or an own undo wrote its table anew, and this is the one that
 * stands there now. `lost`: nothing tells where the cell is.
 */
type Last = Spot & Range & { gone?: boolean; lost?: boolean };
const lastAt = new WeakMap<EditorView, Last>();
const followLast = (update: ViewUpdate, tools: TableTools, last: Last): Partial<Last> => {
  const { tableHost, tablesIn } = tools;
  const change = seen(update);
  const lead = cleared.get(update.startState.doc)?.without;
  const [from, to] = [last.from, last.to].map((pos) => lead?.mapPos(pos) ?? pos);
  const tables = tablesIn(change.start);
  const index = tables.findIndex((table) => table.from < to! && from! < table.to);
  const now = followCell(update, tools, index, last);
  if (now) return { r: now.r, c: now.c };
  let anew = index < 0;
  change.changes.iterChanges((_fromA, _toA, _fromB, _toB, text) => (anew ||= /[|\n]/.test(text.toString())), true);
  // A row or a column that moved is written anew. Without that the cell was deleted, and what is left beside it tells its place.
  if (anew) {
    const { state, transactions } = update;
    const undone = state.facet(tableHost)?.isUndoing?.() || transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"));
    const texts = (state: EditorState) => tablesIn(state)[index] && textsOf(tablesIn(state)[index]!).flat().sort().join("|");
    // The person took a step of their own back, so the keys go on from where the cell was. A move only gives the cells other
    // places, and then nobody knows which one it is.
    return undone && (index < 0 || texts(change.start) !== texts(change.state)) ? { gone: true } : { lost: true };
  }
  const { lines } = tables[index]!;
  const stays = (pos: number | undefined) => alive(change, tools, pos) !== null;
  const edges = lines[0]!.leadingPipe ? lines[0]!.pipes : [lines[0]!.from, ...lines[0]!.pipes];
  return {
    gone: true,
    r: Array.from({ length: last.r }, (_, r) => gridLine(tables[index]!, r)).filter((line) => line && stays(line.pipes[0] ?? line.from))
      .length,
    c: edges.slice(0, last.c + 1).filter(stays).length - Number(stays(edges[last.c])),
  };
};
/**
 * When a person got the text of their cell back, Tab, Enter and the arrow keys go on in the table from that cell. If it was
 * deleted, they go on from where it was, and an arrow key chooses what stands there now. The notice with the text is not on
 * this way, so the next word goes into a cell. Without the table, these keys lead into the note, never into another table. If
 * nothing tells where the cell is, they choose none, and the next word comes back as well.
 */
const keepKeys = (view: EditorView, { choices, choose, findWrap, tableHost, tablesIn }: TableTools) =>
  view.dom.addEventListener(
    "keydown",
    (event) => {
      const { altKey, ctrlKey, isComposing, key, metaKey, shiftKey, target } = event;
      const at = lastAt.get(view);
      const arrow = key.startsWith("Arrow");
      // Nobody gets stuck in the field.
      const leaves = key === "Escape" && at?.lost;
      if (!(arrow || leaves || key === "Tab" || key === "Enter") || altKey || ctrlKey || metaKey || isComposing || !at || choices.has(view))
        return;
      if (!(target instanceof HTMLElement && target.matches(".k2b-ste-field"))) return;
      if (key === "Tab" && view.state.facet(tableHost)?.tabMovesFocus?.()) return;
      const tables = tablesIn(view.state);
      const table = tables.find(({ from, to }) => from < at.to && at.from < to);
      const wrap = table && findWrap(view, tables.indexOf(table));
      event.preventDefault();
      event.stopPropagation();
      if (at.lost && !leaves && at.from < at.to) return;
      if (!wrap || leaves) return view.focus();
      if (arrow && at.gone) return choose(view, wrap, at);
      const by = (after: string, before: string) => Number(key === after) - Number(key === before);
      // The choice stays inside the table.
      if (arrow) return choose(view, wrap, { r: at.r + by("ArrowDown", "ArrowUp"), c: at.c + by("ArrowRight", "ArrowLeft") });
      if (key === "Enter") return choose(view, wrap, { r: at.r + 1, c: at.c });
      const columns = width(table);
      const next = Math.min(at.r * columns + at.c + (shiftKey ? -1 : 1), rowCount(table) * columns - 1);
      choose(view, wrap, { r: Math.max(0, Math.floor(next / columns)), c: Math.max(0, next) % columns });
    },
    true,
  );

/** Before the choice follows a change: the letters on their way do, also those of a cell that the person left just now. */
export const followLetters = (update: ViewUpdate, tools: TableTools) => {
  const { cellDisplayMap, ChangeSet, choices, recover, tableHost, tablesIn, waits, writing } = tools;
  const { changes, startState, state, view } = update;
  const choice = choices.get(view);
  const chosen = choice && !isTorn(startState, tablesIn) && tablesIn(startState)[choice.table];
  if (chosen && !lastAt.has(view)) keepKeys(view, tools);
  const last: Last | undefined = chosen ? { ...choice.a, from: chosen.from, to: chosen.to } : lastAt.get(view);
  if (last) lastAt.set(view, { ...last, from: changes.mapPos(last.from, -1), to: changes.mapPos(last.to, 1) });
  if (!update.docChanged) return takeAway(view, tools, []);
  keepField(view, tools);
  const mine = writing.has(view);
  const before = seen(update);
  // Without a connection, the server cannot have the letters, however long ago they were typed.
  const sent = state.facet(tableHost)?.structure?.available() ?? true;
  const cells = (leftCells.get(view) ?? []).filter(({ edit, until }) => edit.owed || !sent || Date.now() < until);
  const waiting = strays.get(view);
  if (waiting) {
    strays.set(view, mapRanges(waiting, changes));
    takeAway(view, tools, []);
  }
  const all = [...(choice?.edit ? [{ edit: choice.edit, at: { ...choice.a, table: choice.table } }] : []), ...cells];
  for (const { edit } of all) {
    // While letters are missing in it, the cell holds what the server has. Others can write there as well.
    if (edit.owed) continue;
    const [own] = lettersOf(edit, update);
    catchUp(update, edit, own);
    hold(edit, own ? startState.sliceDoc(own.from, own.to).trim() : "");
  }
  const letters = new Map(all.map(({ edit }) => [edit, followTyped(update, edit, sent)]));
  unsent.set(startState.doc, new Map(all.map(({ edit, at }) => [keyOf(at), edit])));
  const lost = new Map<Edit, Range[]>();
  const textIn = (edit: Edit) => {
    const [own] = lettersOf(edit, update);
    return (edit.owed?.source ?? (own ? startState.sliceDoc(own.from, own.to) : "")).trim();
  };
  for (const { edit, at } of all) {
    const table = tablesIn(before.start)[at.table];
    const line = table && gridLine(table, at.r);
    const anew = !mine && line && edges(line, at.c).some((pos) => alive(before, tools, pos) === null);
    lost.set(edit, survivors(changes, anew ? lettersOf(edit, update) : (edit.owed?.left ?? [])));
  }
  if (sent && !strays.get(view)?.length) ghosts.set(view, ghosts.get(view)?.filter(({ until }) => Date.now() < until) ?? []);
  const clear = () => {
    const left = [...lost.values(), strays.get(view) ?? []].flat();
    if (!left.length) return void cleared.delete(state.doc);
    const without = state.update({ changes: left, filter: false });
    cleared.set(state.doc, { state: without.state, without: without.changes, back: without.changes.invert(state.doc) });
  };
  clear();
  // Where the cells were. The places below change while one cell after the other is followed.
  const placeOf = new Map(all.map(({ edit, at }) => [edit, keyOf(at)]));
  givesUp.set(view, (edit) => {
    // Only what the person gets back goes out of the note. Without letters on their way that is nothing.
    if (!lost.get(edit)!.length) return;
    const same = all.filter((cell) => placeOf.get(cell.edit) === placeOf.get(edit) && lost.get(cell.edit)!.length);
    lost.set(edit, []);
    takeAway(
      view,
      tools,
      same.flatMap((cell) => typedAt.get(cell.edit)!.now),
    );
    clear();
  });
  let swept = false;
  if (!mine && (all.length || ghosts.get(view)?.length)) {
    // What the change took from the cells of this person.
    const taken: string[] = [];
    for (const { edit } of all) {
      const ranges = lettersOf(edit, update);
      let text = "";
      for (const { from, to } of ranges)
        changes.iterChanges((fromA, toA) => {
          text += startState.sliceDoc(Math.max(from, fromA), Math.max(from, fromA, Math.min(to, toA)));
        }, true);
      taken.push(bare(text));
    }
    const known = (ghosts.get(view) ?? []).flatMap(({ text, old }) => (old && sent ? [] : text)).slice(-MOST);
    const others = textsBefore(tablesIn(before.start), all);
    const replaced = new Set([
      ...(ghosts.get(view) ?? []).flatMap(({ text, old }) => (old ? text : [])),
      ...all.flatMap(({ edit }) => typedIn(edit).filter((typed) => !letters.get(edit)!.includes(typed))),
    ]);
    const everything = [...(ghosts.get(view) ?? []).map(({ text }) => text), ...all.flatMap(({ edit }) => typedIn(edit))].slice(-MOST);
    const theirs = (more: string) => madeOf(more, everything);
    const sweep = (ranges: Range[]) => {
      if (!ranges.length) return;
      swept = true;
      takeAway(view, tools, ranges);
      clear();
    };
    // First only what is certain without knowing where the cells are, so that they can be found.
    if (known.length || taken.some(Boolean))
      sweep(
        swallowed(seen(update), tools, new Set([...others, ...all.flatMap(({ edit }) => heldIn.get(edit) ?? [])]), (more, others, text) => {
          // The rest of what the change took has to be in the cell that it was typed in. That can be this cell itself.
          const exact = taken.some(
            (letters) =>
              letters === more || [text, ...others.map((other) => other.text)].some((cell) => bare(cell) && letters === bare(cell) + more),
          );
          if (!theirs(more)) return false;
          // One letter alone could be from somebody else.
          if (exact) return true;
          if (!text && replaced.has(more)) return false;
          return madeOf(more, known) || (more.length > 1 && madeOf(more, [...known, ...taken]));
        }),
      );
    // Then their letters stand in the cells that were found, and nowhere else.
    const now = seen(update);
    const keep = new Map<number, string[]>();
    const typed = new Map<string, Range[]>();
    const mayBe = [...known];
    for (const [index, { edit, at }] of all.entries()) {
      const place = followCell(update, tools, at.table, at);
      const cell = place && gridLine(tablesIn(now.state)[place.table]!, place.r)?.cells[place.c];
      if (cell) keep.set(cell.from, heldIn.get(edit)!);
      // A part of what they typed can read like the text of another cell.
      if (!place) for (const [text, ranges] of typedOf.get(edit) ?? []) if (!others.has(text)) typed.set(text, ranges);
      // It can copy a word that they replaced only as long as it has not heard of that.
      if (!sent) mayBe.push(...typedIn(edit));
      mayBe.push(...(place ? [taken[index]!.replace(bare(cell?.text ?? ""), "")].filter(Boolean) : letters.get(edit)!));
    }
    if (mayBe.length)
      sweep(
        swallowed(
          now,
          tools,
          new Set([...others, ...all.map(({ edit }) => heldIn.get(edit)![0]!)]),
          (more, _others, text) => (!!text || !replaced.has(more)) && theirs(more) && madeOf(more, mayBe.slice(-MOST)),
          keep,
          typed,
        ),
      );
  }
  const open = choice?.edit;
  if (open) {
    mapOwed(open, update);
    // The field gives back all of it.
    if (!mine && !followCell(update, tools, choice.table, choice.a)) {
      const rest = lost.get(open)!;
      givesUp.get(view)!(open);
      if (rest.length || swept) rememberEdit(view, open, letters.get(open)!);
    }
  }
  leftCells.set(
    view,
    cells.filter((cell) => {
      const { edit, at } = cell;
      // Who only opened the cell again gives nothing back, so it still counts as left.
      if (!edit.owed && open && open.wrote && choice.table === at.table && choice.a.r === at.r && choice.a.c === at.c) {
        join(edit, open);
        return false;
      }
      const now = followCell(update, tools, at.table, at);
      const text = textIn(edit);
      // Escape does not come here any more.
      edit.back = ChangeSet.empty(startState.doc.length);
      const moved = now?.moved && !mine;
      const rest = lost.get(edit)!;
      if (!now || (moved && !moveText(update, tools, edit, at, now))) {
        // Without letters on their way the server had all of it, and somebody took it away or moved it.
        // Nothing that they typed can be left where the cell holds what it held before.
        if (rest.length || (swept && bare(text) !== bare(heldIn.get(edit)![0]!))) {
          recover(view, cellDisplayMap(text).text, "cellRemoved");
          rememberEdit(view, edit, letters.get(edit)!);
        }
        givesUp.get(view)!(edit);
        return false;
      }
      const own = mine && now?.moved && !edit.owed && gridLine(tablesIn(state)[now.table]!, now.r)?.cells[now.c];
      if (own) {
        // The editor itself moved it, all at once. Its old place has the text of another cell now.
        const [was] = lettersOf(edit, update);
        const lead = was ? startState.sliceDoc(was.from, was.to).indexOf(own.text) : -1;
        setTyped(edit, was && lead >= 0 ? shift(typedAt.get(edit)!.was, own.from - was.from - lead) : []);
        Object.assign(edit, { from: own.from, base: own.text, desc: ChangeSet.empty(state.doc.length).desc });
      } else if (!moved) {
        edit.desc = edit.desc.composeDesc(changes.desc);
        mapOwed(edit, update);
      }
      cell.at = { table: now.table, r: now.r, c: now.c };
      return true;
    }),
  );
  waits.get(view)?.follow(update);
  if (mine || !last || last.lost || !changes.touchesRange(last.from, last.to)) return;
  Object.assign(lastAt.get(view)!, followLast(update, tools, last));
};

const mapOwed = ({ owed }: Edit, { changes }: ViewUpdate) => {
  if (!owed) return;
  owed.before = { changes, cell: owed.cell, left: owed.left };
  owed.cell = { from: changes.mapPos(owed.cell.from, -1), to: changes.mapPos(owed.cell.to, 1) };
  owed.left = mapRanges(owed.left, changes);
};

/** How long what a person types may wait for the server. */
const WAITS_MS = 3_000;

/**
 * While the server moves a row or a column for this person, it writes the text that it knows. Letters typed meanwhile would
 * stay behind in the old place, so they wait in the field, or here when the person goes on to another cell: one text for
 * each cell, which the cell shows. `whole`: the server writes the whole table anew, with this text.
 */
export const keepWaiting = (view: EditorView, tools: TableTools, whole?: string): (() => void) => {
  const { cellChanges, cellOf, choices, commit, fillCells, findWrap, follow, recover, show, tablesIn, textOf, waits } = tools;
  if (waits.has(view)) return () => {};
  const textAt = (at: Place) => cellOf(tablesIn(view.state)[at.table], at)?.text ?? "";
  /** `held`: what the note had there when the person first wrote. */
  type Word = { at: Place; text: string; held: string };
  let left: Word[] = [];
  /** What Undo takes back, and what Redo brings again. */
  let done: [Word, string][] = [];
  let undone: [Word, string][] = [];
  let last = choices.get(view)?.field;
  const waitingAt = (at: Place) => left.find((word) => keyOf(word.at) === keyOf(at));
  const draw = () =>
    tablesIn(view.state).forEach((table, index) => {
      const wrap = findWrap(view, index);
      // Every cell, as a result can read one whose text waits.
      if (wrap) fillCells(view, table, wrap, true);
    });
  const put = (word: Word, text: string) => {
    if (text !== word.text) {
      done.push([word, word.text]);
      undone = [];
      word.text = text;
    }
    draw();
  };
  const release = () => {
    clearTimeout(timer);
    // A slow answer comes after the time is up, and then the letters of a later move can wait here.
    if (waits.get(view) !== waiting) return;
    waits.delete(view);
    draw();
    const choice = choices.get(view);
    const open = choice?.composing === "waits" ? keyOf({ ...choice.a, table: choice.table }) : undefined;
    for (const { at, text, held } of left) {
      const table = tablesIn(view.state)[at.table];
      // Who came back to this cell has the newer text in the field. It is written below, unless somebody else wrote here.
      if (keyOf(at) === open) {
        if (textAt(at) === held) continue;
        recover(view, textOf(choice!.field!));
        choice!.field!.textContent = "";
        choice!.composing = false;
        choice!.edit = undefined;
        show(view, findWrap(view, at.table)!);
        continue;
      }
      const changes = table && writeCell(cellChanges, table, at.r, at.c, text);
      if (!changes || !mayWrite(view, textAt(at), [held]) || (changes.length && !sendCells(view, tools, table, changes)))
        recover(view, text);
    }
    if (!view.dom.isConnected) return last && recover(view, textOf(last));
    if (choice?.composing !== "waits") return;
    choice.composing = false;
    commit(view);
  };
  const timer = setTimeout(release, WAITS_MS);
  const waiting: Waiting = {
    leave: () => {
      const { a, edit, field, table } = choices.get(view)!;
      const at = { ...a, table };
      last = field;
      const text = textOf(field!);
      let word = waitingAt(at);
      if (!word) {
        // What the person saw there. Somebody else can have written in the cell since, and the field did not show it.
        const held = edit?.base.trim() ?? textAt(at);
        word = { at, text: held, held };
        left.push(word);
      }
      field!.textContent = "";
      put(word, text);
    },
    typed: (at) => waitingAt(at)?.text,
    write: (at, text) => {
      const word = waitingAt(at);
      if (word) put(word, text);
      return !!word;
    },
    step: (step) => {
      const [from, to] = step === "undo" ? [done, undone] : [undone, done];
      const next = from.pop();
      if (!next) return false;
      const [word, text] = next;
      to.push([word, word.text]);
      word.text = text;
      draw();
      return true;
    },
    follow: (update) => {
      left = left.filter((word) => {
        const now = follow(update, word.at.table, word.at);
        if (now) word.at = now;
        else recover(view, word.text, "cellRemoved");
        return now;
      });
      done = done.filter(([word]) => left.includes(word));
      undone = undone.filter(([word]) => left.includes(word));
      draw();
    },
  };
  waits.set(view, waiting);
  if (whole === undefined) return release;
  replacing.set(view, whole);
  return () => {
    if (replacing.get(view) === whole) replacing.delete(view);
    release();
  };
};
