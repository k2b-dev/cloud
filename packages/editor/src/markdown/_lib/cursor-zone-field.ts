/**
 * Cursor-zone StateField — shared by editor decoration pipelines
 * that rebuild on doc changes OR when the cursor crosses a "zone"
 * boundary (entered, left, or moved between zones).
 *
 * # Two modes
 *
 * The field supports two operating modes:
 *
 *  - **Default mode** (no `incremental` option): rebuild on every
 *    doc change and every newly delivered syntax tree, rebuild on
 *    selection changes that cross a range boundary. Used by
 *    image/link extensions whose `build` already walks the syntax
 *    tree incrementally — a full call is cheap.
 *
 *  - **Incremental mode** (with `incremental.changesMightAffectSyntax`):
 *    on doc change, skip the rebuild when the doc has no relevant
 *    marker syntax AND the change doesn't introduce any, OR when
 *    the existing ranges are unaffected by the change. A newly
 *    delivered syntax tree always rebuilds, also when it arrives
 *    with a doc change that carries it past its old end. Used by
 *    extensions whose `build` does a full `doc.toString() +
 *    regex.matchAll()` pass (katex, tag-pill) — those
 *    rebuilds are expensive enough to be worth gating.
 *
 * Each caller (images, links, tag-pill, info-blocks, katex) tracks
 * the source-byte ranges where editing should reveal raw markdown
 * source instead of the rendered widget. Without the cursor-zone
 * gate, every plain cursor move through prose would re-walk the
 * syntax tree / re-scan the doc text — visibly laggy on long notes.
 *
 * # State shape
 *
 * Callers return `{ decorations, ranges, hasSyntax? }` from `build`.
 * `hasSyntax` only matters in incremental mode; default mode
 * ignores it.
 *
 * NOTE: `tables.ts` does NOT use this helper — its state carries
 * an extra cached `blockWidgetDecorations` field that doesn't fit
 * the standard shape.
 */
import { forceParsing, syntaxTree } from "@codemirror/language";
import type { EditorSelection, EditorState, Extension, SelectionRange, Transaction } from "@codemirror/state";
import { Prec, StateEffect, StateField } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { Decoration, EditorView, keymap, ViewPlugin } from "@codemirror/view";

export type CursorZoneRange = { from: number; to: number };

export type CursorZoneState = {
  decorations: DecorationSet;
  /** Optional subset of replacement decorations that should behave
   *  atomically for cursor movement. Use this for block widgets that
   *  hide source text; it prevents CM from resolving mouse/vertical
   *  navigation into the replaced source range. */
  atomicDecorations?: DecorationSet;
  /** Source-byte ranges where the cursor "activates" the source
   *  (i.e. hides the widget so the user can edit raw markdown). */
  ranges: CursorZoneRange[];
  /** Incremental mode only: `true` if the doc currently contains
   *  any relevant marker syntax. Lets the field skip the rebuild
   *  when both this AND the per-change predicate return falsy. */
  hasSyntax?: boolean;
};

export type IncrementalOptions = {
  /** Cheap predicate run on every doc-change transaction. Returns
   *  `true` if the inserted text OR a small window around the
   *  change might introduce / remove relevant marker syntax.
   *
   *  Bias: when in doubt, return `true` — a false positive only
   *  costs a rebuild (back to baseline). A false negative leaves
   *  decorations stale, so the predicate MUST be conservative. */
  changesMightAffectSyntax: (tr: Transaction) => boolean;
};

/** No selection (an editor without focus) intersects nothing. */
export const selectionIntersectsRange = (selection: SelectionRange | undefined, from: number, to: number): boolean => {
  if (!selection) return false;
  if (selection.empty) return selection.from >= from && selection.to <= to;
  return selection.from < to && selection.to > from;
};

export const isPointerSelectionTransaction = (tr: Transaction): boolean =>
  !tr.docChanged && !!tr.selection && tr.isUserEvent("select.pointer");

/** True when a transaction changed the document or delivered a new syntax tree.
 *  CodeMirror parses a long note in steps and hands each further part of the tree
 *  over in a transaction without a document change, so a decoration field that
 *  reads the tree must rebuild on both. Selection and focus transactions keep the
 *  same tree and stay cheap. */
export const treeOrDocChanged = (tr: Transaction): boolean => tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);

export const refreshMarkdownDecorationsEffect = StateEffect.define<void>();

export const pointerSelectionHoldEffect = StateEffect.define<boolean>();

