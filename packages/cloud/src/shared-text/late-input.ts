/**
 * Input that was still on its way when a row or a column moved. A move writes the characters of its cells anew in the new
 * place, so the input names characters that are gone. The retained receipt of the move says which character became which:
 * every server can lead the input there, also after a restart.
 */
import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { textAnchorId } from "./anchors";
import { fromBase64, SHARED_TEXT_NAME } from "./events";
import { createStructuralIngressValidation, prepareIngressHistory, type SharedTextStructuralHistory } from "./structural-history";

type Patch = SharedTextStructuralHistory["patches"][number];
type MovedAddress = NonNullable<SharedTextStructuralHistory["moved"]>["replaced"][number];
/** A crossed receipt, and for an undo or redo the one that it takes back. */
export type CrossedHistory = { history: SharedTextStructuralHistory; inverseSource?: SharedTextStructuralHistory };
/** In front of this character, or behind it. */
type Place = { id: Y.ID; before: boolean };
type Target = {
  /** The characters that stand for this one now. None for a space that the new place does not have. */
  ids: Y.ID[];
  /** Where input goes that stood in front of the old character, and behind it. */
  front: Place;
  behind: Place;
  /** The line break in front of a moved row. What stands before it belongs to the row above. */
  lineBreak?: true;
  /** The last character of what moved. */
  end?: true;
};
/** `gone`: its character is not there any more, and nobody can say where it would stand now. */
type Anchor = { key: string; place: Place; end: boolean; gone?: true } | null;

const keyOf = ({ client, clock }: Y.ID) => `${client}:${clock}`;
const sameId = (a: Y.ID, b: Y.ID) => a.client === b.client && a.clock === b.clock;

type Segment = { at: number; text: string };
/** The source between the pipes of one line, with its spaces. */
const segmentsOf = (source: string): Segment[] => {
  const segments: Segment[] = [];
  let at = 0;
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\\") index++;
    else if (source[index] === "|") {
      segments.push({ at, text: source.slice(at, index) });
      at = index + 1;
    }
  }
  return [...segments, { at, text: source.slice(at) }];
};

/** Which character of a moved text became which, over all receipts that the input crossed. */
class Moves {
  private readonly next = new Map<string, Target>();
  private readonly previous = new Map<string, Y.ID>();
  /** Columns changed places, so a row that is still on its way has its cells in the old order. */
  columns = false;

  get size() {
    return this.next.size;
  }

  /** False when the receipt is no move; then nothing of it leads anywhere. */
  learn(text: Y.Text, { patches, moved }: SharedTextStructuralHistory): boolean {
    const found: (() => void)[] = [];
    for (let index = 0; index < patches.length; index++) {
      const patch = patches[index]!;
      if (patch.recreate) {
        const [old, now] = [segmentsOf(patch.removed), segmentsOf(patch.inserted)];
        if (old.length !== 2 || now.length !== 2 || !this.owns(patch, patch)) return false;
        found.push(() => {
          this.columns = true;
          this.cell(patch, old[0]!, patch, now, 1);
          this.cell(patch, old[1]!, patch, now, 0);
          // The pipe is the edge of both cells, and they changed sides.
          this.character(patch, old[1]!.at - 1, [this.newId(patch, now[1]!.at - 1)], {
            front: this.edge(patch, now, 1, "end"),
            behind: this.edge(patch, now, 0, "start"),
          });
        });
        continue;
      }
      const other = patches[++index];
      const [gone, came] = patch.removed ? [patch, other] : [other, patch];
      if (!gone || !came || gone.inserted || came.removed || came.recreate || gone.recreate || !this.owns(gone, came)) return false;
      const [old, now] = [segmentsOf(gone.removed), segmentsOf(came.inserted)];
      const same = ({ text }: { text: string }, at: number) => {
        const other = now[at]!.text;
        return text === other || (text.trim().startsWith("=") && other.trim().startsWith("="));
      };
      if (old.length !== now.length || !old.every(same)) return false;
      found.push(() => {
        for (const [at, segment] of old.entries()) {
          this.cell(gone, segment, came, now, at);
          if (at) this.character(gone, segment.at - 1, [this.newId(came, now[at]!.at - 1)]);
        }
        const first = this.next.get(keyOf(this.oldId(gone, 0)));
        if (first && /^[\r\n]/.test(gone.removed)) first.lineBreak = true;
        const last = this.next.get(keyOf(this.oldId(gone, gone.removed.length - 1)));
        if (last) last.end = true;
      });
    }
    for (const run of found) run();
    const client = patches.find((patch) => patch.added)?.added?.client;
    if (found.length && client !== undefined) for (const address of moved?.replaced ?? []) this.address(text, address, client);
    return found.length > 0;
  }

