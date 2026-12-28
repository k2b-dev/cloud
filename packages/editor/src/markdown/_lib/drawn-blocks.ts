/**
 * The one rule for blocks that are drawn in place of their source: contents, lists of notes, charts, maps, data blocks,
 * formulas on lines of their own and diagrams.
 *
 * A block is drawn whatever the caret does. A click, an arrow key, Backspace or Delete marks it: the whole source is
 * then the selection, so copy, cut and other people's cursors work as with text. Only the button `</>`, and writing in the
 * source itself, show the source. Which sources are open is a state of this view and never part of the note.
 *
 * A kind (`BlockKind`) says where its blocks are and how each is drawn. The note is read again after every edit, and a
 * block keeps its element only when its source and its drawing are the same as before.
 */
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  Prec,
  type Range,
  type SelectionRange,
  StateEffect,
  StateField,
  type Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, type WidgetType } from "@codemirror/view";
import { tablesIn } from "@k2b/ui/text-editor";
import { markdownEditorFocused, placeMarkdownCaret, pointerSelectionHeld, treeOrDocChanged } from "./cursor-zone-field";
import { escapeHtml } from "./escape-html";
import { HtmlWidget } from "./html-widget";

/** How a block looks. Two equal drawings of the same source are one element on the page. */
export interface BlockDrawing {
  /** Classes of the block's element. */
  readonly className: string;
  /** What stands in the element, written as a string for the browser and the server alike. */
  html(): string;
  eq(other: BlockDrawing): boolean;
  /** The height of the element before it is drawn. */
  readonly estimatedHeight: number;
  /** Adds what the string cannot carry and returns what ends it. `from` tells where the block stands now. */
  connect?(element: HTMLElement, view: EditorView, from: () => number): () => void;
}

export type SourceBlock = {
  from: number;
  to: number;
  source: string;
  /** The kind and, if the block has one, the title: what a screen reader says. */
  name: string;
  /** The name of the button that shows the source. */
  showSource: string;
  drawing: BlockDrawing;
};

export type BlockKind = {
  find: (state: EditorState) => readonly SourceBlock[];
  /** Something else that the drawings are made from has changed. */
  changed?: (tr: Transaction) => boolean;
};

const texts = new WeakMap<Text, string>();
/** The text of a note, read once for everything that searches it. */
export const noteText = (doc: Text): string => {
  let text = texts.get(doc);
  if (text === undefined) {
    text = doc.toString();
    texts.set(doc, text);
  }
  return text;
};

const blockKinds = Facet.define<BlockKind>();

/** `asked`: opened with the button, so it stays until it is closed. Otherwise it closes when the caret leaves it. */
type OpenSource = { from: number; to: number; asked: boolean };
type BlocksState = {
  found: readonly SourceBlock[];
  drawn: readonly SourceBlock[];
  open: readonly OpenSource[];
  marked: readonly SourceBlock[];
  widgets: DecorationSet;
  sources: DecorationSet;
};

export const openSource = StateEffect.define<{ from: number; to: number }>();
const closeSource = StateEffect.define<{ from: number; to: number }>();

type Span = { from: number; to: number };
const touches = (span: Span, other: Span) => span.from <= other.to && span.to >= other.from;
const covers = (range: SelectionRange, block: Span) => range.from === block.from && range.to === block.to;
/** The selection lies in the source, and not around all of it. */
const inside = (range: SelectionRange, block: Span) =>
  range.empty
    ? range.from > block.from && range.from < block.to
    : range.from >= block.from && range.to <= block.to && !covers(range, block);

const toggleHtml = (label: string, pressed: boolean) =>
  `<button type="button" class="k2b-button k2b-icon-button" data-size="sm" data-variant="ghost" aria-label="${escapeHtml(label)}" aria-pressed="${pressed}"><span class="k2b-button__label"><i class="ti ti-code" aria-hidden="true"></i></span></button>`;

