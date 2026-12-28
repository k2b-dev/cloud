/**
 * The one rule for blocks that are drawn in place of their source: contents, lists of notes, charts, maps, data blocks,
 * formulas on lines of their own and diagrams.
 *
 * A block is drawn whatever the caret does. A click, an arrow key, Backspace or Delete marks it: the whole source is
 * then the selection, so copy, cut and other people's cursors work as with text. Only the button `</>`, and writing in the
 * source itself, show the source.
 *
 * Marked and open are states of this view, never part of the note. A person sets and ends them. Until then they follow
 * their block through every edit, also through a moment in which its text is no block. So nothing here may ask the
 * selection whether a block is marked: `markedBlock` knows it, and the selection follows the mark (`followMark`).
 *
 * Text and deletions reach the note in many ways: a key, the browser's own command, an input method, the clipboard, a
 * drop, undo. What they may do to a block that is not open is decided once, right before the change gets into the note
 * (`guardBlocks`), and never by the way that it came. The keys below only choose where the caret goes.
 *
 * A kind (`BlockKind`) says where its blocks are and how each is drawn. The note is read again after every edit, and a
 * block keeps its element only when its source and its drawing are the same as before.
 */
import { isolateHistory } from "@codemirror/commands";
import { foldedRanges, syntaxTree, unfoldEffect } from "@codemirror/language";
import {
  ChangeSet,
  type ChangeSpec,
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
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type WidgetType } from "@codemirror/view";
import { tablesIn } from "@k2b/ui/text-editor";
import { markdownMessages, pageLocale } from "../messages";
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

type Span = { from: number; to: number };
/** `asked`: opened with the button, so it stays until it is closed. Otherwise it closes when the caret leaves it. */
type OpenSource = Span & { asked: boolean };
/**
 * Where a block was marked while the note changed, without and with what others wrote at its edges since. When it was
 * taken out of the note, `gone` is its text.
 */
type OldMark = Span & { outer: Span; gone: string };
type BlocksState = {
  found: readonly SourceBlock[];
  drawn: readonly SourceBlock[];
  /** Also the place of a source that is no block at the moment. */
  open: readonly OpenSource[];
  /** The place of the marked block, also while its text is no block. */
  mark: Span | null;
  /** The marked block with its frame. */
  marked: SourceBlock | null;
  /** Undo brings the selection around such a block back. */
  marks: readonly OldMark[];
  /** The block that the note begins with, while the caret stands above it. */
  above: SourceBlock | null;
  /**
   * The browser needs a line to write and to select in. Where the note has none, an empty one of no height stands there:
   * at both ends of a note with nothing but blocks, above the first block while the caret is there, and between a marked
   * block and a table right below it.
   */
  alone: boolean;
  atTable: boolean;
  widgets: DecorationSet;
  sources: DecorationSet;
};

export const openSource = StateEffect.define<Span>();
const closeSource = StateEffect.define<Span>();
/** The selection of this transaction follows the mark; the person did not move it. */
const followsMark = StateEffect.define<void>();

const same = (span: Span, other: Span) => span.from === other.from && span.to === other.to;
const touches = (span: Span, other: Span) => span.from <= other.to && span.to >= other.from;
const covers = (range: SelectionRange, block: Span) => same(range, block);
/** What folds a block away, or `null`. No key and no edit reaches a block that nobody sees. */
const foldOf = (state: EditorState, block: Span): Span | null => {
  let fold: Span | null = null;
  // Somebody can write its last line again, which is then no longer in the fold.
  foldedRanges(state).between(block.from, block.to, (from, to) => {
    if (from >= block.to || to <= block.from) return;
    fold = { from, to };
    return false;
  });
  return fold;
};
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

/**
 * Whether a press on `element` may give the text the focus. A tap may not, unless the person writes already: the keyboard
 * of a phone would open.
 */
const mayFocus = (element: HTMLElement, view: EditorView): (() => boolean) => {
  let may = true;
  element.addEventListener(
    "pointerdown",
    ({ pointerType }) => {
      const active = view.dom.ownerDocument.activeElement;
      const writes = !!active && view.contentDOM.contains(active) && active.matches('[contenteditable]:not([contenteditable="false"])');
      may = pointerType !== "touch" || writes;
    },
    true,
  );
  element.addEventListener("keydown", () => (may = true), true);
  return () => may;
};

/**
 * What ends the drawing in each element. It belongs to the element and not to its widget: the editor can draw a widget
 * again before it drops the first element.
 */
const ends = new WeakMap<HTMLElement, () => void>();

