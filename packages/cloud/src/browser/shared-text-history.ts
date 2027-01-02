import * as T from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import { captureTextAnchor, resolveTextAnchor } from "../shared-text/anchors";
import { captureTableFocus, resolveTableFocus, TableActionRejectedError, type TableFocusWitness } from "../shared-text/table-actions";
import { textPrint } from "../shared-text/text-print";
import type { validateNativeHistory } from "./shared-text-history-validation";

export type SharedTextInverseRequest = {
  action: "undo" | "redo";
  receiptCursor: string;
  actionId: string;
  applied: Promise<void>;
  cancel: (reason: unknown) => void;
};
type NativeFrame = Y.UndoManager["undoStack"][number];
type CellBoundary = { focus: TableFocusWitness; left: Uint8Array | null; right: Uint8Array };
type Boundary = { left: Uint8Array | null; right: Uint8Array | null; cell?: CellBoundary };
type Native = {
  item: NativeFrame;
  boundaries: Boundary[];
  liveInsertions: NativeFrame["insertions"];
  baseline: Uint8Array | null;
};
type Edit = { at: number; removed: string; inserted: string };
/** The edits of a step in their order, the text that they left behind, and which transactions they were. */
type Written = { edits: Edit[]; after: { text: string } | { print: string }; first: number; last: number };
/** Without `native`, the manager does not know the step, because its edits were done backwards here. */
type TextFrame = { kind: "text"; native: Native | null; written: Written | null; refused?: true };
type Frame = TextFrame | { kind: "structure"; cursor: string; refused?: true };

// UndoManager deliberately skips effectless native frames. A remote structural
// deletion can make an earlier typing frame effectless; reject it before a
// native call can silently consume the next independent step as well.
const hasUncovered = (wanted: NativeFrame["insertions"], excluded: NativeFrame["insertions"]): boolean => {
  for (const [client, ranges] of wanted.clients) {
    const removed = excluded.clients.get(client) ?? [];
    for (const range of ranges) {
      let clock = range.clock;
      for (const deletion of removed) {
        if (deletion.clock + deletion.len <= clock) continue;
        if (deletion.clock > clock) break;
        clock = Math.max(clock, deletion.clock + deletion.len);
        if (clock >= range.clock + range.len) break;
      }
      if (clock < range.clock + range.len) return true;
    }
  }
  return false;
};

/**
 * The supplied manager owns ordinary input only. Structural receipts are remote
 * and their inverses are authorized by the server. Hosts route every history
 * entry point through this controller, including native editor key bindings.
 */
/** How long a step that the server has to take back waits for the own letters before it. */
const LETTERS_MS = 3_000;