/** What keeps a press for itself inside a block: controls, a map, a diagram that is zoomed in and can be moved. */
const KEEPS_PRESS =
  'a, button, input, select, textarea, label, summary, canvas, [contenteditable="true"], [tabindex="0"]:not(.k2b-zoom-pan), .k2b-zoom-pan[data-zoomed]';

class BlockWidget extends HtmlWidget {
  private end?: () => void;

  constructor(
    readonly block: SourceBlock,
    private readonly marked: boolean,
  ) {
    super();
  }

  private draws(other: BlockWidget) {
    const { block } = this;
    return (
      other.block.source === block.source &&
      other.block.name === block.name &&
      other.block.showSource === block.showSource &&
      other.block.drawing.constructor === block.drawing.constructor &&
      other.block.drawing.eq(block.drawing)
    );
  }

  override eq(other: WidgetType) {
    return other instanceof BlockWidget && other.marked === this.marked && this.draws(other);
  }

  /** The mark is a class of the same element, so whatever is open or scrolled in the block stays. */
  override updateDOM(element: HTMLElement, _view: EditorView, from: WidgetType) {
    if (!(from instanceof BlockWidget) || !this.draws(from)) return false;
    element.classList.toggle("cm-drawn-block--marked", this.marked);
    return true;
  }

  override html() {
    const { drawing, name, showSource } = this.block;
    return `<div class="${drawing.className} cm-drawn-block${this.marked ? " cm-drawn-block--marked" : ""}" contenteditable="false" role="group" aria-label="${escapeHtml(name)}"><span class="cm-drawn-block__toggle">${toggleHtml(showSource, false)}</span>${drawing.html()}</div>`;
  }

  protected override connect(element: HTMLElement, view: EditorView) {
    const from = () => view.posAtDOM(element);
    const here = () => blockAt(view.state, from());
    element.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      const control = event.target instanceof Element ? event.target.closest(KEEPS_PRESS) : null;
      if (event.button !== 0 || view.state.readOnly || (control && element.contains(control))) return;
      event.preventDefault();
      const block = here();
      if (block) view.dispatch({ selection: whole(block), userEvent: "select.pointer" });
      view.focus();
    });
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || view.state.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      const block = here();
      if (block) view.dispatch({ selection: beside(view.state, block), scrollIntoView: true, userEvent: "select" });
      view.focus();
    });
    element.querySelector(".cm-drawn-block__toggle > button")!.addEventListener("click", () => {
      const block = here();
      if (!block) return;
      view.dispatch({ selection: { anchor: block.from }, effects: openSource.of(block), scrollIntoView: true });
      focusAfterToggle(view, block);
    });
    this.end = this.block.drawing.connect?.(element, view, from);
  }

  protected override disconnect() {
    this.end?.();
  }
  override ignoreEvent() {
    return true;
  }
  override get estimatedHeight() {
    return this.block.drawing.estimatedHeight;
  }
}

/** Rests on the first line of an open source, without taking room from its text. */
class SourceToggleWidget extends HtmlWidget {
  constructor(private readonly label: string) {
    super();
  }
  override eq(other: WidgetType) {
    return other instanceof SourceToggleWidget && other.label === this.label;
  }
  override html() {
    return `<span class="cm-block-source-toggle">${toggleHtml(this.label, true)}</span>`;
  }
  protected override connect(element: HTMLElement, view: EditorView) {
    const close = () => {
      const at = view.posAtDOM(element);
      const source = view.state.field(blocksField, false)?.open.find(({ from, to }) => from <= at && at <= to);
      if (source) closeBlock(view, source);
    };
    element.addEventListener("mousedown", (event) => event.stopPropagation());
    element.addEventListener("click", close);
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
  }
  override ignoreEvent() {
    return true;
  }
}

const sourceLine = Decoration.line({ class: "cm-block-source-line" });

/** The blocks that are marked: the selection is exactly one, or the caret of a person who acts here rests on its edge. */
const markedBlocks = (state: EditorState, drawn: readonly SourceBlock[]): readonly SourceBlock[] => {
  if (state.readOnly || drawn.length === 0) return [];
  const acts = state.field(markdownEditorFocused, false) === true;
  return state.selection.ranges.flatMap((range) =>
    drawn.filter((block) => (range.empty ? acts && touches(range, block) : covers(range, block))),
  );
};