/** Marks the selection of its transaction as placed by a person, for a control that shows a block's source in an editor
 *  that cannot take focus, such as a read-only note. */
export const placeMarkdownCaret = StateEffect.define<void>();

const markdownBlurEffect = StateEffect.define<void>();

const pressHeld = (tr: Transaction) => tr.state.field(pointerSelectionHeld, false) === true;

/** Something the person did in the editor: set or moved the selection, typed, deleted, undid or redid. */
const personActs = (tr: Transaction) => ["select", "input", "delete", "undo", "redo", "move"].some((event) => tr.isUserEvent(event));

/** A press that acted while its button is still down: it counts from the refresh after the release, like its selection. */
const actAwaitingRelease = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    if (tr.effects.some((effect) => effect.is(markdownBlurEffect) || effect.is(refreshMarkdownDecorationsEffect))) value = false;
    return value || (personActs(tr) && pressHeld(tr));
  },
});

/** Tells, from an edit until everything that it moves has moved, whether the focus is still inside the editor. A letter
 *  below a table becomes a cell of it, and the focus follows the caret into that cell: the person writes on, so this is
 *  no leaving. Without it, the block around the table would close over the cell and the next letters would be lost. */
const editTakesFocus = StateField.define<{ along: () => boolean }>({
  create: () => ({ along: () => false }),
  update: (value, tr) => (tr.docChanged ? { along: () => false } : value),
  provide: (field) =>
    EditorView.updateListener.of(({ docChanged, state, view }) => {
      if (!docChanged || !view.hasFocus) return;
      const edit = state.field(field);
      edit.along = () => !view.hasFocus && view.contentDOM.contains(view.dom.ownerDocument.activeElement);
      queueMicrotask(() => {
        // CodeMirror tells a change of the focus only later. An empty update tells it now, as part of this edit.
        if (edit.along()) view.update([]);
        edit.along = () => false;
      });
    }),
});

/** Whether the person is editing in the editor: they acted in it (a press, a key that moves the caret, typing) since
 *  it last lost focus, or a control placed the caret in an editor that cannot take focus. Focus alone is not enough:
 *  a note that the app focuses on open, or that regains focus from a dialog or another window, shows every block
 *  formatted and no `#` before its title, the same as the server render. The block last edited renders again once
 *  focus leaves, unless an edit takes it along. Only blur is reported as a focus transaction, so focus moves between the
 *  editor and its own sheets and cells stay plain updates. Each decoration that reveals Markdown source brings this
 *  field along. */
export const markdownEditorFocused: StateField<boolean> = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    if (tr.effects.some((effect) => effect.is(markdownBlurEffect))) return false;
    if (tr.effects.some((effect) => effect.is(placeMarkdownCaret))) return true;
    if (tr.effects.some((effect) => effect.is(refreshMarkdownDecorationsEffect)) && tr.startState.field(actAwaitingRelease, false) === true)
      return true;
    return value || (personActs(tr) && !pressHeld(tr));
  },
  provide: (field) => [
    actAwaitingRelease,
    editTakesFocus,
    EditorView.focusChangeEffect.of((state, focusing) =>
      !focusing && !state.field(editTakesFocus).along() && (state.field(field) || state.field(actAwaitingRelease))
        ? markdownBlurEffect.of()
        : null,
    ),
  ],
});

/** The selection Markdown reveals its source around, or `null` while the person is not editing in the editor. */
export const revealedSelection = (state: EditorState): EditorSelection | null =>
  state.field(markdownEditorFocused, false) === false ? null : state.selection;

/** True while a mouse or pen button is down in the editor. Revealing Markdown then would move the text under the
 *  pointer mid-drag, so selection-driven decorations wait for the refresh after release. */
export const pointerSelectionHeld = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(refreshMarkdownDecorationsEffect)) return false;
      if (effect.is(pointerSelectionHoldEffect)) value = effect.value;
    }
    return value;
  },
});

export const holdsDecorations = (tr: Transaction): boolean =>
  tr.startState.field(pointerSelectionHeld, false) === true &&
  tr.state.field(pointerSelectionHeld, false) === true &&
  isPointerSelectionTransaction(tr);

/** True when decorations that follow the selection must rebuild although it may not have moved: an explicit refresh, or
 *  the person starting or stopping to edit. A press waits for the refresh after its release, like its selection. */
export const refreshesMarkdownDecorations = (tr: Transaction): boolean =>
  tr.effects.some((effect) => effect.is(refreshMarkdownDecorationsEffect)) ||
  (tr.startState.field(markdownEditorFocused, false) !== tr.state.field(markdownEditorFocused, false) && !pressHeld(tr));