/** `synced`: whether the server has every own letter. Without it, the server takes a table action back right away. */
export const createSharedTextActionHistory = (
  doc: Y.Doc,
  history: Y.UndoManager,
  onChange?: () => void,
  onRetainedColumn?: () => void,
  synced: () => boolean = () => true,
) => {
  const undo: Frame[] = [],
    redo: Frame[] = [];
  const remote = {};
  const text = doc.getText("codemirror");
  let deletedBoundaries: Boundary[] = [];
  let receiving = false;
  const backwards = {};
  let now = text.toString();
  let transactions = 0;
  let lastEdits: Edit[] = [];
  const written = (): Written => ({ edits: lastEdits, after: { text: now }, first: transactions, last: transactions });
  /** One edit out of two where the second goes on at the end of the first. */
  const append = (edits: Edit[], next: Edit) => {
    const last = edits.at(-1);
    if (last && last.at + last.inserted.length === next.at)
      edits[edits.length - 1] = { at: last.at, removed: last.removed + next.removed, inserted: last.inserted + next.inserted };
    else edits.push(next);
  };
  /** One step out of two, unless something else was written between them. */
  const join = (a: Written | null, b: Written | null): Written | null => {
    if (!a || !b || b.first !== a.last + 1) return null;
    const edits = [...a.edits];
    for (const edit of b.edits) append(edits, edit);
    return { ...b, edits, first: a.first };
  };
  /** Only the last step keeps the whole text that it left behind. */
  const push = (stack: Frame[], frame: Frame) => {
    const last = stack.at(-1);
    if (last?.kind === "text" && last.written && "text" in last.written.after)
      last.written = { ...last.written, after: { print: textPrint(last.written.after.text) } };
    stack.push(frame);
  };
  /** The text before the step, when the document reads again as the step left it. */
  const textBefore = ({ written }: TextFrame): string | null => {
    if (!written) return null;
    const { after, edits } = written;
    if ("text" in after ? after.text !== now : after.print !== textPrint(now)) return null;
    let source = now,
      end = source.length,
      behind: string[] = [];
    const settle = () => {
      source = [source.slice(0, end), ...behind.reverse()].join("");
      end = source.length;
      behind = [];
    };
    for (const { at, removed, inserted } of edits.toReversed()) {
      // Usually every edit lies before the later one, so the text is put together only once.
      if (at + inserted.length > end) settle();
      behind.push(source.slice(at + inserted.length, end), removed);
      end = at;
    }
    settle();
    return source;
  };
  /**
   * A refused step stays, but the next call reaches the step before it. When only refused steps are left, they get
   * another try, because the text may have changed again.
   */
  const next = (stack: Frame[]) => stack.findLast((frame) => !frame.refused) ?? stack.at(-1);
  const natives = () => [...undo, ...redo].flatMap((frame) => (frame.kind === "text" && frame.native ? [frame.native] : []));
  /**
   * A table action also changes the addresses in formulas, `=D3` to `=E3`. When a person typed the old address, the new
   * one belongs to the same step of theirs: undoing the typing must not leave `E3` behind. Replaced text with table
   * syntax is a moved cell, not an address.
   */
  const adoptAddresses = (transaction: Y.Transaction) => {
    let removed: Y.ID[] = [],
      added: Y.ID[] = [],
      replaced = "";
    const ids = (item: Y.Item) => Array.from({ length: item.length }, (_, at) => Y.createID(item.id.client, item.id.clock + at));
    const settle = () => {
      if (removed.length && added.length && !/[|\\\r\n]/.test(replaced))
        added.forEach((id, at) => {
          const old = removed[at < added.length - 1 ? Math.min(at, removed.length - 1) : removed.length - 1]!;
          const native = natives().find((native) => includesRun(native.liveInsertions, old));
          if (!native) return;
          const own = Y.createDeleteSet();
          own.clients.set(id.client, [{ clock: id.clock, len: 1 }]);
          native.item.insertions = Y.mergeDeleteSets([native.item.insertions, own]);
          native.liveInsertions = Y.mergeDeleteSets([native.liveInsertions, own]);
        });
      removed = [];
      added = [];
      replaced = "";
    };
    for (const item of Y.getTypeChildren(text)) {
      const content = item.content;
      const isNew = item.id.clock >= (transaction.beforeState.get(item.id.client) ?? 0);
      if (item.deleted ? isNew || !Y.isDeleted(transaction.deleteSet, item.id) : !isNew) {
        if (!item.deleted) settle();
        continue;
      }
      if (content instanceof Y.ContentString) replaced += content.str;
      (item.deleted ? removed : added).push(...ids(item));
    }
    settle();
  };
  // One public text observer captures surviving identities, before the native
  // manager emits stack-item-added/updated in afterTransaction. Metadata lives
  // only on reachable frames, and disappears with clear/dispose.
  const observe = (event: Y.YTextEvent) => {
    if (receiving) adoptAddresses(event.transaction);
    deletedBoundaries = [];
    lastEdits = [];
    transactions++;
    const before = now;
    const parts: string[] = [];
    let read = 0;
    let at = 0;
    // Content neighbors may be removed/restored by another native manager.
    // Relax only inside the SAME still-live physical cell scaffold, never for
    // an operation deleting table syntax (including delimiter escapes) or a
    // vanished row/column. Reviving a backslash can escape a still-live pipe.
    // Y.Text's changes.deleted is always empty. Its public transaction delete
    // set is the actual deleted content, before transaction cleanup/GC.
    let contentOnly = true;
    Y.iterateDeletedStructs(event.transaction, event.transaction.deleteSet, (item) => {
      if (!(item instanceof Y.Item)) {
        contentOnly = false;
        return;
      }
      if (item.parent !== text) return;
      const content = item.content;
      if (!(content instanceof Y.ContentString) || ["|", "\\", "\n", "\r"].some((value) => content.str.includes(value)))
        contentOnly = false;
    });
    const tables = contentOnly && event.delta.some((delta) => delta.delete) ? T.findTables(text.toString()) : [];
    const captureCell = (at: number): CellBoundary | undefined => {
      for (const table of tables) {
        const index = table.lines.findIndex((line) => at >= line.from && at <= line.to);
        if (index < 0 || index === 1) continue;
        const line = table.lines[index]!;
        for (let column = 0; column < table.columns; column++) {
          const left = line.leadingPipe ? line.pipes[column] : column === 0 ? line.from - 1 : line.pipes[column - 1];
          const right = (line.leadingPipe ? line.pipes[column + 1] : line.pipes[column]) ?? line.to;
          if (left === undefined || at <= left || at > right || right >= text.length) continue;
          try {
            const row = index === 0 ? 0 : index - 1;
            return {
              focus: captureTableFocus(text, {
                tableFrom: table.from,
                rowFrom: line.from,
                columnFrom: table.lines[0]!.cells[column]!.from,
                row,
                column,
              }),
              left: left < 0 ? null : captureTextAnchor(text, left),
              right: captureTextAnchor(text, right),
            };
          } catch {
            return undefined;
          }
        }
      }
      return undefined;
    };
    for (const delta of event.delta) {
      if (delta.retain) {
        at += delta.retain;
        parts.push(before.slice(read, read + delta.retain));
        read += delta.retain;
      }
      if (delta.insert) {
        const inserted = typeof delta.insert === "string" ? delta.insert : "\ufffc";
        append(lastEdits, { at, removed: "", inserted });
        parts.push(inserted);
        at += inserted.length;
      }
      if (delta.delete) {
        append(lastEdits, { at, removed: before.slice(read, read + delta.delete), inserted: "" });
        read += delta.delete;
        deletedBoundaries.push({
          left: at > 0 ? captureTextAnchor(text, at - 1) : null,
          right: at < text.length ? captureTextAnchor(text, at) : null,
          cell: captureCell(at),
        });
      }
    }
    now = [...parts, before.slice(read)].join("");
  };
  text.observe(observe);
  const available = (boundary: Boundary, native: Native) => {
    const left = boundary.left ? resolveTextAnchor(text, boundary.left) : -1;
    const right = boundary.right ? resolveTextAnchor(text, boundary.right) : text.length;
    const removedHere = (bytes: Uint8Array | null) => {
      const id = bytes && Y.decodeRelativePosition(bytes).item;
      return !!id && Y.isDeleted(native.item.deletions, id);
    };
    // Later edits merged into this SAME native frame may delete its earlier
    // boundary. Their newer outer boundary still protects the whole reversal.
    if ((left === null && !removedHere(boundary.left)) || (right === null && !removedHere(boundary.right))) {
      const cell = boundary.cell;
      const tables = cell ? T.findTables(text.toString()) : [];
      let target = cell && resolveTableFocus(text, cell.focus);
      if (cell && !target) {
        // Inserting a column on the left adds a delimiter BEFORE the original
        // hyphen; it does not replace that column. Native content history can
        // follow this insertion only while the original hyphen/right edge and
        // strict table/row witnesses survive. Server action witnesses stay fixed.
        const hyphen = resolveTextAnchor(text, cell.focus.column.hyphen);
        const oldLeft = resolveTextAnchor(text, cell.focus.column.left);
        for (const table of tables) {
          const separator = table.lines[1]!;
          const column = separator.cells.findIndex((cell) => hyphen !== null && hyphen >= cell.from && hyphen < cell.to);
          if (column < 0) continue;
          const left = separator.leadingPipe ? separator.pipes[column] : column === 0 ? table.lines[0]!.to : separator.pipes[column - 1];
          if (
            left === undefined ||
            oldLeft === null ||
            oldLeft > left ||
            (oldLeft !== table.lines[0]!.to && !separator.pipes.includes(oldLeft))
          )
            continue;
          target = resolveTableFocus(text, {
            ...cell.focus,
            column: { ...cell.focus.column, left: captureTextAnchor(text, left) },
          });
          if (target) break;
        }
      }
      const tableFrom = target?.tableFrom;
      const table = target && tables.find((table) => table.from === tableFrom);
      const line = table && target && T.gridLine(table, target.row);
      if (!cell || !target || !line) return false;
      const edgeLeft = line.leadingPipe ? line.pipes[target.column] : target.column === 0 ? line.from - 1 : line.pipes[target.column - 1];
      const edgeRight = (line.leadingPipe ? line.pipes[target.column + 1] : line.pipes[target.column]) ?? line.to;
      const oldLeft = cell.left ? resolveTextAnchor(text, cell.left) : -1;
      if (
        edgeLeft === undefined ||
        oldLeft === null ||
        oldLeft < line.from - 1 ||
        oldLeft > edgeLeft ||
        (oldLeft !== line.from - 1 && !line.pipes.includes(oldLeft)) ||
        resolveTextAnchor(text, cell.right) !== edgeRight
      )
        return false;
      // A deleted neighbor's ordinary fallback must still lie INSIDE that
      // original column and row. Merely finding a same-looking cell is unsafe.
      return [boundary.left, boundary.right].every((bytes) => {
        if (!bytes) return false;
        const position = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes), doc, false);
        return position?.type === text && position.index > edgeLeft && position.index <= edgeRight;
      });
    }
    if (left !== null && right !== null && right <= left) return false;
    if (boundary.left !== null || boundary.right !== null || !text.length) return true;
    // Whole-text replacements have no external boundaries. They are safe only
    // while all live replacement identities still belong to this frame.
    const first = Y.createRelativePositionFromTypeIndex(text, 0).item;
    if (!first) return false;
    let item: Y.Item | null = Y.getItem(doc.store, first);
    while (item) {
      if (
        !item.deleted &&
        item.countable &&
        !native.liveInsertions.clients
          .get(item.id.client)
          ?.some((run) => run.clock <= item!.id.clock && run.clock + run.len >= item!.id.clock + item!.length)
      )
        return false;
      item = item.right;
    }
    return true;
  };
  const includesRun = (set: NativeFrame["insertions"], id: Y.ID, length = 1) =>
    set.clients.get(id.client)?.some((run) => run.clock <= id.clock && run.clock + run.len >= id.clock + length) ?? false;
  const restoredAt = (id: Y.ID, created: NativeFrame["insertions"]) => {
    const at = (assoc: number) => Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, id, assoc), doc, true);
    const start = at(0),
      end = at(-1);
    // A deleted item's ordinary fallback resolves both associations to the same
    // gap. A real live native restoration resolves on either SIDE of its char.
    if (start?.type !== text || end?.type !== text || end.index !== start.index + 1) return null;
    const live = Y.createRelativePositionFromTypeIndex(text, start.index).item;
    return live && includesRun(created, live) ? { id: live, index: start.index } : null;
  };
  const refreshRestorations = (created: NativeFrame["insertions"]) => {
    if (!created.clients.size) return;
    for (const native of natives()) {
      for (const boundary of native.boundaries)
        for (const side of ["left", "right"] as const) {
          const bytes = boundary[side];
          if (!bytes || resolveTextAnchor(text, bytes) !== null) continue;
          const id = Y.decodeRelativePosition(bytes).item;
          const restored = id && restoredAt(id, created);
          if (restored) boundary[side] = captureTextAnchor(text, restored.index);
        }
      const next = Y.createDeleteSet();
      for (const [client, ranges] of native.liveInsertions.clients) {
        for (const range of ranges) {
          let clock = range.clock;
          const until = clock + range.len;
          while (clock < until) {
            const item = Y.getItem(doc.store, Y.createID(client, clock));
            const length = Math.min(until - clock, item.id.clock + item.length - clock);
            const first = restoredAt(Y.createID(client, clock), created);
            const last = restoredAt(Y.createID(client, clock + length - 1), created);
            const mapped =
              first &&
              last &&
              first.id.client === last.id.client &&
              last.id.clock === first.id.clock + length - 1 &&
              includesRun(created, first.id, length);
            const id = mapped ? first.id : Y.createID(client, clock);
            const target = next.clients.get(id.client) ?? [];
            target.push({ clock: id.clock, len: length });
            next.clients.set(id.client, target);
            clock += length;
          }
        }
      }
      native.liveInsertions = Y.mergeDeleteSets([next]);
    }
  };
  let disposed = false;
  let notifying = false;
  // Native events can run inside yCollab's EditorView.update. Host callbacks
  // may reconfigure that view through reactive UI state; never call them there.
  const notify = () => {
    if (notifying || disposed) return;
    notifying = true;
    queueMicrotask(() => {
      notifying = false;
      if (!disposed) onChange?.();
    });
  };
  let moving = false;
  /** What the server's answer that changes the text just now belongs to, if it is an own one. */
  let answering: "action" | "history" | null = null;
  let inverse: ((request: SharedTextInverseRequest) => Promise<void>) | undefined;
  let pending: { id: string; resolve(): void; reject(reason: unknown): void; direction?: "undo" | "redo"; frame?: Frame } | null = null;
  const added = ({ stackItem }: { stackItem: NativeFrame }) => {
    if (moving) return;
    push(undo, {
      kind: "text",
      native: {
        item: stackItem,
        boundaries: [...deletedBoundaries],
        liveInsertions: stackItem.insertions,
        baseline: Y.encodeStateVector(doc),
      },
      written: written(),
    });
    redo.length = 0;
    notify();
  };
  const updated = ({ stackItem }: { stackItem: NativeFrame }) => {
    if (moving) return;
    const frame = undo.findLast((frame) => frame.kind === "text" && frame.native?.item === stackItem);
    if (frame?.kind === "text" && frame.native) {
      frame.native.boundaries.push(...deletedBoundaries);
      frame.native.liveInsertions = stackItem.insertions;
      frame.written = join(frame.written, written());
    }
  };
  const cleared = ({ undoStackCleared, redoStackCleared }: { undoStackCleared: boolean; redoStackCleared: boolean }) => {
    if (moving) return;
    if (undoStackCleared) undo.length = 0;
    if (redoStackCleared) redo.length = 0;
    notify();
  };
  history.on("stack-item-added", added);
  history.on("stack-item-updated", updated);
  history.on("stack-cleared", cleared);
  // Existing input frames have no captured deletion context. Such restoration
  // is unavailable. Insertion-only Undo requires no pre-registration redone
  // chains; validation refuses unknown live correspondence before mutation.
  undo.push(
    ...history.undoStack.map((item) => ({
      kind: "text" as const,
      native: { item, boundaries: [], liveInsertions: item.insertions, baseline: null },
      written: null,
    })),
  );
  const cancel = (id: string, reason: unknown) => {
    if (pending?.id !== id) return;
    const action = pending;
    pending = null;
    action.reject(reason);
    notify();
  };
  const begin = (id: string, direction?: "undo" | "redo", frame?: Frame) => {
    if (disposed || pending || !id) throw new Error("A table action is unavailable or still awaiting its receipt");
    const applied = new Promise<void>((resolve, reject) => {
      pending = { id, resolve, reject, direction, frame };
    });
    void applied.catch(() => {});
    notify();
    return { applied, cancel: (reason: unknown) => cancel(id, reason) };
  };
  /** Whether the manager can take the step back, so that the text reads as `expected` where that is known. */
  const checkNative = (native: Native, expected: string | null, validate: typeof validateNativeHistory) => {
    const { item, boundaries, liveInsertions, baseline } = native;
    const restores = hasUncovered(item.deletions, item.insertions);
    if (restores && (!boundaries.length || boundaries.some((boundary) => !available(boundary, native))))
      throw new Error("The input history target is unavailable");
    if (!restores && !hasUncovered(liveInsertions, Y.createDeleteSetFromStructStore(doc.store)))
      throw new Error("The input history frame is unavailable");
    const candidate = validate(text, item, liveInsertions, baseline);
    if (expected !== null && candidate !== expected) throw new Error("The input history target is unavailable");
  };
  const moveNative = (direction: "undo" | "redo", { item, baseline }: Native): Native | null => {
    // Public UndoManager events preserve CodeMirror selection metadata. Never
    // pop another input frame if the referenced native step became unavailable.
    const stack = direction === "undo" ? history.undoStack : history.redoStack;
    // Refused steps above this one wait beside the stack.
    const above = stack.splice(stack.indexOf(item) + 1);
    try {
      if (!(direction === "undo" ? history.undo() : history.redo())) throw new Error("The input history frame could not be reversed");
    } finally {
      stack.push(...above);
    }
    const replacement = (direction === "undo" ? history.redoStack : history.undoStack).at(-1);
    return replacement ? { item: replacement, boundaries: [...deletedBoundaries], liveInsertions: replacement.insertions, baseline } : null;
  };
  /** Table actions write characters anew that the manager still looks for. The edits themselves lead back as well. */
  const moveBackwards = (direction: "undo" | "redo", { native, written }: TextFrame) => {
    const stack = direction === "undo" ? history.undoStack : history.redoStack;
    const index = native ? stack.indexOf(native.item) : -1;
    if (index >= 0) stack.splice(index, 1);
    doc.transact(() => {
      for (const { at, removed, inserted } of written?.edits.toReversed() ?? []) {
        if (inserted) text.delete(at, inserted.length);
        if (removed) text.insert(at, removed);
      }
    }, backwards);
  };
  const move = async (direction: "undo" | "redo") => {
    if (disposed || pending) return null;
    const from = direction === "undo" ? undo : redo,
      to = direction === "undo" ? redo : undo;
    const frame = next(from);
    if (!frame) return null;
    if (frame.refused) for (const other of from) delete other.refused;
    history.stopCapturing();
    if (frame.kind === "structure") {
      if (!inverse) throw new Error("Structural history requires an authorized inverse handler");
      const actionId = crypto.randomUUID();
      const action = begin(actionId, direction, frame);
      try {
        await inverse({ action: direction, receiptCursor: frame.cursor, actionId, ...action });
        await action.applied;
      } catch (error) {
        if (error instanceof TableActionRejectedError) frame.refused = true;
        action.cancel(error);
        throw error;
      }
      return frame;
    }
    const validation = await import("./shared-text-history-validation");
    if (disposed || pending || next(from) !== frame) throw new Error("The input history frame is unavailable");
    const expected = textBefore(frame);
    let { native } = frame;
    try {
      if (!native || !(direction === "undo" ? history.undoStack : history.redoStack).includes(native.item))
        throw new Error("The input history frame is unavailable");
      checkNative(native, expected, validation.validateNativeHistory);
    } catch (error) {
      if (expected === null) {
        frame.refused = true;
        throw error;
      }
      native = null;
    }
    moving = true;
    lastEdits = [];
    try {
      const replacement = native ? moveNative(direction, native) : null;
      if (!native) moveBackwards(direction, frame);
      from.splice(from.indexOf(frame), 1);
      push(to, { kind: "text", native: replacement, written: written() });
      if (replacement) refreshRestorations(replacement.item.insertions);
      notify();
      return frame;
    } finally {
      moving = false;
    }
  };
  const nextStructural = (direction: "undo" | "redo") => next(direction === "undo" ? undo : redo)?.kind === "structure";
  let turning: Promise<unknown> | undefined;
  let failures = 0;
  /** A person presses faster than the server answers. Each press is a step of its own, and a failure ends those after it. */
  const turn = (direction: "undo" | "redo") => {
    const before = failures;
    const run = async () => {
      if (failures !== before) return null;
      const until = Date.now() + LETTERS_MS;
      while (!disposed && nextStructural(direction) && !synced()) {
        if (Date.now() > until) throw new Error("The editor must finish synchronizing before changing the table structure");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return move(direction);
    };
    const step = turning ? turning.then(run, run) : run();
    turning = step;
    const end = () => {
      if (turning === step) turning = undefined;
    };
    step.then(end, () => {
      failures++;
      end();
    });
    return step;
  };
  type Arrival = { update: Uint8Array; actionId?: string; cursor?: string; retained?: boolean };
  /** A table action of the server, and everything after it, that waits for the own letters that crossed it. */
  let waiting: Arrival[] = [];
  const apply = ({ update, actionId, cursor, retained = false }: Arrival) => {
    Y.decodeUpdate(update);
    const action = pending?.id === actionId ? pending : null;
    if (action && !cursor) throw new Error("A structural receipt requires its retained cursor");
    // Probe causal coverage before mutating, so a receipt never resolves
    // while its target predecessors are still missing from this browser.
    if (action) {
      const probe = new Y.Doc();
      try {
        Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc));
        Y.applyUpdate(probe, update);
        if (probe.store.pendingStructs || probe.store.pendingDs) throw new Error("The table action is missing preceding updates");
      } finally {
        probe.destroy();
      }
    }
    history.stopCapturing();
    receiving = actionId !== undefined;
    answering = action ? (action.direction ? "history" : "action") : null;
    try {
      Y.applyUpdate(doc, update, remote);
    } finally {
      receiving = false;
      answering = null;
    }
    history.stopCapturing();
    if (!action) return;
    pending = null;
    if (action.direction) {
      const from = action.direction === "undo" ? undo : redo,
        to = action.direction === "undo" ? redo : undo;
      const index = from.indexOf(action.frame!);
      if (index >= 0) from.splice(index, 1);
      push(to, { kind: "structure", cursor: cursor! });
      if (retained && action.direction === "undo") onRetainedColumn?.();
    } else {
      push(undo, { kind: "structure", cursor: cursor! });
      redo.length = 0;
      // New structural input invalidates native Redo too. Public clear keeps
      // current typing Undo and releases its unreachable native metadata.
      moving = true;
      try {
        history.clear(false, true);
      } finally {
        moving = false;
      }
    }
    action.resolve();
    notify();
  };
  return {
    isRemoteOrigin: (value: unknown) => value === remote,
    hasPending: () => pending !== null,
    /** Whether a table action or an own undo or redo is still under way. */
    isBusy: () => pending !== null || turning !== undefined,
    /** True only while an own undo or redo changes the text, also one that the server wrote. False while it is on its way. */
    isUndoing: () => moving || answering === "history",
    /** True only while the answer to an own table action that is no undo or redo changes the text. */
    isAnswering: () => answering === "action",
    canUndo: () => !pending && undo.length > 0,
    canRedo: () => !pending && redo.length > 0,
    nextStructural,
    undoDepth: () => undo.length,
    redoDepth: () => redo.length,
    undo: () => turn("undo"),
    redo: () => turn("redo"),
    /**
     * Opens an undo step; the returned function closes it as one, also when a pause or another person's change came in
     * between. A table action in between keeps the steps apart.
     */
    groupUndo() {
      history.stopCapturing();
      const before = undo.at(-1);
      return () => {
        // Also when there is nothing to join: what comes next is a step of its own.
        history.stopCapturing();
        const start = before ? undo.indexOf(before) + 1 : 0;
        const frames = undo.slice(start).filter((frame) => frame.kind === "text");
        const steps = frames.flatMap(({ native }) => native ?? []);
        const first = steps[0];
        if (disposed || pending || (before && start === 0) || !first || steps.length < 2 || start + steps.length !== undo.length) return;
        first.item.insertions = Y.mergeDeleteSets(steps.map((step) => step.item.insertions));
        first.item.deletions = Y.mergeDeleteSets(steps.map((step) => step.item.deletions));
        first.liveInsertions = Y.mergeDeleteSets(steps.map((step) => step.liveInsertions));
        first.boundaries = steps.flatMap((step) => step.boundaries);
        const together = frames.map((frame) => frame.written).reduce(join);
        undo.length = start;
        push(undo, { kind: "text", native: first, written: together });
        history.undoStack.length -= steps.length - 1;
        notify();
      };
    },
    setInverseHandler(handler: (request: SharedTextInverseRequest) => Promise<void>) {
      inverse = handler;
    },
    begin(id: string) {
      return begin(id);
    },
    apply: (update: Uint8Array, actionId?: string, cursor?: string, retained = false) => apply({ update, actionId, cursor, retained }),
    /**
     * Applies what the server sent. A table action can write a cell anew while own letters for it are still on their way
     * (`unconfirmed`). It waits for them, with everything after it, until `settle`: then the cell moves with all of its
     * letters in one step, and none of them stands beside the cell in between. False while it waits.
     */
    receive(arrival: Arrival, unconfirmed: boolean): boolean {
      if (!waiting.length && !(unconfirmed && arrival.actionId !== undefined)) {
        apply(arrival);
        return true;
      }
      Y.decodeUpdate(arrival.update);
      waiting.push(arrival);
      return false;
    },
    isWaiting: () => waiting.length > 0,
    /** The server has all own letters. */
    settle() {
      if (!waiting.length) return;
      const arrived = waiting;
      waiting = [];
      const action = arrived.find(({ actionId }) => actionId !== undefined && actionId === pending?.id) ?? arrived[0]!;
      apply({ ...action, update: Y.mergeUpdates(arrived.map(({ update }) => update)) });
    },
    /** A new connection sends again what was not applied. */
    forgetWaiting() {
      waiting = [];
    },
    cancelPending(reason: unknown) {
      if (pending) cancel(pending.id, reason);
    },
    clear() {
      if (pending) cancel(pending.id, new Error("The editor history was cleared"));
      undo.length = redo.length = 0;
      deletedBoundaries = [];
      history.clear();
      notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pending) cancel(pending.id, new Error("The editor closed before the table action was confirmed"));
      text.unobserve(observe);
      deletedBoundaries = [];
      history.off("stack-item-added", added);
      history.off("stack-item-updated", updated);
      history.off("stack-cleared", cleared);
      undo.length = redo.length = 0;
    },
  };
};