const draw = (state: EditorState, found: readonly SourceBlock[], open: readonly OpenSource[]): BlocksState => {
  const drawn: SourceBlock[] = [];
  const sources: Range<Decoration>[] = [];
  let end = -1;
  for (const block of found) {
    // A drawn block hides what stands in its source, an open one does not.
    if (block.from < end) continue;
    if (!open.some((source) => source.from === block.from && source.to === block.to)) {
      drawn.push(block);
      end = block.to;
      continue;
    }
    const line = state.doc.lineAt(block.from);
    sources.push(
      sourceLine.range(line.from),
      Decoration.widget({ widget: new SourceToggleWidget(block.showSource), side: 1 }).range(line.to),
    );
  }
  const marked = markedBlocks(state, drawn);
  return {
    found,
    drawn,
    open,
    marked,
    widgets: Decoration.set(
      drawn.map((block) =>
        Decoration.replace({ widget: new BlockWidget(block, marked.includes(block)), block: true }).range(block.from, block.to),
      ),
    ),
    sources: Decoration.set(sources, true),
  };
};

const findBlocks = (state: EditorState): SourceBlock[] => {
  const found = state
    .facet(blockKinds)
    .flatMap((kind) => kind.find(state))
    .sort((a, b) => a.from - b.from || b.to - a.to);
  // The lines right below a table are its rows, whatever is in them.
  const tables = found.length > 0 ? tablesIn(state) : [];
  return found.filter((block) => !tables.some(({ from, to }) => from < block.from && block.from <= to));
};

/** Follows an open source through an edit to the block that holds it now. */
const follow = (tr: Transaction, source: OpenSource, found: readonly SourceBlock[]): OpenSource | null => {
  let from = tr.changes.mapPos(source.from, 1);
  let to = tr.changes.mapPos(source.to, -1);
  // All of it was replaced at once: the new text is still its source.
  if (from >= to) [from, to] = [tr.changes.mapPos(source.from, -1), tr.changes.mapPos(source.to, 1)];
  if (from >= to) return null;
  let best: SourceBlock | null = null;
  let shared = 0;
  for (const block of found) {
    const common = Math.min(block.to, to) - Math.max(block.from, from);
    if (common > shared) [best, shared] = [block, common];
  }
  if (best) return { from: best.from, to: best.to, asked: source.asked };
  // CodeMirror reads a long note in steps: a fence it has not reached yet is still there.
  return syntaxTree(tr.state).length < to ? { from, to, asked: source.asked } : null;
};

/** An edit of this person that says where the caret goes: typing, deleting, pasting, a command. Not undo or redo. */
const writes = (tr: Transaction) =>
  tr.docChanged && !!tr.selection && !tr.isUserEvent("undo") && !tr.isUserEvent("redo") && !tr.annotation(Transaction.remote);

const update = (value: BlocksState, tr: Transaction): BlocksState => {
  const { state } = tr;
  const kinds = state.facet(blockKinds);
  const again = treeOrDocChanged(tr) || kinds !== tr.startState.facet(blockKinds) || kinds.some((kind) => kind.changed?.(tr));
  const found = again ? findBlocks(state) : value.found;
  let open = again
    ? value.open.flatMap((source) => {
        const next = tr.docChanged ? follow(tr, source, found) : source;
        return next ? [next] : [];
      })
    : value.open;
  // An edit can join two open sources to one.
  if (again) open = open.filter((source, index) => open.findIndex(({ from }) => from === source.from) === index);
  for (const effect of tr.effects) {
    if (effect.is(closeSource)) open = open.filter(({ from }) => from !== effect.value.from);
    if (effect.is(openSource) && !open.some(({ from }) => from === effect.value.from))
      open = [...open, { from: effect.value.from, to: effect.value.to, asked: true }];
  }

  const { main } = state.selection;
  const written = writes(tr);
  // While a button is down nothing may move under the pointer; the update after its release comes back to it.
  if (written || state.field(pointerSelectionHeld, false) !== true) {
    if (open.some((source) => !source.asked && !touches(main, source)))
      open = open.filter((source) => source.asked || touches(main, source));
    const placed = tr.effects.some((effect) => effect.is(placeMarkdownCaret));
    const isNew = (block: SourceBlock) =>
      !value.drawn.some(({ from, source }) => source === block.source && tr.changes.mapPos(from, 1) === block.from);
    const shown = found.filter(
      (block) =>
        !open.some(({ from, to }) => from === block.from && to === block.to) &&
        (inside(main, block) || (main.empty && touches(main, block) && (placed || (written && isNew(block))))),
    );
    if (shown.length > 0) open = [...open, ...shown.map(({ from, to }) => ({ from, to, asked: false }))];
  }

  if (!again && open === value.open) {
    const marked = markedBlocks(state, value.drawn);
    if (marked.length === value.marked.length && marked.every((block, index) => block === value.marked[index])) return value;
  }
  return draw(state, found, open);
};