export const initialMarkdownDecorationRefreshExtension = (): Extension =>
  ViewPlugin.fromClass(
    class {
      private raf: number | null = null;
      private attempts = 0;

      constructor(private view: EditorView) {
        this.schedule();
      }

      private schedule() {
        this.raf = window.requestAnimationFrame(() => {
          this.raf = null;
          this.attempts += 1;
          // Markdown parsing is viewport/background-driven. Force the parse
          // to the end after mount so syntax-tree based widgets don't stay raw
          // until the parser reaches them. forceParsing hands a newer tree over
          // in a transaction, and every tree-based field rebuilds on it.
          const parsed = forceParsing(this.view, this.view.state.doc.length, 50);
          if (!parsed && this.attempts < 4) this.schedule();
        });
      }

      destroy() {
        if (this.raf !== null) window.cancelAnimationFrame(this.raf);
      }
    },
  );

export const pointerSelectionMarkdownRefreshExtension = (): Extension => [
  pointerSelectionHeld,
  ViewPlugin.fromClass(
    class {
      private timeout: number | null = null;

      constructor(private view: EditorView) {
        view.contentDOM.addEventListener("pointerdown", this.onPointerDown);
        document.addEventListener("pointerup", this.onPointerDone);
        document.addEventListener("pointercancel", this.onPointerDone);
      }

      private onPointerDown = (event: PointerEvent) => {
        // Native touch selection must keep working on phones, without a hold.
        if (event.pointerType === "touch" || event.button !== 0) return;
        if (this.timeout !== null) window.clearTimeout(this.timeout);
        this.timeout = null;
        this.view.dispatch({ effects: pointerSelectionHoldEffect.of(true) });
      };

      private onPointerDone = () => {
        if (!this.view.state.field(pointerSelectionHeld) || this.timeout !== null) return;
        this.timeout = window.setTimeout(() => {
          this.timeout = null;
          this.view.dispatch({ effects: refreshMarkdownDecorationsEffect.of() });
        }, 0);
      };

      destroy() {
        this.view.contentDOM.removeEventListener("pointerdown", this.onPointerDown);
        document.removeEventListener("pointerup", this.onPointerDone);
        document.removeEventListener("pointercancel", this.onPointerDone);
        if (this.timeout !== null) window.clearTimeout(this.timeout);
      }
    },
  ),
];

export const blockWidgetLineNavigationExtension = <T>(
  field: StateField<T>,
  getBlockDecorations: (value: T) => DecorationSet | undefined,
): Extension => {
  const findWidgetRange = (set: DecorationSet | undefined, from: number, to: number): CursorZoneRange | null => {
    let found: CursorZoneRange | null = null;
    set?.between(from, to, (decoFrom, decoTo) => {
      found = { from: decoFrom, to: decoTo };
      return false;
    });
    return found;
  };

  const navigateLine = (view: EditorView, dir: -1 | 1, extend: boolean): boolean => {
    const value = view.state.field(field, false);
    if (!value) return false;
    const blockDecorations = getBlockDecorations(value);
    if (!blockDecorations || blockDecorations === Decoration.none) return false;

    const sel = view.state.selection.main;
    const caretLine = view.state.doc.lineAt(sel.head);
    const caretCol = sel.head - caretLine.from;
    let targetLineNumber = caretLine.number + dir;
    let skippedWidget = false;

    while (targetLineNumber >= 1 && targetLineNumber <= view.state.doc.lines) {
      const line = view.state.doc.line(targetLineNumber);
      const widget = findWidgetRange(blockDecorations, line.from, line.to);
      if (!widget) break;
      skippedWidget = true;
      const widgetStartLine = view.state.doc.lineAt(widget.from).number;
      const widgetEndLine = view.state.doc.lineAt(widget.to).number;
      targetLineNumber = dir < 0 ? widgetStartLine - 1 : widgetEndLine + 1;
    }
    if (!skippedWidget) return false;

    const target =
      targetLineNumber < 1
        ? 0
        : targetLineNumber > view.state.doc.lines
          ? view.state.doc.length
          : view.state.doc.line(targetLineNumber).from + Math.min(caretCol, view.state.doc.line(targetLineNumber).length);

    view.dispatch({
      selection: extend ? { anchor: sel.anchor, head: target } : { anchor: target },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };

  return Prec.highest(
    keymap.of([
      { key: "ArrowUp", run: (view) => navigateLine(view, -1, false) },
      { key: "Shift-ArrowUp", run: (view) => navigateLine(view, -1, true) },
      { key: "ArrowDown", run: (view) => navigateLine(view, 1, false) },
      { key: "Shift-ArrowDown", run: (view) => navigateLine(view, 1, true) },
    ]),
  );
};

/** Identity of the range the cursor currently sits inside, or
 *  `null` if it sits outside all ranges. A cursor-only transaction
 *  needs a rebuild only when this answer changes. */
const cursorKey = (state: EditorState, ranges: CursorZoneRange[]): string | null => {
  const cursor = revealedSelection(state)?.main;
  if (ranges.length === 0 || !cursor) return null;
  const hits: number[] = [];
  for (const r of ranges) {
    if (selectionIntersectsRange(cursor, r.from, r.to)) hits.push(r.from);
  }
  return hits.length > 0 ? hits.sort((a, b) => a - b).join(",") : null;
};

const intersectsAnyRange = (ranges: CursorZoneRange[], from: number, to: number): boolean =>
  ranges.some((r) => (from >= r.from && from < r.to) || (to > r.from && to <= r.to) || (from <= r.from && to >= r.to));

/** True if any of the transaction's changed regions intersects (or
 *  touches the boundary of) one of `ranges`. Pre-change positions
 *  are used because `ranges` haven't been mapped through `tr` yet. */
const changesIntersectRanges = (tr: Transaction, ranges: CursorZoneRange[]): boolean => {
  if (ranges.length === 0) return false;
  let intersects = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (intersects) return;
    intersects = intersectsAnyRange(ranges, fromA, toA) || ranges.some((r) => fromA === r.from || fromA === r.to);
  });
  return intersects;
};