  /** An address in a formula that stayed where it is. The receipt knows its neighbors and who wrote the new one. */
  private address(text: Y.Text, { left, right, removed, inserted }: MovedAddress, client: number) {
    const [from, to] = [left, right].map((anchor) => (anchor ? textAnchorId(fromBase64(anchor)) : null));
    if (!from || !text.doc) return;
    const between: { id: Y.ID; deleted: boolean }[] = [];
    let item: Y.Item | null = Y.getItem(text.doc.store, from);
    let clock = from.clock + 1;
    for (; item; item = item.right, clock = item?.id.clock ?? 0) {
      const end = to && item.id.client === to.client && to.clock >= clock && to.clock < item.id.clock + item.length ? to.clock : null;
      for (; clock < (end ?? item.id.clock + item.length); clock++)
        between.push({ id: Y.createID(item.id.client, clock), deleted: item.deleted });
      if (end !== null) break;
    }
    const at = between.findIndex(({ id }) => id.client === client);
    const old = between.slice(Math.max(0, at - removed.length), Math.max(0, at));
    const now = between.slice(at, at + inserted.length).map(({ id }) => id);
    if (old.length !== removed.length || !old.every(({ deleted }) => deleted) || !now.length) return;
    for (const [index, { id }] of old.entries()) {
      const last = index === old.length - 1;
      const ids = now.slice(index, last ? undefined : index + 1);
      this.link(id, ids, ids.length ? {} : { front: { id: now.at(-1)!, before: false }, behind: { id: now.at(-1)!, before: false } });
    }
  }

  private owns(gone: Patch, came: Patch) {
    return (
      !!gone.removed &&
      gone.deleted.reduce((length, run) => length + run.length, 0) === gone.removed.length &&
      came.added?.length === came.inserted.length
    );
  }
  private oldId({ deleted }: Patch, at: number): Y.ID {
    for (const run of deleted) {
      if (at < run.length) return Y.createID(run.client, run.clock + at);
      at -= run.length;
    }
    throw new RangeError("A moved character lies outside its receipt");
  }
  private newId({ added }: Patch, at: number): Y.ID {
    return Y.createID(added!.client, added!.clock + at);
  }
  private character(gone: Patch, at: number, ids: Y.ID[], places?: Pick<Target, "front" | "behind">) {
    this.link(this.oldId(gone, at), ids, places);
  }
  private link(old: Y.ID, ids: Y.ID[], places: Partial<Pick<Target, "front" | "behind">> = {}) {
    const [front, behind] = [places.front ?? { id: ids[0]!, before: true }, places.behind ?? { id: ids.at(-1)!, before: false }];
    this.next.set(keyOf(old), { ids, front, behind });
    for (const id of ids) this.previous.set(keyOf(id), old);
  }
  /** The start or the end of a cell in its new line. An empty cell has nothing but the pipe beside it. */
  private edge(came: Patch, now: Segment[], index: number, side: "start" | "end"): Place {
    const { at, text } = now[index]!;
    if (text)
      return side === "start" ? { id: this.newId(came, at), before: true } : { id: this.newId(came, at + text.length - 1), before: false };
    return index ? { id: this.newId(came, at - 1), before: false } : { id: this.newId(came, at), before: true };
  }
  /** The content goes along as it is. The spaces around it belong to the place, and only lead to its edges. */
  private cell(gone: Patch, old: Segment, came: Patch, line: Segment[], index: number) {
    const now = line[index]!;
    const parts = (text: string) => {
      const content = text.trim();
      const lead = content ? text.length - text.trimStart().length : text.length;
      return { lead, content, trail: text.length - lead - content.length };
    };
    const [was, is] = [parts(old.text), parts(now.text)];
    const [oldStart, newStart] = [old.at + was.lead, now.at + is.lead];
    const space = (from: number, count: number, at: number, side: "start" | "end") => {
      if (count) return this.character(gone, from, [this.newId(came, at)]);
      const edge = this.edge(came, line, index, side);
      this.character(gone, from, [], { front: edge, behind: edge });
    };
    for (let at = 0; at < was.lead; at++) space(old.at + at, is.lead, now.at + Math.min(at, is.lead - 1), "start");
    for (let at = 0; at < was.trail; at++)
      space(oldStart + was.content.length + at, is.trail, newStart + is.content.length + Math.min(at, is.trail - 1), "end");
    // Only an address in a formula can differ. What changed in the middle replaces what was there.
    const [a, b] = [was.content, is.content];
    let start = 0;
    while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
    let end = 0;
    while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
    const middle = Array.from({ length: b.length - end - start }, (_, at) => this.newId(came, newStart + start + at));
    for (let at = 0; at < a.length; at++) {
      if (at < start) this.character(gone, oldStart + at, [this.newId(came, newStart + at)]);
      else if (at >= a.length - end) this.character(gone, oldStart + at, [this.newId(came, newStart + at - a.length + b.length)]);
      else {
        const last = at === a.length - end - 1;
        const ids = middle.slice(at - start, last ? undefined : at - start + 1);
        const place = { id: this.newId(came, newStart + b.length - end - 1), before: false };
        this.character(gone, oldStart + at, ids, ids.length ? undefined : { front: place, behind: place });
      }
    }
  }