const NO_ATTRIBUTES = {};

const blocksField = StateField.define<BlocksState>({
  create(state) {
    const found = findBlocks(state);
    const { main } = state.selection;
    return draw(
      state,
      found,
      found.filter((block) => inside(main, block)).map(({ from, to }) => ({ from, to, asked: false })),
    );
  },
  update,
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.widgets),
    EditorView.decorations.from(field, (value) => value.sources),
    EditorView.atomicRanges.of((view) => view.state.field(field).widgets),
    EditorView.editorAttributes.from(field, (value) => (value.marked.length > 0 ? { class: "cm-block-marked" } : NO_ATTRIBUTES)),
  ],
});

/** Where sources are open in this view. */
export const openSources = (state: EditorState): readonly Span[] => state.field(blocksField, false)?.open ?? [];

/** The drawn block that `position` lies in or at the edge of. */
const blockAt = (state: EditorState, position: number) =>
  state.field(blocksField, false)?.drawn.find(({ from, to }) => from <= position && position <= to);

const whole = ({ from, to }: Span, goalColumn?: number) => EditorSelection.range(from, to, goalColumn);

/** The nearest place in the text beside a block; a note without one marks the block. */
const beside = (state: EditorState, block: Span): SelectionRange => {
  const found = state.field(blocksField).found;
  const place = [block.to + 1, block.from - 1].find(
    (position) => position >= 0 && position <= state.doc.length && !found.some(({ from, to }) => from <= position && position <= to),
  );
  return place === undefined ? whole(block) : EditorSelection.cursor(place);
};

/** The focus was on the button, which is gone now: it goes to the text, or to the other button where nobody can write. */
const focusAfterToggle = (view: EditorView, { from, to }: Span) => {
  view.focus();
  if (view.state.facet(EditorView.editable)) return;
  for (const button of view.contentDOM.querySelectorAll<HTMLElement>(
    ".cm-drawn-block__toggle > button, .cm-block-source-toggle > button",
  )) {
    const at = view.posAtDOM(button);
    if (from <= at && at <= to) return button.focus({ preventScroll: true });
  }
};

const closeBlock = (view: EditorView, source: Span) => {
  view.dispatch({
    selection: touches(view.state.selection.main, source) ? beside(view.state, source) : undefined,
    effects: closeSource.of(source),
    scrollIntoView: true,
  });
  focusAfterToggle(view, source);
};

/** The block that the only selection is on, and whether its frame shows. */
const onBlock = (state: EditorState): { block: SourceBlock; marked: boolean } | null => {
  if (state.readOnly || state.selection.ranges.length > 1) return null;
  const { main } = state.selection;
  const block = blockAt(state, main.head);
  if (!block || !(main.empty || covers(main, block))) return null;
  return { block, marked: state.field(blocksField).marked.includes(block) };
};

/**
 * Keeps every selection off the hidden source: a caret that lands on a block marks it, and a longer selection takes it
 * whole. A search result in the source and `placeMarkdownCaret` are exempt, because they show the source.
 */