class BlockWidget extends HtmlWidget {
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
    const focus = mayFocus(element, view);
    element.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      const control = event.target instanceof Element ? event.target.closest(KEEPS_PRESS) : null;
      if (event.button !== 0 || view.state.readOnly || (control && element.contains(control))) return;
      event.preventDefault();
      const block = here();
      const focuses = focus();
      // For a pointer the editor sets the selection of the page, and that alone gives the text the focus.
      if (block) view.dispatch({ selection: whole(block), userEvent: focuses ? "select.pointer" : "select" });
      if (focuses) view.focus();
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
    const end = this.block.drawing.connect?.(element, view, from);
    if (end) ends.set(element, end);
  }

  override destroy(element: HTMLElement) {
    ends.get(element)?.();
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
    const focus = mayFocus(element, view);
    const close = () => {
      const at = view.posAtDOM(element);
      const source = view.state.field(blocksField, false)?.open.find(({ from, to }) => from <= at && at <= to);
      if (source) closeBlock(view, source, focus());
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

/** Nobody marks a block in a note that they cannot write in. The mark is there again when they can. */
const markedOf = (state: EditorState, drawn: readonly SourceBlock[], mark: Span | null) =>
  (mark && !state.readOnly && drawn.find((block) => same(block, mark))) || null;

/** The caret above a block that the note begins with. It can be seen there, so it marks nothing. */
const isAbove = (range: SelectionRange, block: Span) => range.empty && range.head === 0 && block.from === 0;

const blockBelow = (state: EditorState, drawn: readonly SourceBlock[]): SourceBlock | null => {
  const { main, ranges } = state.selection;
  const first = drawn[0];
  return first && !state.readOnly && ranges.length === 1 && isAbove(main, first) ? first : null;
};

const draw = (
  state: EditorState,
  found: readonly SourceBlock[],
  open: readonly OpenSource[],
  marks: readonly OldMark[],
  markOf: (drawn: readonly SourceBlock[]) => Span | null,
): BlocksState => {
  const drawn: SourceBlock[] = [];
  const sources: Range<Decoration>[] = [];
  let end = -1;
  for (const block of found) {
    // A drawn block hides what stands in its source, an open one does not.
    if (block.from < end) continue;
    if (!open.some((source) => same(source, block))) {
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
  const mark = markOf(drawn);
  const marked = markedOf(state, drawn, mark);
  const atTable = !!marked && tablesIn(state).some(({ from }) => from === marked.to + 1);
  const above = blockBelow(state, drawn);
  const last = drawn.length - 1;
  const alone = drawn[last]?.to === state.doc.length && drawn.every(({ from }, index) => from === (drawn[index - 1]?.to ?? -1) + 1);
  return {
    found,
    drawn,
    open,
    mark,
    marked,
    marks,
    above,
    alone,
    atTable,
    widgets: Decoration.set(
      drawn.map((block, index) =>
        Decoration.replace({
          widget: new BlockWidget(block, block === marked),
          block: true,
          inclusiveStart: !(alone && index === 0) && block !== above,
          inclusiveEnd: !(alone && index === last) && !(atTable && block === marked),
        }).range(block.from, block.to),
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

/** The block that holds a place, or most of it. */
const blockOf = ({ from, to }: Span, blocks: readonly SourceBlock[]): Span | null => {
  let best: SourceBlock | null = null;
  let shared = 0;
  for (const block of blocks) {
    const common = Math.min(block.to, to) - Math.max(block.from, from);
    // Of a block and the one that it stands in, the inner one.
    if (common > shared || (best && common === shared && block.to - block.from < best.to - best.from)) [best, shared] = [block, common];
  }
  return best && { from: best.from, to: best.to };
};

/**
 * Follows an open source or a mark through an edit to the block that holds it now. While its text is no block, such as
 * when somebody writes its closing line again, it keeps its place.
 */
const follow = (tr: Transaction, span: Span, blocks: readonly SourceBlock[]): Span | null => {
  let from = tr.changes.mapPos(span.from, 1);
  let to = tr.changes.mapPos(span.to, -1);
  // All of it was replaced at once: the new text is still its source.
  if (from >= to) [from, to] = [tr.changes.mapPos(span.from, -1), tr.changes.mapPos(span.to, 1)];
  return from >= to ? null : (blockOf({ from, to }, blocks) ?? { from, to });
};

/** Enough for every step that a person takes back in a row. */
const MARKS = 50;
/** What this person writes beside a block is not part of it; what others write there, or undo brings back, can be. */
const followMarks = (tr: Transaction, marks: readonly OldMark[], own: boolean): readonly OldMark[] =>
  marks.map((mark) => {
    const from = tr.changes.mapPos(mark.from, 1);
    const to = tr.changes.mapPos(mark.to, -1);
    const outer = { from: tr.changes.mapPos(mark.outer.from, own ? 1 : -1), to: tr.changes.mapPos(mark.outer.to, own ? -1 : 1) };
    return { from, to, outer, gone: mark.from < mark.to && from >= to ? tr.startState.sliceDoc(mark.from, mark.to) : mark.gone };
  });

/** Whether `text` is `source`, also when somebody has written in the middle of it. */
const holds = (text: string, source: string) => {
  let at = 0;
  for (let index = 0; index < text.length; index++) if (text[index] === source[at]) at++;
  return at === source.length && text[0] === source[0] && text.at(-1) === source.at(-1);
};

const undoes = (tr: Transaction) => tr.isUserEvent("undo") || tr.isUserEvent("redo");
/** A block's own menu or button changes the source of its block, as "remove the pin" does on a map. */
const blockWrites = (tr: Transaction) => tr.isUserEvent("input.block");
/**
 * An edit of this person in the text: typing, deleting, cutting, pasting, a command. Not undo or redo, nobody else's, and
 * not what a block does to itself: that is always allowed, and the block stays marked.
 */
const writes = (tr: Transaction) =>
  tr.docChanged &&
  (!!tr.selection || !!tr.annotation(Transaction.userEvent)) &&
  !undoes(tr) &&
  !blockWrites(tr) &&
  !tr.annotation(Transaction.remote);

/** The block that a selection is on: it is all of it, or a caret that would be hidden at its edge. */
const selectedBlock = (state: EditorState, drawn: readonly SourceBlock[]): SourceBlock | null => {
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1) return null;
  const block = drawn.find((block) => covers(main, block) || (main.empty && touches(main, block) && !isAbove(main, block)));
  return block && !foldOf(state, block) ? block : null;
};

const update = (value: BlocksState, tr: Transaction): BlocksState => {
  const { state } = tr;
  const kinds = state.facet(blockKinds);
  const again = treeOrDocChanged(tr) || kinds !== tr.startState.facet(blockKinds) || kinds.some((kind) => kind.changed?.(tr));
  const found = again ? findBlocks(state) : value.found;
  let open = again
    ? value.open.flatMap((source) => {
        const next = follow(tr, source, found);
        return next ? [{ ...next, asked: source.asked }] : [];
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
  let { marks } = value;
  if (tr.docChanged) {
    const { mark } = value;
    if (mark && !marks.some((old) => same(old, mark))) marks = [...marks.slice(1 - MARKS), { ...mark, outer: mark, gone: "" }];
    marks = followMarks(tr, marks, written);
  }
  const follows = tr.effects.some((effect) => effect.is(followsMark));
  // Somebody can put the marked block into a source that is open here. It is text there, and no block.
  const closed = found.filter((block) => !open.some((source) => same(source, block)));
  const under = blockOf(main, closed);
  // Undo selects what was selected before. That was the mark, also when somebody has changed an edge of the block since.
  // A selection that reaches into other lines was none, and neither was one of text that is new in the place of the block.
  const isOld = ({ from, to, outer, gone }: OldMark) => {
    if (main.from < outer.from || main.to > outer.to) return false;
    if (from >= to) return holds(state.sliceDoc(main.from, main.to), gone);
    return main.from <= from && main.to >= to && state.doc.lineAt(from).from <= main.from && main.to <= state.doc.lineAt(to).to;
  };
  const restored = !!tr.selection && !follows && !main.empty && (undoes(tr) || !tr.annotation(Transaction.userEvent)) && marks.some(isOld);
  /** The person moved the caret or wrote. Everything else leaves the mark where it is. */
  const acts = written || (!!tr.selection && !follows && !restored);
  const followed = restored
    ? (under ?? { from: main.from, to: main.to })
    : acts || !value.mark
      ? null
      : again
        ? follow(tr, value.mark, closed)
        : value.mark;
  // Somebody can put it into another block, too, which is then the one that shows.
  const kept = (followed && closed.find((block) => block.from <= followed.from && block.to >= followed.to)) ?? followed;
  // While a button is down nothing may move under the pointer; the update after its release comes back to it.
  if (written || state.field(pointerSelectionHeld, false) !== true) {
    // Only the person who writes leaves a source. An edit of somebody else can end it before the caret.
    const leaves = acts || tr.startState.field(pointerSelectionHeld, false) === true;
    if (leaves && open.some((source) => !source.asked && !touches(main, source)))
      open = open.filter((source) => source.asked || touches(main, source));
    const placed = tr.effects.some((effect) => effect.is(placeMarkdownCaret));
    const isNew = (block: SourceBlock) =>
      !value.drawn.some(({ from, source }) => source === block.source && tr.changes.mapPos(from, 1) === block.from);
    // A long note is read in steps, so what a person writes can become a block a moment later.
    const writing = written || (!tr.docChanged && syntaxTree(tr.startState) !== syntaxTree(state));
    const shown = found.filter(
      (block) =>
        !(kept && same(kept, block)) &&
        !open.some((source) => same(source, block)) &&
        (inside(main, block) || (main.empty && touches(main, block) && (placed || (writing && isNew(block) && !isAbove(main, block))))),
    );
    if (shown.length > 0) open = [...open, ...shown.map(({ from, to }) => ({ from, to, asked: false }))];
  }

  const markOf = (drawn: readonly SourceBlock[]): Span | null => {
    if (!kept) {
      const block = selectedBlock(state, drawn);
      // Only a person marks a block. A caret that somebody else's block comes to stand at goes beside it (`followMark`).
      return block && (acts || covers(main, block)) ? block : null;
    }
    const block = found.find((block) => same(block, kept));
    return !block || (drawn.includes(block) && !foldOf(state, block)) ? kept : null;
  };
  if (!again && open === value.open) {
    const mark = markOf(value.drawn);
    const unmoved = mark === value.mark || (mark && value.mark && same(mark, value.mark));
    if (unmoved && markedOf(state, value.drawn, mark) === value.marked && blockBelow(state, value.drawn) === value.above) return value;
  }
  return draw(state, found, open, marks, markOf);
};

const NO_ATTRIBUTES = {};

/** The blocks of a view: what is drawn, marked and open. */
export const blocksField = StateField.define<BlocksState>({
  create(state) {
    const found = findBlocks(state);
    const { main } = state.selection;
    return draw(
      state,
      found,
      found.filter((block) => inside(main, block)).map(({ from, to }) => ({ from, to, asked: false })),
      [],
      (drawn) => selectedBlock(state, drawn),
    );
  },
  update,
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.widgets),
    EditorView.decorations.from(field, (value) => value.sources),
    EditorView.atomicRanges.of((view) => view.state.field(field).widgets),
    EditorView.editorAttributes.compute([field, markdownEditorFocused, "selection", EditorState.readOnly], (state) => {
      const { above, alone, atTable, marked } = state.field(field);
      const names = alone ? ["cm-blocks-alone"] : [];
      if (atTable) names.push("cm-block-at-table");
      if (above) names.push("cm-block-above");
      if (marked) names.push("cm-block-marked");
      // A tap marks a block without the focus, and its frame shows all the same.
      if (marked && state.field(markdownEditorFocused)) names.push("cm-block-reached");
      return names.length > 0 ? { class: names.join(" ") } : NO_ATTRIBUTES;
    }),
  ],
});

/** The marked block. Everything that a key or an edit does with a block asks this. */
const markedBlock = (state: EditorState): SourceBlock | null => state.field(blocksField).marked;

/** The block that the note begins with, while the caret stands above it. */
const blockBelowCaret = (state: EditorState): SourceBlock | null => state.field(blocksField).above;

/** The drawn block that `position` lies in or at the edge of, unless it is folded away. */
const blockAt = (state: EditorState, position: number): SourceBlock | undefined => {
  const block = state.field(blocksField, false)?.drawn.find(({ from, to }) => from <= position && position <= to);
  return block && !foldOf(state, block) ? block : undefined;
};

/** The block at the end of a folded section, while the caret stands behind the dots. */
const foldedBeforeCaret = (state: EditorState): SourceBlock | null => {
  const { main, ranges } = state.selection;
  const block = main.empty && ranges.length === 1 && state.field(blocksField).drawn.find(({ to }) => to === main.head);
  return block && foldOf(state, block) ? block : null;
};

const whole = ({ from, to }: Span, goalColumn?: number) => EditorSelection.range(from, to, goalColumn);

/** The nearest place in the text beside a block; a note without one marks the block. */
const beside = (state: EditorState, block: Span): SelectionRange => {
  const taken = [...state.field(blocksField).found, ...tablesIn(state)];
  const place = [block.to + 1, block.from - 1].find(
    (position) => position >= 0 && position <= state.doc.length && !taken.some(({ from, to }) => from <= position && position <= to),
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

const closeBlock = (view: EditorView, source: Span, focus = true) => {
  view.dispatch({
    selection: touches(view.state.selection.main, source) ? beside(view.state, source) : undefined,
    effects: closeSource.of(source),
    scrollIntoView: true,
  });
  if (focus) focusAfterToggle(view, source);
};

/** A longer selection takes a block whole and never ends in it. */
const aroundBlocks = (state: EditorState, range: SelectionRange): SelectionRange => {
  const start = blockAt(state, range.from);
  const end = blockAt(state, range.to);
  if (range.empty || (start && start === end)) return range;
  const from = start && range.from > start.from && range.from < start.to ? start.from : range.from;
  const to = end && range.to > end.from && range.to < end.to ? end.to : range.to;
  if (from === range.from && to === range.to) return range;
  return range.anchor < range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
};

/**
 * Keeps every selection off the hidden source: a caret that lands on a block marks it, and a longer selection takes it
 * whole. A block is marked alone, so of several carets those on a block go. A search result in the source and
 * `placeMarkdownCaret` are exempt, because they show the source.
 */
const wholeBlocks = (tr: Transaction): Transaction | readonly TransactionSpec[] => {
  const state = tr.startState;
  if (
    tr.effects.some((effect) => effect.is(openSource) || effect.is(closeSource) || effect.is(placeMarkdownCaret) || effect.is(followsMark))
  )
    return tr;
  const next = tr.newSelection;
  const isOn = (range: SelectionRange) => {
    const block = blockAt(state, range.from);
    return !!block && covers(range, block);
  };
  let ranges = next.ranges.map((range) => {
    if (!range.empty) return aroundBlocks(state, range);
    const block = blockAt(state, range.from);
    return block && !isAbove(range, block) ? whole(block, range.goalColumn) : range;
  });
  const last = ranges[next.mainIndex]!;
  if (ranges.length > 1 && ranges.some(isOn)) {
    ranges = ranges.filter((range) => !isOn(range));
    if (ranges.length === 0) ranges = [last];
  }
  const main = ranges.includes(last) ? last : ranges.at(-1)!;
  const marked = isOn(main) ? blockAt(state, main.from) : undefined;
  const news = marked && marked !== markedBlock(state);
  if (!news && ranges.length === next.ranges.length && ranges.every((range, index) => range === next.ranges[index])) return tr;
  return [
    tr,
    {
      selection: EditorSelection.create(ranges, ranges.indexOf(main)),
      effects: news ? EditorView.announce.of(marked.name) : [],
      sequential: true,
    },
  ];
};

/** Deletes a block and nothing beside it, as a step of its own in the undo history. */
const removal = ({ from, to }: Span) => ({
  changes: { from, to },
  selection: { anchor: from },
  scrollIntoView: true,
  userEvent: "delete.selection",
  annotations: isolateHistory.of("full"),
});

/** Marks a block in place of an edit that would have changed it, and opens the section that hides it. */
const marking = (state: EditorState, block: SourceBlock) => {
  const fold = foldOf(state, block);
  return {
    selection: whole(block),
    effects: [...(fold ? [unfoldEffect.of(fold)] : []), EditorView.announce.of(block.name)],
    scrollIntoView: true,
    userEvent: "select",
  };
};

/** What an edit does to the source of a block: nothing, text on its first or last line, a change in it, or all of it. */
const effectOn = (tr: Transaction, { from, to, source }: SourceBlock): "none" | "joined" | "changed" | "gone" => {
  const start = tr.changes.mapPos(from, 1);
  const end = tr.changes.mapPos(to, -1);
  if (start >= end) return "gone";
  if (tr.newDoc.sliceString(start, end) !== source) return "changed";
  const before = (doc: Text, at: number) => doc.sliceString(doc.lineAt(at).from, at);
  const behind = (doc: Text, at: number) => doc.sliceString(at, doc.lineAt(at).to);
  // An indentation or the mark of a quote may come and go in front of it.
  const inFront = before(tr.newDoc, start);
  const free = /^[\s>]*$/.test(inFront) || inFront === before(tr.startState.doc, from);
  return free && ["", behind(tr.startState.doc, to)].includes(behind(tr.newDoc, end)) ? "none" : "joined";
};

/** Text at the edge of a block gets a line of its own. */
const breakLines = (tr: Transaction, blocks: readonly SourceBlock[]): readonly TransactionSpec[] => {
  const doc = tr.newDoc;
  const isBreak = (at: number) => at < 0 || at >= doc.length || doc.sliceString(at, at + 1) === "\n";
  const starts = blocks.map(({ from }) => tr.changes.mapPos(from, 1)).filter((at) => !isBreak(at - 1));
  const ends = blocks.map(({ to }) => tr.changes.mapPos(to, -1)).filter((at) => !isBreak(at));
  const changes = ChangeSet.of(
    [...starts, ...ends].map((from): ChangeSpec => ({ from, insert: "\n" })),
    doc.length,
  );
  const { mainIndex, ranges } = tr.newSelection;
  const place = (at: number) => changes.mapPos(at, ends.includes(at) ? 1 : -1);
  const placed = ranges.map(({ anchor, head }) => EditorSelection.range(place(anchor), place(head)));
  return [{ changes, selection: EditorSelection.create(placed, mainIndex), sequential: true }];
};

/**
 * The one place that decides what an edit of this person may do to blocks that are not open, whatever it came from.
 *
 * - Only a deletion removes a marked block, and only all of it. Text goes to a line below it.
 * - Text at a caret above the first block, or behind a folded section that ends in a block, gets a line of its own there.
 * - A block with no frame is never changed. A deletion that reaches it marks it, and opens the section that hides it.
 *   A longer selection with the whole block in it is what the person selected, and goes with it.
 */
const guardBlocks = (tr: Transaction): Transaction | TransactionSpec | readonly TransactionSpec[] => {
  // Search replaces what it has found, wherever it is.
  if (!writes(tr) || tr.changes.empty || tr.isUserEvent("input.replace")) return tr;
  const state = tr.startState;
  const edits: { from: number; to: number; at: number; text: Text }[] = [];
  tr.changes.iterChanges((from, to, at, _end, text) => edits.push({ from, to, at, text }));
  const edit = edits[0]!;
  const first = blockBelowCaret(state);
  if (first && edits.length === 1 && edit.to === 0) {
    const ends = edit.text.line(edit.text.lines).length === 0;
    return ends ? tr : [tr, { changes: { from: edit.text.length, insert: "\n" }, sequential: true }];
  }
  const marked = markedBlock(state);
  const wrote = edits.some(({ text }) => text.length > 0);
  // The whole note is replaced on purpose, such as with a template.
  const all = { from: 0, to: state.doc.length };
  if (wrote && edits.length === 1 && same(edit, all) && !(marked && same(marked, all))) return tr;
  // The browser's own deletion arrives as typing without text, and it can miss a block that it cannot write in. Cells of
  // a table and input methods name their edits in more detail.
  if (!wrote && tr.annotation(Transaction.userEvent) === "input.type") {
    if (marked) return removal(marked);
    if (first) return marking(state, first);
  }
  const block = marked ?? foldedBeforeCaret(state);
  if (block && edits.length === 1) {
    const { from, to, source } = block;
    const instead = edit.from === from && edit.to === to;
    const between = edit.from === edit.to && edit.from >= from && edit.to <= to;
    // A link around the block has its source in it: that is a format too. A copy of the block that is pasted is not.
    const written = edit.text.length > 0 && (tr.isUserEvent("input") || !edit.text.toString().includes(source));
    if ((instead || between) && written) {
      const { text, at } = edit;
      const gap = text.lines > 1 && text.line(1).length === 0 ? "" : "\n";
      const below = (position: number) => to + gap.length + Math.max(0, Math.min(position - at, text.length));
      const { main } = tr.newSelection;
      return {
        changes: { from: to, insert: gap + text.toString() },
        // Dictated words name no place for the caret, which goes behind them.
        selection: tr.selection ? EditorSelection.range(below(main.anchor), below(main.head)) : { anchor: below(at + text.length) },
        // The effects name positions as if the text stood right behind the block, or in its place.
        effects:
          instead || edit.from === to
            ? StateEffect.mapEffects(tr.effects, ChangeSet.of({ from: at, insert: instead ? source + gap : gap }, tr.newDoc.length))
            : [],
        userEvent: tr.annotation(Transaction.userEvent),
        annotations: isolateHistory.of("full"),
        scrollIntoView: tr.scrollIntoView,
      };
    }
  }
  const { main, ranges } = state.selection;
  const covered = (block: Span) => ranges.some((range) => !range.empty && range.from <= block.from && range.to >= block.to);
  // Such as a format around it, or a clipboard without text.
  const effect = marked && effectOn(tr, marked);
  const removes = effect === "gone" && (wrote ? tr.isUserEvent("move.drop") : !tr.isUserEvent("input"));
  if (effect && effect !== "none" && !removes) return {};
  // A caret deletes. With an empty line beside the block, too, the first press goes to the block.
  const reaches = main.empty && ranges.length === 1 && !wrote;
  const takesLine = tr.isUserEvent("delete.cut") || tr.isUserEvent("delete.line");
  const lineBreak = reaches && !takesLine && edits.length === 1 && state.sliceDoc(edit.from, edit.to) === "\n";
  const hurt = state.field(blocksField).drawn.flatMap((block) => {
    if (block === marked || covered(block) || !tr.changes.touchesRange(block.from, block.to)) return [];
    const effect = effectOn(tr, block);
    return effect === "none" && !lineBreak ? [] : [{ block, effect }];
  });
  if (hurt.length === 0) return tr;
  if (reaches) return marking(state, hurt[0]!.block);
  const places = (tr.isUserEvent("input") && !tr.isUserEvent("input.format")) || tr.isUserEvent("delete") || tr.isUserEvent("move.drop");
  return places && hurt.every(({ effect }) => effect === "joined")
    ? [
        tr,
        ...breakLines(
          tr,
          hurt.map(({ block }) => block),
        ),
      ]
    : {};
};

/**
 * Brings the selection back to the mark after an edit or a fold that the person did not make: around all of a marked
 * block, behind its text when that is no block any more, and to a place that can be seen when nothing is marked there.
 */
const followMark = EditorView.updateListener.of(({ view, startState }) => {
  const { state } = view;
  // An input method loses its word when the selection moves.
  if (state.readOnly || view.composing || state.selection.ranges.length > 1) return;
  const { mark, marked, drawn } = state.field(blocksField);
  const { main } = state.selection;
  if (mark) {
    const place = marked ? whole(marked, main.goalColumn) : EditorSelection.cursor(mark.to);
    if (same(place, main)) return;
    const news = marked && !startState.field(blocksField, false)?.mark;
    view.dispatch({
      selection: EditorSelection.create([place]),
      effects: [followsMark.of(), ...(news ? [EditorView.announce.of(marked.name)] : [])],
    });
    return;
  }
  const block = drawn.find((block) => covers(main, block) || (main.empty && touches(main, block) && !isAbove(main, block)));
  const fold = block && foldOf(state, block);
  if (fold && !main.empty) view.dispatch({ selection: { anchor: fold.from } });
  else if (block && !fold) view.dispatch({ selection: beside(state, block) });
  else {
    // Somebody has written at the edge of a block that ends the selection, and it is longer now.
    const around = aroundBlocks(state, main);
    if (around !== main) view.dispatch({ selection: around, effects: followsMark.of() });
  }
});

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
  if (!block || foldOf(view.state, block)) return null;
  const step = view.moveVertically(EditorSelection.cursor(head, undefined, undefined, goalColumn), down);
  // A long line goes on in the next row.
  return step.head !== head && doc.lineAt(step.head).number === line && blockAt(view.state, step.head) !== block
    ? null
    : { block, goalColumn: step.goalColumn };
};

/** Where the caret goes to the left or right of a block: the end of the line above, or what stands before it in its own line. */
const besideBlock = ({ doc }: EditorState, block: Span, forward: boolean) => {
  const start = doc.lineAt(block.from).from;
  const edge = forward ? block.to + 1 : start < block.from ? start : block.from - 1;
  return edge < 0 || edge > doc.length ? null : edge;
};

/** Where the caret goes above or below a block: the next line that can be seen, in the column that it came from. */
const pastBlock = (view: EditorView, block: Span, down: boolean, goalColumn?: number) => {
  const { doc } = view.state;
  const start = doc.lineAt(block.from).from;
  // An indented block, or one in a quote, does not begin its line.
  const edge = down ? block.to + 1 : start > 0 ? start - 1 : start < block.from ? start : -1;
  if (edge < 0 || edge > doc.length) return null;
  if (goalColumn === undefined) return edge;
  // A folded section is one line.
  const line = view.lineBlockAt(edge);
  const box = view.coordsAtPos(edge, down ? 1 : -1);
  const at =
    box && view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + goalColumn, y: (box.top + box.bottom) / 2 }, false);
  return at === null ? edge : Math.max(line.from, Math.min(at, line.to));
};

/** Moves into the first cell of a table right below a block. */
const enterTable = (view: EditorView, block: Span) => {
  const table = tablesIn(view.state).find(({ from }) => from === block.to + 1);
  const grid = table && [...view.contentDOM.querySelectorAll(".k2b-ste-table")].find((element) => view.posAtDOM(element) === table.from);
  const cell = grid?.querySelector<HTMLElement>(".k2b-ste-cell");
  cell?.focus();
  return !!cell;
};

/** Puts the caret above a block that the note begins with. There is no text to go to, so nothing is written yet. */
const goAbove = (view: EditorView, block: SourceBlock) => {
  if (block.from > 0) return mark(view, block);
  const { above } = markdownMessages.resolve([pageLocale()]).t;
  view.dispatch({
    selection: EditorSelection.cursor(0),
    effects: EditorView.announce.of(`${above}: ${block.name}`),
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};

const stepVertically = (down: boolean) => (view: EditorView) => {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1 || !state.field(blocksField).drawn.length) return false;
  const { main } = state.selection;
  const first = blockBelowCaret(state);
  if (first) return down ? mark(view, first, main.goalColumn) : true;
  const block = markedBlock(state);
  if (!block) {
    const next = main.empty ? nextBlock(view, main.head, down, main.goalColumn) : null;
    return next ? mark(view, next.block, next.goalColumn) : false;
  }
  if (down && enterTable(view, block)) return true;
  const past = pastBlock(view, block, down, main.goalColumn);
  // At the end of the note there is no text to go to.
  if (past === null) return down ? mark(view, block, main.goalColumn) : goAbove(view, block);
  // An indented block does not begin its line.
  const indented = down && state.field(blocksField).drawn.find(({ from }) => state.doc.lineAt(from).from === past);
  const next = blockAt(state, indented ? indented.from : past);
  if (next && next !== block) return mark(view, next, main.goalColumn);
  return select(view, EditorSelection.cursor(past, undefined, undefined, main.goalColumn));
};

const stepSideways = (forward: boolean) => (view: EditorView) => {
  const first = blockBelowCaret(view.state);
  if (first) return forward ? mark(view, first) : true;
  const block = markedBlock(view.state);
  if (!block) return false;
  if (forward && enterTable(view, block)) return true;
  const past = besideBlock(view.state, block, forward);
  if (past === null) return forward ? mark(view, block) : goAbove(view, block);
  const next = blockAt(view.state, past);
  return next ? mark(view, next) : select(view, EditorSelection.cursor(past));
};

/** A block is one line, so its beginning and its end are the block itself. Before the first one there is a place for text. */
const lineEdge = (forward: boolean) => (view: EditorView) => {
  const block = markedBlock(view.state);
  return !!block && (forward || block.from > 0 || goAbove(view, block));
};

/** Shift and an arrow take a block into the selection, or let go of it, as one line. */
const extend =
  (down: boolean, sideways = false) =>
  (view: EditorView) => {
    const { state } = view;
    if (state.readOnly || state.selection.ranges.length > 1 || !state.field(blocksField).drawn.length) return false;
    const { main } = state.selection;
    const marked = markedBlock(state);
    const block = marked ?? blockAt(state, main.head);
    const anchor = marked ? (down ? marked.from : marked.to) : main.anchor;
    let head: number;
    if (block && (marked || main.head === (down ? block.to : block.from))) {
      const past = sideways ? besideBlock(state, block, down) : pastBlock(view, block, down);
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

/** The same to the left and right. Next to no block, the editor moves by a letter. */
const extendSideways = (forward: boolean) => (view: EditorView) => {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return false;
  const { main } = state.selection;
  const block = markedBlock(state) ?? blockAt(state, main.head);
  if (!block) return false;
  const [near, far] = forward ? [block.from, block.to] : [block.to, block.from];
  if (covers(main, block) || main.head === far) return extend(forward, true)(view);
  return main.head === near ? select(view, EditorSelection.range(main.anchor, far)) : false;
};

/** A key that is held down is one press, so it stops at the block that it has marked, whatever the browser makes of it. */
const isHeldOnBlock = (view: EditorView) => !!view.plugin(browserInput)?.held && !!markedBlock(view.state);

/** The first press beside a block marks it, the next one removes it. */
const remove = (forward: boolean) => (view: EditorView) => {
  const { state } = view;
  const marked = markedBlock(state);
  if (marked) {
    if (!isHeldOnBlock(view)) view.dispatch(removal(marked));
    return true;
  }
  const first = blockBelowCaret(state);
  if (first) return forward ? mark(view, first) : true;
  const { main } = state.selection;
  if (state.readOnly || state.selection.ranges.length > 1 || !main.empty) return false;
  const block = state.field(blocksField).drawn.find(({ from, to }) => main.head === (forward ? from - 1 : to + 1));
  return block && !foldOf(state, block) ? mark(view, block) : false;
};

/**
 * `text` in a new line: below the marked block, above the first one when the caret stands there, or below the block that
 * ends a folded section.
 */
const writeOnBlock = (view: EditorView, text: string) => {
  const { state } = view;
  if (state.readOnly) return false;
  const above = blockBelowCaret(state);
  const block = markedBlock(state) ?? foldedBeforeCaret(state);
  if (!above && !block) return false;
  view.dispatch({
    changes: block ? { from: block.to, insert: `\n${text}` } : { from: 0, insert: `${text}\n` },
    selection: { anchor: (block ? block.to + 1 : 0) + text.length },
    scrollIntoView: true,
    userEvent: "input.type",
  });
  return true;
};

/**
 * `text` in place of a selection that has a drawn block in it, or that reaches a folded section. A browser that does this
 * on its own takes the element of the block or the dots of the section out of the page, and the letters get lost with it.
 */
const writeOverBlocks = (view: EditorView, text: string) => {
  const { state } = view;
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1 || main.empty) return false;
  let reaches = state.field(blocksField).drawn.some(({ from, to }) => main.from <= from && main.to >= to);
  foldedRanges(state).between(main.from, main.to, () => {
    reaches = true;
  });
  if (!reaches) return false;
  view.dispatch(state.replaceSelection(text), { scrollIntoView: true, userEvent: text ? "input.type" : "delete.selection" });
  return true;
};

/**
 * Makes the place that an input method writes in, and returns it. It has to be there before the browser begins with the
 * first letter.
 */
const makeRoom = (view: EditorView): { node: Node; offset: number } | null => {
  if (!writeOnBlock(view, "") && !writeOverBlocks(view, "")) return null;
  // To the editor the place beside the new line is the same one, so it leaves the browser's caret there.
  const place = view.domAtPos(view.state.selection.main.head);
  view.dom.ownerDocument.getSelection()?.collapse(place.node, place.offset);
  return place;
};

/**
 * What the editor does not pass on from the browser.
 *
 * - On Android an input method is heard at a text of its own, not in the page. And a key arrives a moment later, without
 *   saying that it is held down.
 * - The browser counts where its caret goes after the first letter of an input method before it says that one begins. A
 *   line that is made then moves the caret away from the letter, and the editor would take that for the end of the word.
 */
const browserInput = ViewPlugin.define((view) => {
  const { contentDOM } = view;
  let room: ReturnType<typeof makeRoom> = null;
  let released = true;
  const input = {
    held: false,
    composes() {
      room = makeRoom(view);
    },
    destroy() {
      contentDOM.removeEventListener("keydown", keydown, true);
      contentDOM.removeEventListener("keyup", keyup, true);
      contentDOM.removeEventListener("input", written, true);
      if (context instanceof EventTarget) context.removeEventListener("compositionstart", start);
    },
  };
  const keydown = (event: KeyboardEvent) => {
    if ("synthetic" in event) return;
    input.held = event.repeat;
    released = false;
  };
  // The last press can reach the editor only now, with the next frame.
  const keyup = (event: KeyboardEvent) => {
    if ("synthetic" in event) return;
    released = true;
    window.requestAnimationFrame(() => {
      if (released) input.held = false;
    });
  };
  const written = (event: Event) => {
    if (!room || !("data" in event) || typeof event.data !== "string") return;
    const { node, offset } = room;
    room = null;
    const [text, from] = node instanceof CharacterData ? [node, offset] : [node.childNodes[offset], 0];
    if (text instanceof CharacterData && text.data.startsWith(event.data, from))
      contentDOM.ownerDocument.getSelection()?.collapse(text, from + event.data.length);
  };
  const start = () => void makeRoom(view);
  let context: unknown;
  contentDOM.addEventListener("keydown", keydown, true);
  contentDOM.addEventListener("keyup", keyup, true);
  contentDOM.addEventListener("input", written, true);
  // The editor makes it after its plugins.
  queueMicrotask(() => {
    context = Reflect.get(contentDOM, "editContext");
    if (context instanceof EventTarget) context.addEventListener("compositionstart", start);
  });
  return input;
});

const onMac = () => /Mac|iP/.test(navigator.platform);
/** What a key press is going to write: its letter, or `""` when an input method decides. `null`: nothing. */
const writtenBy = (event: KeyboardEvent): string | null => {
  const { key, code, keyCode } = event;
  if (event.isComposing || event.metaKey) return null;
  if (key === "Dead" || (key === "Process" && /^(Key|Digit)/.test(code))) return "";
  const typed = event.getModifierState("AltGraph") || (!event.ctrlKey && (!event.altKey || onMac()));
  if (key.length !== 1 || !typed) return null;
  return keyCode === 229 ? "" : key;
};
/** The keys that delete, and the one that cuts. */
const deletes = ({ key, ctrlKey, metaKey }: KeyboardEvent) =>
  key === "Backspace" || key === "Delete" || ((ctrlKey || metaKey) && /^[hdkx]$/i.test(key));

const elementOf = (view: EditorView, block: Span) =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-drawn-block")].find((element) => view.posAtDOM(element) === block.from);

const escape = (view: EditorView) => {
  const { state } = view;
  if (state.selection.ranges.length > 1) return false;
  const marked = markedBlock(state);
  if (marked) {
    const selection = beside(state, marked);
    return covers(selection, marked) ? false : select(view, selection);
  }
  const { open, found } = state.field(blocksField);
  const source = open.findLast((source) => touches(state.selection.main, source) && found.some((block) => same(block, source)));
  if (!source) return false;
  closeBlock(view, source);
  return true;
};

const blockRules: Extension = [
  markdownEditorFocused,
  blocksField,
  EditorState.transactionFilter.of((tr) => {
    if (tr.startState.readOnly || !tr.startState.field(blocksField, false)?.drawn.length) return tr;
    return tr.docChanged ? guardBlocks(tr) : tr.selection ? wholeBlocks(tr) : tr;
  }),
  Prec.highest([
    keymap.of([
      { key: "ArrowUp", run: stepVertically(false), shift: extend(false) },
      { key: "ArrowDown", run: stepVertically(true), shift: extend(true) },
      { key: "ArrowLeft", run: stepSideways(false), shift: extendSideways(false) },
      { key: "ArrowRight", run: stepSideways(true), shift: extendSideways(true) },
      { key: "Mod-ArrowLeft", mac: "Alt-ArrowLeft", run: stepSideways(false), shift: extendSideways(false) },
      { key: "Mod-ArrowRight", mac: "Alt-ArrowRight", run: stepSideways(true), shift: extendSideways(true) },
      { key: "Home", run: lineEdge(false) },
      { key: "End", run: lineEdge(true) },
      { mac: "Cmd-ArrowLeft", run: lineEdge(false) },
      { mac: "Cmd-ArrowRight", run: lineEdge(true) },
      { key: "Backspace", run: remove(false), shift: remove(false) },
      { key: "Delete", run: remove(true) },
      { key: "Mod-Backspace", mac: "Alt-Backspace", run: remove(false) },
      { key: "Mod-Delete", mac: "Alt-Delete", run: remove(true) },
      { key: "Enter", run: (view) => writeOnBlock(view, ""), shift: (view) => writeOnBlock(view, "") },
      {
        key: "Tab",
        run: (view) => {
          const marked = markedBlock(view.state);
          const button = marked && elementOf(view, marked)?.querySelector<HTMLElement>("button:not(:disabled)");
          if (!button) return false;
          button.focus();
          return true;
        },
      },
    ]),
    EditorView.inputHandler.of((view, _from, _to, text) => (text === "" ? isHeldOnBlock(view) : writeOnBlock(view, text))),
    // Before the editor itself hears of it: the line has to be drawn as in any other edit.
    EditorView.domEventObservers({ compositionstart: (_event, view) => view.plugin(browserInput)?.composes() }),
    EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (deletes(event) && isHeldOnBlock(view)) return true;
        // A note with nothing but blocks has no line that the browser could write in, so it would not even ask.
        const text = writtenBy(event);
        if (text === "") makeRoom(view);
        return !!text && (writeOnBlock(view, text) || writeOverBlocks(view, text));
      },
      // Otherwise the browser takes the block's element out of the page before the editor hears of the letter. A menu of
      // the browser deletes here, too.
      beforeinput: (event, view) => {
        const { inputType, data, isComposing } = event;
        if (isComposing) return false;
        const handled = /^delete(?!By)/.test(inputType)
          ? remove(inputType.endsWith("Forward"))(view)
          : inputType === "insertText" && !!data && (writeOnBlock(view, data) || writeOverBlocks(view, data));
        if (!handled) return false;
        event.preventDefault();
        return true;
      },
      // Without a selection the editor would take a line of the hidden source.
      copy: (_event, view) => !!blockBelowCaret(view.state),
      cut: (_event, view) => !!blockBelowCaret(view.state),
    }),
  ]),
  // After the menus of suggestions, which close first.
  Prec.high(keymap.of([{ key: "Escape", run: escape }])),
  browserInput,
  // Last, so that nobody hears of the new selection before the edit that led to it.
  Prec.lowest(followMark),
];

/** Draws the blocks of one kind by the rule above. */
export const drawnBlocks = (kind: BlockKind): Extension => [blockKinds.of(kind), blockRules];