  get(id: Y.ID) {
    return this.next.get(keyOf(id));
  }
  /** Where a place leads by now, through every later move. */
  follow(place: Place): Place {
    for (let next = this.get(place.id); next; next = this.get(place.id)) place = place.before ? next.front : next.behind;
    return place;
  }
  /** All characters that stand for this one now. */
  successors(id: Y.ID): Y.ID[] {
    return this.get(id)?.ids.flatMap((id) => this.successors(id)) ?? [id];
  }
  /** The character that a later one stands for, as the sender of the input knew it. */
  origin(id: Y.ID): Y.ID {
    for (let old = this.previous.get(keyOf(id)); old; old = this.previous.get(keyOf(id))) id = old;
    return id;
  }
  /** Old characters inside these ranges. */
  *within(clients: Map<number, { clock: number; len: number }[]>): Iterable<Y.ID> {
    for (const key of this.next.keys()) {
      const [client, clock] = key.split(":").map(Number) as [number, number];
      if (clients.get(client)?.some((range) => clock >= range.clock && clock < range.clock + range.len)) yield Y.createID(client, clock);
    }
  }
  /** Whether a later state is part of this input: then a deletion can be the one of the move itself. */
  knownTo(structs: readonly (Y.Item | Y.GC | Y.Skip)[]) {
    const clients = new Set(structs.filter((struct) => !(struct instanceof Y.Skip)).map((struct) => struct.id.client));
    return [...this.next.values()].some(({ ids }) => ids.some((id) => clients.has(id.client)));
  }
}

/**
 * The late input together with what leads it to where its cells stand now, as one update. `null`: this input needs a
 * person, because its cell is gone or nothing proves where it belongs. `update` is missing when nothing has to move.
 */