const wholeBlocks = (tr: Transaction): Transaction | readonly TransactionSpec[] => {
  const state = tr.startState;
  if (tr.effects.some((effect) => effect.is(openSource) || effect.is(closeSource) || effect.is(placeMarkdownCaret))) return tr;
  const next = tr.newSelection;
  const ranges = next.ranges.map((range) => {
    const start = blockAt(state, range.from);
    if (range.empty) return start ? whole(start, range.goalColumn) : range;
    const end = blockAt(state, range.to);
    if (start && start === end) return range;
    const from = start && range.from > start.from && range.from < start.to ? start.from : range.from;
    const to = end && range.to > end.from && range.to < end.to ? end.to : range.to;
    return from === range.from && to === range.to
      ? range
      : range.anchor < range.head
        ? EditorSelection.range(from, to)
        : EditorSelection.range(to, from);
  });
  const main = ranges[next.mainIndex]!;
  const block = blockAt(state, main.from);
  const news = block && covers(main, block) && !covers(state.selection.main, block);
  if (!news && ranges.every((range, index) => range === next.ranges[index])) return tr;
  return [
    tr,
    {
      selection: EditorSelection.create(ranges, next.mainIndex),
      effects: news ? EditorView.announce.of(block.name) : [],
      sequential: true,
    },
  ];
};

/**
 * Only deleting removes a marked block. Text that would take its place, or stand on its line, goes to a line below it;
 * any other edit that would leave half of the block, such as a format around it, does nothing.
 */
const writeBelow = (tr: Transaction): Transaction | TransactionSpec => {
  const on = writes(tr) ? onBlock(tr.startState) : null;
  if (!on) return tr;
  const { from, to, source } = on.block;
  if (tr.changes.empty) return tr;
  const edits: { from: number; to: number; at: number; text: Text }[] = [];
  tr.changes.iterChanges((from, to, at, _end, text) => edits.push({ from, to, at, text }));
  const edit = edits[0]!;
  const instead = edit.from === from && edit.to === to;
  const between = edit.from === edit.to && edit.from >= from && edit.to <= to;
  // A link around the block has its source in it: that is a format too. A copy of the block that is pasted is not.
  const written = edit.text.length > 0 && (tr.isUserEvent("input") || !edit.text.toString().includes(source));
  if (edits.length === 1 && (instead || between) && written) {
    const { text, at } = edit;
    const gap = text.lines > 1 && text.line(1).length === 0 ? "" : "\n";
    const below = (position: number) => to + gap.length + Math.max(0, Math.min(position - at, text.length));
    const { main } = tr.newSelection;
    return {
      changes: { from: to, insert: gap + text.toString() },
      selection: EditorSelection.range(below(main.anchor), below(main.head)),
      // An edit in place of the block names positions as if the block were gone.
      effects: instead ? StateEffect.mapEffects(tr.effects, ChangeSet.of({ from, insert: source + gap }, tr.newDoc.length)) : [],
      userEvent: tr.annotation(Transaction.userEvent),
      annotations: isolateHistory.of("full"),
      scrollIntoView: tr.scrollIntoView,
    };
  }
  const start = tr.changes.mapPos(from, 1);
  const end = tr.changes.mapPos(to, -1);
  if (start >= end) return tr;
  const stands = (now: string, before: string) => now === "" || now === "\n" || now === before;
  const { doc } = tr.startState;
  const next = tr.newDoc;
  return next.sliceString(start, end) === source &&
    stands(next.sliceString(Math.max(0, start - 1), start), doc.sliceString(Math.max(0, from - 1), from)) &&
    stands(next.sliceString(end, end + 1), doc.sliceString(to, to + 1))
    ? tr
    : {};
};

/** Selects one range. A range on its own would lose the column that the arrow keys come back to. */
const select = (view: EditorView, range: SelectionRange) => {
  view.dispatch({ selection: EditorSelection.create([range]), scrollIntoView: true, userEvent: "select" });
  return true;
};