/** Map pre-change ranges through a transaction's changes so they
 *  reflect the post-change document. `from` biases right, `to`
 *  biases left — keeps the range tight around the original span. */
const mapRanges = (tr: Transaction, ranges: CursorZoneRange[]): CursorZoneRange[] =>
  ranges
    .map((r) => ({
      from: tr.changes.mapPos(r.from, 1),
      to: tr.changes.mapPos(r.to, -1),
    }))
    .filter((r) => r.from < r.to);

/** True when a doc change also carried the syntax tree past the end of the previous,
 *  partial tree. CodeMirror parses up to the viewport while it applies an edit, so an
 *  edit after a jump into the unparsed end of a long note can bring new code or math
 *  nodes that the incremental skip checks can't see. */
const treeGrewPastOldEnd = (tr: Transaction): boolean =>
  syntaxTree(tr.state).length > tr.changes.mapPos(syntaxTree(tr.startState).length, 1);

export const cursorZoneStateField = (
  build: (state: EditorState) => CursorZoneState,
  incremental?: IncrementalOptions,
): StateField<CursorZoneState> => {
  return StateField.define<CursorZoneState>({
    create: build,
    update(value, tr) {
      if (refreshesMarkdownDecorations(tr)) {
        return build(tr.state);
      }
      if (tr.docChanged) {
        if (incremental && !treeGrewPastOldEnd(tr)) {
          const decorations = value.decorations.map(tr.changes);
          const atomicDecorations = value.atomicDecorations?.map(tr.changes);
          const mightAffect = incremental.changesMightAffectSyntax(tr);
          // No syntax anywhere AND change doesn't introduce any →
          // nothing to scan, just keep an empty state.
          if (!value.hasSyntax && !mightAffect) {
            return { decorations, atomicDecorations, ranges: [], hasSyntax: false };
          }
          // Have syntax, change misses the ranges AND introduces
          // no new markers → keep current decorations, just remap
          // range positions through the change.
          if (value.hasSyntax && !changesIntersectRanges(tr, value.ranges) && !mightAffect) {
            return {
              decorations,
              atomicDecorations,
              ranges: mapRanges(tr, value.ranges),
              hasSyntax: true,
            };
          }
        }
        return build(tr.state);
      }
      if (treeOrDocChanged(tr)) return build(tr.state);
      if (holdsDecorations(tr)) return value;
      if (!tr.selection) return value;
      const oldKey = cursorKey(tr.startState, value.ranges);
      const newKey = cursorKey(tr.state, value.ranges);
      if (oldKey === newKey) return value;
      return build(tr.state);
    },
    provide(field) {
      return [
        EditorView.decorations.from(field, (v) => v.decorations),
        EditorView.atomicRanges.of((view) => view.state.field(field).atomicDecorations ?? Decoration.none),
        markdownEditorFocused,
      ];
    },
  });
};