export const followMoves = (
  doc: Y.Doc,
  update: Uint8Array,
  crossed: readonly CrossedHistory[],
): { update?: Uint8Array; history?: SharedTextStructuralHistory } | null => {
  const moves = new Moves();
  const others = crossed.filter(({ history }) => !moves.learn(doc.getText(SHARED_TEXT_NAME), history));
  if (!moves.size) return null;
  /** The characters of cells that somebody deleted. What stands beside them belongs to other cells. */
  const deleted = others.flatMap(({ history }) => history.patches.flatMap((patch) => (patch.inserted ? [] : patch.deleted)));
  const isDeleted = ({ client, clock }: Y.ID) =>
    deleted.some((run) => run.client === client && clock >= run.clock && clock < run.clock + run.length);
  const decoded = Y.decodeUpdate(update);
  const removed = [...moves.within(decoded.ds.clients)];
  if (moves.knownTo(decoded.structs)) return null;
  const work = new Y.Doc();
  try {
    Y.applyUpdate(work, Y.encodeStateAsUpdate(doc));
    const text = work.getText(SHARED_TEXT_NAME);
    const before = Y.encodeStateVector(work);
    const known = Y.decodeStateVector(before);
    const isNew = (id: Y.ID) => id.clock >= (known.get(id.client) ?? 0);
    const finish = prepareIngressHistory(text);
    Y.applyUpdate(work, update);
    if (work.store.pendingStructs || work.store.pendingDs) return null;
    const patches: Patch[] = [];
    let fits = true;
    let led = false;
    const live = (id: Y.ID): number | null => {
      const item = Y.getItem(work.store, id);
      if (!(item instanceof Y.Item) || item.deleted) return null;
      return Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, id, 0), work, false)?.index ?? null;
    };

    work.transact(() => {
      // What the person took out of the old place goes out of the new one as well.
      const targets = removed.flatMap((id) => moves.successors(id));
      for (const id of targets) {
        const at = live(id);
        if (at === null) continue;
        text.delete(at, 1);
        led = true;
      }

      const anchors = new Map<string, Anchor>();
      /** What the input stands at: a moved character, or null when it stands right where it is. */
      const anchorOf = (item: Y.Item): Anchor => {
        const key = keyOf(item.id);
        const memo = anchors.get(key);
        if (memo !== undefined) return memo;
        anchors.set(key, null);
        // Yjs can have joined it with what the same person wrote right before it, and that is known already.
        const old = (known.get(item.id.client) ?? 0) - item.id.clock;
        const origin = old > 0 ? Y.createID(item.id.client, item.id.clock + old - 1) : item.origin;
        // An own letter in front of it already says that it stays.
        const found = look(origin, false) ?? (origin && isNew(origin) ? null : look(item.rightOrigin, true));
        anchors.set(key, found);
        return found;
      };
      /** The sender knew the new place already when the input names a character of it. */
      const isPlace = (id: Y.ID) => !sameId(moves.origin(id), id);
      /** The next moved character whose new one still stands. One that is gone counts only if there is no other. */
      const near = (id: Y.ID | null, before: boolean): Anchor => {
        const knows = id && isPlace(id);
        let found: Anchor = null;
        while (id) {
          const moved = moves.get(id);
          const item: Y.Item | null = Y.getItem(work.store, id);
          if (!(item instanceof Y.Item)) return found;
          if (moves.successors(id).some(isDeleted)) return { key: `${keyOf(id)}${before}`, place: { id, before }, end: false, gone: true };
          if (moved) {
            if (before && moved.lineBreak) return found;
            const end: boolean = !!moved.end || !!found?.end;
            const here: NonNullable<Anchor> = { key: `${keyOf(id)}${before}`, place: before ? moved.front : moved.behind, end };
            if (moves.successors(id).some((id) => live(id) !== null)) return here;
            found ??= { ...here, gone: true };
          } else {
            // Undo brings a word back in pieces, and the later ones stand behind the first.
            if (isNew(id)) return anchorOf(item);
            if (!item.deleted && (knows || !isPlace(id))) return found;
          }
          // A character that was gone before the move leads to what stood beside it.
          if (before) id = id.clock < item.id.clock + item.length - 1 ? Y.createID(id.client, id.clock + 1) : (item.right?.id ?? null);
          else id = id.clock > item.id.clock ? Y.createID(id.client, id.clock - 1) : (item.left?.lastId ?? null);
        }
        return found;
      };
      /** A character can be gone before a later move of its cell. What stood beside it then leads on. */
      const look = (id: Y.ID | null, before: boolean, seen = new Set<string>()): Anchor => {
        const found = near(id, before);
        if (!found?.gone) return found;
        const place = moves.follow(found.place);
        const key = keyOf(place.id);
        if (seen.has(key)) return found;
        const later = look(place.id, place.before, seen.add(key));
        return later ? { ...later, end: later.end || found.end } : found;
      };

      const groups: { anchor: NonNullable<Anchor>; text: string; ids: Y.ID[] }[] = [];
      for (const item of Y.getTypeChildren(text)) {
        const skip = Math.max(0, (known.get(item.id.client) ?? 0) - item.id.clock);
        if (item.deleted || skip >= item.length || !(item.content instanceof Y.ContentString)) continue;
        const anchor = anchorOf(item);
        if (!anchor) continue;
        const last = groups.at(-1);
        const group = last?.anchor.key === anchor.key ? last : { anchor, text: "", ids: [] };
        if (group !== last) groups.push(group);
        group.text += item.content.str.slice(skip);
        for (let at = skip; at < item.length; at++) group.ids.push(Y.createID(item.id.client, item.id.clock + at));
      }
      // From the last one on, so that two of them at one place keep their order.
      for (const { anchor, text: letters, ids } of groups.reverse()) {
        // Somebody deleted the cell after the move.
        if (anchor.gone && others.length) {
          fits = false;
          continue;
        }
        // A new row behind the last one stays there, also when that one moves up.
        if (anchor.end && /^[\r\n]/.test(letters)) continue;
        for (const id of ids) text.delete(live(id)!, 1);
        const place = moves.follow(anchor.place);
        const item = Y.getItem(work.store, place.id);
        const position = Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, place.id, 0), work, false);
        if (!(item instanceof Y.Item) || !position) throw new Error("The new place of a moved cell is unavailable");
        const index = position.index + (item.deleted || place.before ? 0 : 1);
        text.insert(index, letters);
        patches.push(...carried(text, letters, ids, index));
      }
      const rows = moves.columns ? orderNewRows(text, moves, isNew) : [];
      if (rows) patches.push(...rows);
      else fits = false;
    });
    if (!fits || extraCells(text) > extraCells(doc.getText(SHARED_TEXT_NAME))) return null;

    const final = Y.encodeStateAsUpdate(work, before);
    const validation = createStructuralIngressValidation(doc, final);
    try {
      if (!others.every(({ history, inverseSource }) => validation.check(history, inverseSource))) return null;
    } finally {
      validation.dispose();
    }
    // All of it stands where it belongs already.
    if (!led && !patches.length) return {};
    return { update: final, history: { ...finish(), patches } };
  } finally {
    work.destroy();
  }
};