const mark = (view: EditorView, block: Span, goalColumn?: number) => {
  const range = whole(block, goalColumn);
  view.dispatch({ selection: EditorSelection.create([range]), effects: EditorView.scrollIntoView(range), userEvent: "select" });
  return true;
};

/** The first block above or below the caret with no line between them, if the next step up or down leaves the line. */
const nextBlock = (view: EditorView, head: number, down: boolean, goalColumn?: number) => {
  const { doc } = view.state;
  const line = doc.lineAt(head).number;
  const { drawn } = view.state.field(blocksField);
  const block = down
    ? drawn.find(({ from }) => from > head && doc.lineAt(from).number <= line + 1)
    : drawn.findLast(({ to }) => to < head && doc.lineAt(to).number >= line - 1);
  if (!block) return null;
  const step = view.moveVertically(EditorSelection.cursor(head, undefined, undefined, goalColumn), down);
  // A long line goes on in the next row.
  return step.head !== head && doc.lineAt(step.head).number === line && blockAt(view.state, step.head) !== block
    ? null
    : { block, goalColumn: step.goalColumn };
};

/** Where the caret goes when it leaves a block: the line above or below, in the column that it came from. */
const pastBlock = (view: EditorView, block: Span, down: boolean, goalColumn?: number) => {
  const { doc } = view.state;
  const start = doc.lineAt(block.from);
  const edge = down ? block.to + 1 : start.from < block.from ? start.from : block.from - 1;
  if (edge < 0 || edge > doc.length) return null;
  if (goalColumn === undefined) return edge;
  const line = doc.lineAt(edge);
  const box = view.coordsAtPos(edge, down ? 1 : -1);
  const at =
    box && view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + goalColumn, y: (box.top + box.bottom) / 2 }, false);
  return at === null ? edge : Math.max(line.from, Math.min(at, line.to));
};

const stepVertically = (down: boolean) => (view: EditorView) => {
  if (view.state.readOnly || view.state.selection.ranges.length > 1 || !view.state.field(blocksField).drawn.length) return false;
  const { main } = view.state.selection;
  const on = onBlock(view.state);
  if (!on) {
    const next = main.empty ? nextBlock(view, main.head, down, main.goalColumn) : null;
    return next ? mark(view, next.block, next.goalColumn) : false;
  }
  const past = on.marked ? pastBlock(view, on.block, down, main.goalColumn) : null;
  // At the end of the note there is no text to go to.
  if (past === null) return mark(view, on.block, main.goalColumn);
  const next = blockAt(view.state, past);
  if (next && next !== on.block) return mark(view, next, main.goalColumn);
  return select(view, EditorSelection.cursor(past, undefined, undefined, main.goalColumn));
};

const stepSideways = (forward: boolean) => (view: EditorView) => {
  const on = onBlock(view.state);
  if (!on?.marked) return false;
  const past = pastBlock(view, on.block, forward);
  const next = past === null ? on.block : (blockAt(view.state, past) ?? null);
  if (next) return mark(view, next);
  return select(view, EditorSelection.cursor(past!));
};

/** Shift and an arrow take a block into the selection, or let go of it, as one line. */
const extend = (down: boolean) => (view: EditorView) => {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1 || !state.field(blocksField).drawn.length) return false;
  const { main } = state.selection;
  const on = onBlock(state);
  const block = on?.block ?? blockAt(state, main.head);
  const anchor = on ? (down ? on.block.from : on.block.to) : main.anchor;
  let head: number;
  if (block && (on || main.head === (down ? block.to : block.from))) {
    const past = pastBlock(view, block, down);
    if (past === null) return true;
    const next = blockAt(state, past);
    head = next && next !== block ? (down ? next.to : next.from) : past;
  } else if (block) head = down ? block.to : block.from;
  else {
    const next = nextBlock(view, main.head, down, main.goalColumn);
    if (!next) return false;
    head = down ? next.block.to : next.block.from;
  }
  return select(view, EditorSelection.range(anchor, head, main.goalColumn));
};