const extraCells = (text: Y.Text) =>
  T.findTables(text.toString()).reduce(
    (sum, table) => sum + table.lines.reduce((count, line) => count + Math.max(0, line.cells.length - table.columns), 0),
    0,
  );

/** The receipt of letters that went along, so that the next ones behind them find them. */
const carried = (text: Y.Text, letters: string, ids: readonly Y.ID[], index: number): Patch[] => {
  const deleted: Patch["deleted"] = [];
  for (const id of ids) {
    const last = deleted.at(-1);
    if (last && last.client === id.client && last.clock + last.length === id.clock) last.length++;
    else deleted.push({ client: id.client, clock: id.clock, length: 1 });
  }
  const added = Y.createRelativePositionFromTypeIndex(text, index).item!;
  return [
    { left: null, right: null, removed: letters, inserted: "", added: null, deleted },
    {
      left: null,
      right: null,
      removed: "",
      inserted: letters,
      added: { client: added.client, clock: added.clock, length: letters.length },
      deleted: [],
    },
  ];
};

/** A row that somebody added before they knew of a moved column has its cells in the old order. They go below their titles. */
const orderNewRows = (text: Y.Text, moves: Moves, isNew: (id: Y.ID) => boolean): Patch[] | null => {
  const patches: Patch[] = [];
  const idAt = (at: number) => Y.createRelativePositionFromTypeIndex(text, at).item!;
  for (const table of T.findTables(text.toString()).reverse()) {
    const added = table.lines.slice(2).filter((line) => line.from > 0 && isNew(idAt(line.from - 1)));
    if (!added.length) continue;
    const now = table.lines[1]!.cells.map((cell) => idAt(cell.from + cell.text.indexOf("-")));
    const old = now.map((id) => moves.origin(id));
    if (now.every((id, column) => sameId(id, old[column]!))) continue;
    const places = placesOf(text, old);
    const order = old.map((_, column) => column).sort((a, b) => places[a]! - places[b]!);
    /** For each column of now, which one it was. */
    const was = old.map((_, column) => order.indexOf(column));
    for (const line of added.reverse()) {
      if (line.cells.length !== table.columns) return null;
      const spans = line.cells.map((_, column) => {
        const from = line.leadingPipe ? line.pipes[column]! + 1 : column ? line.pipes[column - 1]! + 1 : line.from;
        return { from, to: (line.leadingPipe ? line.pipes[column + 1] : line.pipes[column]) ?? line.to };
      });
      const cells = spans.map(({ from, to }) => ({
        text: text.toString().slice(from, to),
        ids: Array.from({ length: to - from }, (_, at) => idAt(from + at)),
      }));
      for (let column = spans.length - 1; column >= 0; column--) {
        if (was[column] === column) continue;
        const { from, to } = spans[column]!;
        const cell = cells[was[column]!]!;
        if (to > from) text.delete(from, to - from);
        if (!cell.text) continue;
        text.insert(from, cell.text);
        patches.push(...carried(text, cell.text, cell.ids, from));
      }
    }
  }
  return patches;
};

/** The order of characters in the document, also of those that are gone. */
const placesOf = (text: Y.Text, ids: readonly Y.ID[]): number[] => {
  const places = ids.map(() => 0);
  let at = 0;
  for (const item of Y.getTypeChildren(text)) {
    for (const [index, { client, clock }] of ids.entries())
      if (client === item.id.client && clock >= item.id.clock && clock < item.id.clock + item.length)
        places[index] = at + clock - item.id.clock;
    at += item.length;
  }
  return places;
};