/** The first press beside a block marks it, the next one removes it. */
const remove = (forward: boolean) => (view: EditorView) => {
  const { state } = view;
  const on = onBlock(state);
  if (on?.marked) {
    const { from, to } = on.block;
    view.dispatch({
      changes: { from, to },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: "delete.selection",
      annotations: isolateHistory.of("full"),
    });
    return true;
  }
  const { main } = state.selection;
  if (state.readOnly || state.selection.ranges.length > 1 || !main.empty) return false;
  const block = on?.block ?? state.field(blocksField).drawn.find(({ from, to }) => main.head === (forward ? from - 1 : to + 1));
  return block ? mark(view, block) : false;
};

/** A new line below the block that the caret is on, with `text` in it. */
const writeOnBlock = (view: EditorView, text: string) => {
  const on = onBlock(view.state);
  if (!on) return false;
  const { to } = on.block;
  view.dispatch({
    changes: { from: to, insert: `\n${text}` },
    selection: { anchor: to + 1 + text.length },
    scrollIntoView: true,
    userEvent: "input.type",
  });
  return true;
};

const elementOf = (view: EditorView, block: Span) =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-drawn-block")].find((element) => view.posAtDOM(element) === block.from);

const escape = (view: EditorView) => {
  const { state } = view;
  if (state.selection.ranges.length > 1) return false;
  const on = onBlock(state);
  if (on?.marked) {
    const selection = beside(state, on.block);
    return covers(selection, on.block) ? false : select(view, selection);
  }
  const source = state.field(blocksField).open.findLast((open) => touches(state.selection.main, open));
  if (!source) return false;
  closeBlock(view, source);
  return true;
};

const blockRules: Extension = [
  markdownEditorFocused,
  blocksField,
  EditorState.transactionFilter.of((tr) => {
    if (tr.startState.readOnly || !tr.selection || !tr.startState.field(blocksField, false)?.drawn.length) return tr;
    return tr.docChanged ? writeBelow(tr) : wholeBlocks(tr);
  }),
  Prec.highest([
    keymap.of([
      { key: "ArrowUp", run: stepVertically(false), shift: extend(false) },
      { key: "ArrowDown", run: stepVertically(true), shift: extend(true) },
      { key: "ArrowLeft", run: stepSideways(false) },
      { key: "ArrowRight", run: stepSideways(true) },
      { key: "Mod-ArrowLeft", mac: "Alt-ArrowLeft", run: stepSideways(false) },
      { key: "Mod-ArrowRight", mac: "Alt-ArrowRight", run: stepSideways(true) },
      { key: "Backspace", run: remove(false), shift: remove(false) },
      { key: "Delete", run: remove(true) },
      { key: "Mod-Backspace", mac: "Alt-Backspace", run: remove(false) },
      { key: "Mod-Delete", mac: "Alt-Delete", run: remove(true) },
      { key: "Enter", run: (view) => writeOnBlock(view, ""), shift: (view) => writeOnBlock(view, "") },
      {
        key: "Tab",
        run: (view) => {
          const on = onBlock(view.state);
          const button = on?.marked && elementOf(view, on.block)?.querySelector<HTMLElement>("button:not(:disabled)");
          if (!button) return false;
          button.focus();
          return true;
        },
      },
    ]),
    EditorView.inputHandler.of((view, _from, _to, text) => text !== "" && writeOnBlock(view, text)),
    EditorView.domEventHandlers({
      // Otherwise the browser takes the block's element out of the page before the editor hears of the letter.
      beforeinput: (event, view) => {
        if (event.inputType !== "insertText" || event.isComposing || !event.data || !writeOnBlock(view, event.data)) return false;
        event.preventDefault();
        return true;
      },
      // An input method writes where the caret is, so the line has to be there first.
      compositionstart: (_event, view) => {
        writeOnBlock(view, "");
        return false;
      },
    }),
  ]),
  // After the menus of suggestions, which close first.
  Prec.high(keymap.of([{ key: "Escape", run: escape }])),
];

/** Draws the blocks of one kind by the rule above. */
export const drawnBlocks = (kind: BlockKind): Extension => [blockKinds.of(kind), blockRules];
