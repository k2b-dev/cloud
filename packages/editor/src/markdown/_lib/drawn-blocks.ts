/**
 * Blocks that are drawn in place of their source, such as a chart, a formula on lines of its own or a diagram.
 *
 * The source of a block shows while the caret stands in it or at its edge, so nobody writes into text that they do not
 * see. A click and the arrow keys do not lead the caret there: a press on or beside a block leaves the caret and the focus
 * where they are, and an arrow key goes on to the next text that can be seen. Only the button `</>` leads there, and what
 * goes to a place in the text on purpose, such as a search.
 *
 * Nothing here changes, refuses or adds to an edit. It decides where a press and a key put the caret, and what is drawn.
 */
import {
  cursorCharBackward,
  cursorCharForward,
  cursorCharLeft,
  cursorCharRight,
  cursorGroupLeft,
  cursorGroupRight,
  cursorSyntaxLeft,
  cursorSyntaxRight,
  selectCharBackward,
  selectCharForward,
  selectCharLeft,
  selectCharRight,
  selectGroupLeft,
  selectGroupRight,
} from "@codemirror/commands";
import { foldedRanges } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  type Extension,
  Facet,
  Prec,
  type Range,
  type SelectionRange,
  StateField,
} from "@codemirror/state";
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  type WidgetType,
} from "@codemirror/view";
import { tablesIn } from "@k2b/ui/text-editor";
import {
  type CursorZoneRange,
  type CursorZoneState,
  leaveMarkdownSource,
  placeMarkdownCaret,
  revealedSelection,
  selectionIntersectsRange,
} from "./cursor-zone-field";
import { escapeHtml } from "./escape-html";
import { HtmlWidget } from "./html-widget";

/**
 * What the arrow keys select with Shift: a block as a whole, or from the lines right beside it on the lines of its source.
 * In a note with a kind that selects every line, they go by lines of the note, also in a text that is wrapped.
 */
export type Selects = "whole" | "lines" | "every line";

type BlockKind =
  /** Every block of a kind that follows the rule above, drawn or open. */
  | { sources: (state: EditorState) => readonly CursorZoneRange[]; selects: Selects }
  /** The widgets that a kind draws now. Its blocks still open for a caret beside them. */
  | { drawn: (state: EditorState) => DecorationSet };

const blockKinds = Facet.define<BlockKind>();

/**
 * Where a caret belongs to the block from `from` to `to`: its source, and the indentation or the `>` in front of it, which
 * is all that is left of its first line while it is drawn.
 */
export const sourceZone = ({ doc }: EditorState, from: number, to: number): CursorZoneRange => {
  const [first, last] = [doc.lineAt(from), doc.lineAt(to)];
  return {
    from: /^[\s>]*$/.test(first.text.slice(0, from - first.from)) ? first.from : from,
    to: last.text.slice(to - last.from).trim() ? to : last.to,
  };
};

/** Where the open sources begin that this edit replaced a selection in. A composed word that replaces a selection comes in
 *  two steps. A block that is drawn after the first one, right beside the place of the word, would take that place from
 *  the browser. So the source stays until the next step. */
const replacedIn = StateField.define<readonly number[]>({
  create: () => [],
  update(_, { docChanged, startState, changes }) {
    if (!docChanged || startState.selection.main.empty) return [];
    return sourcesIn(startState)
      .filter((zone) => showsSource(startState, zone, zone.selects))
      .map(({ from }) => changes.mapPos(from));
  },
});

/** Whether a selection comes from the text above and ends right in front of the block at `from`. The line break alone can
 *  stand between two drawn blocks, and a table hides the text that a selection begins in. */
const comesFromText = (state: EditorState, range: SelectionRange, from: number): boolean => {
  if (range.empty || range.to !== from || tableAt(state, range.from)) return false;
  return range.from < from - 1 || state.doc.lineAt(range.from).length === 0;
};

/**
 * Whether the source in this zone shows now: a caret stands in it or at its edge, or a selection reaches into it. A
 * selection that only touches an edge shows the source of a kind that selects by lines, and of no other.
 *
 * A selection that comes from the text above is the exception, because a letter that replaces it could take the block along.
 * From further up than the line right above it shows every source. In that line alone it shows none, because three clicks
 * on it make one.
 */
export const showsSource = (state: EditorState, { from, to }: CursorZoneRange, selects: Selects): boolean =>
  !!revealedSelection(state)?.ranges.some((range) => {
    if (range.empty) return from <= range.head && range.head <= to;
    if (comesFromText(state, range, from)) return range.from < state.doc.lineAt(from - 1).from;
    return selects === "whole" ? range.from < to && range.to > from : range.from <= to && range.to >= from;
  }) || !!state.field(replacedIn, false)?.includes(from);

/** Everywhere that a caret or the end of a selection changes how these blocks are drawn: in the source, at its edges, and
 *  right in front of it and behind it. */
export const caretPlaces = ({ doc }: EditorState, zones: readonly CursorZoneRange[]): CursorZoneRange[] =>
  zones
    .flatMap(({ from, to }) => [{ from, to }, ...[from - 1, from, to, to + 1].map((place) => ({ from: place, to: place }))])
    // The note can begin or end with a block, and an edit cannot carry along a place outside of the note.
    .filter(({ from, to }) => from >= 0 && to <= doc.length);

/** Stands for the line break between the caret's line and the block below it. */
class BreakWidget extends HtmlWidget {
  override eq(other: WidgetType) {
    return other instanceof BreakWidget;
  }
  override html() {
    return '<div class="cm-drawn-block-edge"></div>';
  }
  override get estimatedHeight() {
    return 0;
  }
}
const breakAbove = Decoration.widget({ widget: new BreakWidget(), block: true, side: 1 });
/** The one character of the source in a line of no height. A decoration of the line itself would get lost in an update,
 *  because such a line can begin in the middle of a line of the note. */
const restOfSource = Decoration.mark({ class: "cm-drawn-block-rest", attributes: { "aria-hidden": "true" } });

const LIST_ITEM = /^[\s>]*([-*+]|\d+[.)])\s/;

/**
 * Draws a block in place of its source. A browser that deletes on its own, without telling the editor of a key, takes the
 * whole element next to its caret out of the page, and with it the source. The same happens to a block at the end of a
 * selection that a letter replaces. So while a caret stands right beside a block, or the line above is selected with its
 * break, something of no height lies between the two, and the browser changes the same text as in the source.
 */
export const drawInPlace = (
  state: EditorState,
  widget: WidgetType,
  from: number,
  to: number,
  selects: Selects,
): { block: Range<Decoration>; edges: Range<Decoration>[] } => {
  const zone = sourceZone(state, from, to);
  const ranges = revealedSelection(state)?.ranges ?? [];
  const caretStandsAt = (position: number) => ranges.some((range) => range.empty && range.head === position);
  const edges: Range<Decoration>[] = [];
  // Above the block an element that stands for the line break, and a line that begins with the source, for the browser
  // to join. An indentation is such a line already, unless the source begins with it: a browser drops a space there.
  const reached = caretStandsAt(zone.from - 1) || ranges.some((range) => comesFromText(state, range, zone.from));
  const above = reached && state.doc.lineAt(zone.from).from === zone.from && !/\s/.test(state.sliceDoc(from, from + 1));
  const cut = above && zone.from === from && state.doc.lineAt(from).from === from;
  if (above) edges.push(breakAbove.range(zone.from - 1));
  if (cut) edges.push(restOfSource.range(from, from + 1));
  // Below it a line that ends with the source. The mark of a list item and a table are drawn too, and would get lost.
  const hidesText = () => LIST_ITEM.test(state.doc.lineAt(zone.to + 1).text) || !!tableAt(state, zone.to + 1);
  const below = caretStandsAt(zone.to + 1) && !(selects === "whole" && hidesText());
  if (below) edges.push(restOfSource.range(to - 1, to));
  return {
    block: Decoration.replace({ widget, block: true, inclusiveStart: !cut, inclusiveEnd: !below }).range(
      cut ? from + 1 : from,
      below ? to - 1 : to,
    ),
    edges,
  };
};

/** A block between the lines of text. `follows` tells whether it follows the rule at the top. */
type DrawnBlock = CursorZoneRange & { follows: boolean };

/** The blocks that are drawn now, in their order. One inside another, or in a table, is part of what is drawn there. */
const drawnBlocks = (state: EditorState): DrawnBlock[] => {
  const found: DrawnBlock[] = [];
  for (const kind of state.facet(blockKinds)) {
    if ("sources" in kind)
      for (const { from, to } of kind.sources(state)) {
        const zone = sourceZone(state, from, to);
        if (!showsSource(state, zone, kind.selects)) found.push({ ...zone, follows: true });
      }
    else
      for (let cursor = kind.drawn(state).iter(); cursor.value; cursor.next())
        if (cursor.from < cursor.to) found.push({ ...sourceZone(state, cursor.from, cursor.to), follows: false });
  }
  found.sort((one, other) => one.from - other.from || other.to - one.to);
  const tables = found.length > 0 ? tablesIn(state) : [];
  let end = -1;
  return found.filter((block) => {
    if (block.from < end || tables.some(({ from, to }) => from < block.from && block.from <= to)) return false;
    end = block.to;
    return true;
  });
};

/** The whole lines of a block. */
const linesOf = ({ doc }: EditorState, { from, to }: CursorZoneRange): CursorZoneRange => ({
  from: doc.lineAt(from).from,
  to: doc.lineAt(to).to,
});

const holds = ({ from, to }: CursorZoneRange, position: number) => from <= position && position <= to;

/** The lines from `from` to `to` that a person sees as one, because a section is folded into them. */
const visualLine = (state: EditorState, position: number): CursorZoneRange & { visibleTo: number } => {
  let { from, to } = state.doc.lineAt(position);
  let visibleTo = to;
  const folds = foldedRanges(state);
  for (let grown = true; grown; ) {
    grown = false;
    folds.between(from, to, (start, end) => {
      if (start < from && end >= from) [from, grown] = [state.doc.lineAt(start).from, true];
      if (end > to && start <= to) [to, grown] = [state.doc.lineAt(end).to, true];
      if (start < end) visibleTo = Math.min(visibleTo, start);
    });
  }
  return { from, to, visibleTo: Math.max(from, visibleTo) };
};

/** The first position behind a block, or in front of it, that belongs to none of `blocks`. It can lie outside the note. */
const beyond = (state: EditorState, blocks: readonly DrawnBlock[], block: CursorZoneRange, forward: boolean): number => {
  for (let next: CursorZoneRange | undefined = block; ; ) {
    const position: number = forward ? next.to + 1 : next.from - 1;
    next = blocks.find((other) => holds(other, position));
    if (!next) return position;
  }
};

const tableAt = (state: EditorState, position: number) => tablesIn(state).find((table) => holds(table, position));

/**
 * The caret at a position beside a block. In a table, whose source is hidden as well, it goes into the nearest cell, and
 * in a folded section to the end of its heading. Where the note has no text on this side, it goes to the edge of the last
 * block there, whose source then shows.
 */
const caretAt = (state: EditorState, position: number, forward: boolean): SelectionRange => {
  if (position < 0 || position > state.doc.length) return EditorSelection.cursor(forward ? state.doc.length : 0);
  const table = tableAt(state, position);
  if (table) {
    // The second line only divides the head from the rows.
    const cell = table.lines.at(forward || table.lines.length < 3 ? 0 : -1)?.cells[0];
    return EditorSelection.cursor(Math.min(Math.max(cell?.from ?? table.from, table.from + 1), table.to - 1));
  }
  return EditorSelection.cursor(forward ? position : Math.min(position, visualLine(state, position).visibleTo));
};

const select = (view: EditorView, range: SelectionRange) => {
  // A range on its own would lose the column that the arrow keys come back to.
  view.dispatch({ selection: EditorSelection.create([range]), scrollIntoView: true, userEvent: "select" });
  return true;
};

/** Where `command` would put the selection, without moving it. */
const selectionAfter = (view: EditorView, command: Command): SelectionRange | undefined => {
  let range: SelectionRange | undefined;
  const dispatch = (tr: { newSelection?: EditorSelection }) => {
    range = tr.newSelection?.main;
  };
  command(Object.create(view, { dispatch: { value: dispatch } }));
  return range;
};

/** An arrow key to the side: does what `command` does, but goes past a drawn block and not to its edge. */
const sideways =
  (command: Command): Command =>
  (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1) return false;
    const blocks = drawnBlocks(state).filter(({ follows }) => follows);
    const next = blocks.length > 0 ? selectionAfter(view, command) : undefined;
    const block = next && blocks.find((block) => holds(block, next.head));
    if (!block) return false;
    const forward = next.head >= main.to;
    return select(view, caretAt(state, beyond(state, blocks, block, forward), forward));
  };

/** What the arrow keys take in one step with Shift, whether it is drawn now or not: a block that the selection is not in. */
const wholeBlocks = (state: EditorState, kind: BlockKind): CursorZoneRange[] => {
  if ("sources" in kind) {
    const { doc, selection } = state;
    return kind.sources(state).filter(({ from, to }) => {
      if (kind.selects === "whole") return !selectionIntersectsRange(selection.main, from, to);
      const [first, last] = [doc.lineAt(Math.max(from - 1, 0)), doc.lineAt(Math.min(to + 1, doc.length))];
      return !selectionIntersectsRange(selection.main, first.from, last.to);
    });
  }
  const blocks: CursorZoneRange[] = [];
  for (let cursor = kind.drawn(state).iter(); cursor.value; cursor.next())
    if (cursor.from < cursor.to) blocks.push({ from: cursor.from, to: cursor.to });
  return blocks;
};

/** An arrow key to the side with Shift: does what `command` does, but never ends inside of a block that it takes whole. */
const sidewaysSelecting =
  (command: Command): Command =>
  (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1) return false;
    const blocks = state.facet(blockKinds).flatMap((kind) => ("sources" in kind ? wholeBlocks(state, kind) : []));
    const next = blocks.length > 0 ? selectionAfter(view, command) : undefined;
    const block = next && blocks.find(({ from, to }) => from < next.head && next.head < to);
    if (!block) return false;
    return select(view, EditorSelection.range(main.anchor, next.head > main.head ? block.to : block.from));
  };

/** Does what `command` does with the caret or, with Shift, the selection, but goes past a drawn block like the arrow keys. */
export const pastDrawnBlocks = (command: Command, extend: boolean): Command => {
  const past = (extend ? sidewaysSelecting : sideways)(command);
  return (view) => past(view) || command(view);
};

/** The caret in the line at `position`, in the column that the arrow keys come back to. */
const caretInLine = (
  view: EditorView,
  position: number,
  forward: boolean,
  goal: number | undefined,
  characters: number,
): SelectionRange => {
  const { state } = view;
  if (position < 0 || position > state.doc.length || tableAt(state, position)) return caretAt(state, position, forward);
  const { from, visibleTo } = visualLine(state, position);
  const box = goal === undefined ? null : view.coordsAtPos(forward ? from : visibleTo, forward ? 1 : -1);
  // A line far outside the screen is not drawn and has no columns yet.
  if (!box || goal === undefined) return EditorSelection.cursor(Math.min(from + characters, visibleTo), undefined, undefined, goal);
  const { left } = view.contentDOM.getBoundingClientRect();
  const { pos, assoc } = view.posAndSideAtCoords({ x: left + goal, y: (box.top + box.bottom) / 2 }, false);
  return EditorSelection.cursor(Math.max(from, Math.min(pos, visibleTo)), assoc, undefined, goal);
};

/** Arrow up and down: past every block that is drawn between this line and the next one with text. */
const vertically =
  (forward: boolean): Command =>
  (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1 || !main.empty) return false;
    // A block takes whole lines, also behind the bullet of a list item.
    const blocks = drawnBlocks(state).map((block) => ({ ...block, ...linesOf(state, block) }));
    if (blocks.length === 0) return false;
    const line = visualLine(state, main.head);
    const beside = forward ? line.to + 1 : line.from - 1;
    const own = forward ? blocks.find((block) => holds(block, main.head)) : undefined;
    const block = own ?? blocks.find((block) => holds(block, beside));
    // The line above can be a section that is folded with the block in it.
    if (!block || (!own && !forward && visualLine(state, beside).from < block.from)) return false;
    const step = view.moveVertically(EditorSelection.cursor(main.head, main.assoc, undefined, main.goalColumn), forward);
    // A long line goes on in its next row.
    if (!own && step.head !== main.head && holds(line, step.head)) return false;
    const past = beyond(state, blocks, block, forward);
    return select(view, caretInLine(view, past, forward, step.goalColumn ?? main.goalColumn, main.head - line.from));
  };

/** Arrow up and down with Shift: past the blocks that they take whole, and into the source of any other. */
const verticallySelecting =
  (forward: boolean): Command =>
  (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1) return false;
    const { from, to } = state.doc.lineAt(main.head);
    const beside = forward ? to + 1 : from - 1;
    const characters = main.head - from;
    const selectTo = (head: number, goal?: number) => select(view, EditorSelection.range(main.anchor, head, goal));
    const inLine = (position: number) => {
      if (position < 0 || position > state.doc.length) return forward ? state.doc.length : 0;
      const line = state.doc.lineAt(position);
      return Math.min(line.from + characters, line.to);
    };
    for (const kind of state.facet(blockKinds)) {
      const blocks = wholeBlocks(state, kind).map((block) => linesOf(state, block));
      let position = beside;
      for (let block = blocks.find((block) => holds(block, position)); block; block = blocks.find((block) => holds(block, position)))
        position = forward ? block.to + 1 : block.from - 1;
      if (position !== beside || ("sources" in kind && kind.selects === "every line" && kind.sources(state).length > 0))
        return selectTo(inLine(position));
    }
    const block = drawnBlocks(state)
      .map((block) => linesOf(state, block))
      .find((block) => holds(block, beside));
    if (!block) return false;
    const step = view.moveVertically(EditorSelection.cursor(main.head, main.assoc, undefined, main.goalColumn), forward);
    // A long line goes on in its next row.
    if (step.head !== main.head && holds({ from, to }, step.head)) return false;
    selectTo(inLine(beside), step.goalColumn);
    if (characters === 0) return true;
    // Now the source shows, and its line has columns.
    return selectTo(caretInLine(view, beside, forward, step.goalColumn, characters).head, step.goalColumn);
  };

/** Marks each button `</>`, in a drawn block and in an open source. */
export const SOURCE_TOGGLE = "cm-source-toggle";

/** Carries the name of the button on the first line of an open source. */
const TOGGLE_LABEL = "data-source-toggle";
/** The line that a button of an open source belongs to now. */
const toggledLine = new WeakMap<Element, HTMLElement>();
/** Where the block of a button `</>` stands in the text. */
const toggledAt = (view: EditorView, button: Element): number => {
  const line = toggledLine.get(button);
  return line ? view.posAtDOM(line, line.childNodes.length) : view.posAtDOM(button);
};

/** The button `</>` alone, for a kind that has a place of its own for it. */
export const toggleHtml = (label: string, pressed: boolean): string =>
  `<button type="button" class="k2b-button k2b-icon-button ${SOURCE_TOGGLE}" data-size="sm" data-variant="ghost" aria-label="${escapeHtml(label)}" aria-pressed="${pressed}"><span class="k2b-button__label"><i class="ti ti-code" aria-hidden="true"></i></span></button>`;

/** The button `</>` of a drawn block, for its `html()`. `connectDrawnBlock` makes it work. */
export const sourceToggleHtml = (label: string): string => `<span class="cm-drawn-block-toggle">${toggleHtml(label, false)}</span>`;

/** What takes a press for itself inside a block. */
const TAKES_PRESS =
  'a, button, input, select, textarea, label, summary, canvas, [contenteditable="true"], [tabindex="0"]:not(.k2b-zoom-pan)';

/** Puts the focus on the button of a block, drawn or open. A text that nobody can write in takes no focus itself. */
const focusToggle = (view: EditorView, block: CursorZoneRange, options: FocusOptions = { preventScroll: true }): boolean => {
  const buttons = [...view.scrollDOM.querySelectorAll<HTMLElement>(`.${SOURCE_TOGGLE}`)];
  const button = buttons.find((button) => holds(block, toggledAt(view, button)));
  button?.focus(options);
  return !!button;
};

/** Every block that follows the rule, drawn or open. */
const followers = (state: EditorState): (CursorZoneRange & { selects: Selects })[] =>
  state
    .facet(blockKinds)
    .flatMap((kind) => ("sources" in kind ? kind.sources(state).map(({ from, to }) => ({ from, to, selects: kind.selects })) : []));
const sourcesIn = (state: EditorState): (CursorZoneRange & { selects: Selects })[] =>
  followers(state).map(({ from, to, selects }) => ({ ...sourceZone(state, from, to), selects }));

/** Where the source of a drawn block begins. Its element alone does not tell: beside a caret it stands for less (`drawInPlace`). */
export const drawnFrom = (element: HTMLElement, view: EditorView): number => {
  const position = view.posAtDOM(element);
  return followers(view.state).find((block) => holds(block, position))?.from ?? position;
};

/** Shows the source of the drawn block and puts the caret at its start. */
export const revealSource = (element: HTMLElement, view: EditorView): void => {
  const from = drawnFrom(element, view);
  // First the focus: while the button still has it, the change would count as leaving the text, which closes every source.
  view.focus();
  // A read-only note cannot take the focus; the press itself places the caret.
  view.dispatch({ selection: { anchor: from }, scrollIntoView: true, effects: placeMarkdownCaret.of() });
  const block = sourcesIn(view.state).find((block) => holds(block, from));
  if (block && !view.state.facet(EditorView.editable)) focusToggle(view, block);
};

/**
 * The part of a drawn block that is the same for every kind: a press leaves the caret and the focus where they are, the
 * button `</>` shows the source, and Escape goes from its buttons back to the text.
 */
export const connectDrawnBlock = (element: HTMLElement, view: EditorView): void => {
  element.addEventListener("mousedown", (event) => {
    event.stopPropagation();
    // A reader can still select the words of a list to copy them.
    if (!view.state.readOnly && !(event.target instanceof Element && element.contains(event.target.closest(TAKES_PRESS))))
      event.preventDefault();
  });
  element.addEventListener("dblclick", (event) => event.stopPropagation());
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !view.state.facet(EditorView.editable)) return;
    event.preventDefault();
    view.focus();
  });
  element.querySelector(".cm-drawn-block-toggle > button")?.addEventListener("click", () => revealSource(element, view));
};

/** Shows the block at `position` again and puts the caret into the text beside it. */
const closeSource = (view: EditorView, position: number): boolean => {
  const { state } = view;
  const sources = sourcesIn(state).map((zone) => ({ ...zone, follows: true }));
  const block = sources.find((block) => holds(block, position));
  if (!block) return false;
  const places = [true, false]
    .map((forward) => ({ forward, at: beyond(state, sources, block, forward) }))
    .filter(({ at }) => at >= 0 && at <= state.doc.length);
  const place = places.find(({ at }) => !tableAt(state, at)) ?? places[0];
  if (place) {
    view.focus();
    view.dispatch({ selection: caretAt(state, place.at, place.forward), effects: placeMarkdownCaret.of() });
  }
  // A note of nothing but blocks has no text to go to, so the person leaves the text for the button of the block.
  else view.dispatch({ effects: leaveMarkdownSource.of() });
  if (!place || !view.state.facet(EditorView.editable)) focusToggle(view, block);
  return true;
};

/** Marks the first line of a source that shows, for the button that leads back to the drawing. `label` is its name. */
export const openSourceToggle = (state: EditorState, from: number, label: string): Range<Decoration>[] => [
  Decoration.line({ attributes: { [TOGGLE_LABEL]: label } }).range(state.doc.lineAt(from).from),
];

/**
 * The buttons that lead back from an open source, each over the end of its first line. They lie outside of the text: a
 * browser that deletes on its own next to an element in a line deletes the element, and the letter stays.
 */
class SourceToggles {
  private buttons: HTMLElement[] = [];

  constructor(private readonly view: EditorView) {
    this.docViewUpdate();
  }

  update({ geometryChanged, state }: ViewUpdate) {
    // In the text Escape does the same.
    for (const button of this.buttons) button.tabIndex = state.facet(EditorView.editable) ? -1 : 0;
    if (geometryChanged && this.buttons.length > 0) this.place();
  }

  docViewUpdate() {
    const lines = [...this.view.contentDOM.querySelectorAll<HTMLElement>(`[${TOGGLE_LABEL}]`)];
    for (const button of this.buttons.splice(lines.length)) button.parentElement?.remove();
    for (const [index, line] of lines.entries()) {
      const button = this.buttons[index] ?? this.add();
      this.buttons[index] = button;
      toggledLine.set(button, line);
      const label = line.getAttribute(TOGGLE_LABEL)!;
      if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    }
    if (lines.length > 0) this.place();
  }

  destroy() {
    for (const button of this.buttons) button.parentElement?.remove();
  }

  private add() {
    const { view } = this;
    const wrapper = document.createElement("span");
    wrapper.className = "cm-block-source-toggle";
    wrapper.innerHTML = toggleHtml("", true);
    const button = wrapper.querySelector("button")!;
    button.tabIndex = view.state.facet(EditorView.editable) ? -1 : 0;
    button.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      // The focus stays in the text: without it the source would close before the button comes up.
      event.preventDefault();
    });
    button.addEventListener("click", () => closeSource(view, toggledAt(view, button)));
    button.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && closeSource(view, toggledAt(view, button))) event.preventDefault();
    });
    view.scrollDOM.append(wrapper);
    return button;
  }

  private place() {
    const { scrollDOM } = this.view;
    this.view.requestMeasure({
      key: this,
      read: () => {
        const scroller = scrollDOM.getBoundingClientRect();
        return this.buttons.map((button) => {
          const line = toggledLine.get(button)!.getBoundingClientRect();
          return { top: line.top - scroller.top + scrollDOM.scrollTop, right: scroller.right - line.right - scrollDOM.scrollLeft };
        });
      },
      write: (places) => {
        for (const [index, { top, right }] of places.entries()) {
          const { style } = this.buttons[index]?.parentElement ?? {};
          if (style) Object.assign(style, { top: `${top}px`, right: `${right}px` });
        }
      },
    });
  }
}

/** A press beside a drawn block would end at the nearest place in the text, which is the edge of the block. */
const pressBeside = (view: EditorView) => (event: MouseEvent) => {
  // The middle button pastes, and Shift takes the text up to the block into the selection.
  if (event.button === 1 || event.shiftKey || !(event.target instanceof Element) || event.target.closest(".cm-panels, .cm-tooltip")) return;
  const { state } = view;
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  const block = drawnBlocks(state).find((block) => block.follows && holds(block, position));
  if (!block) return;
  const widget = event.target.closest('[contenteditable="false"]');
  if (widget && view.contentDOM.contains(widget)) return;
  // Above the first block and below the last one there is no text, and a press there writes on at that end of the note.
  const box = view.lineBlockAt(position);
  if (block.to === state.doc.length && event.clientY > view.documentTop + box.bottom) return;
  if (block.from === 0 && event.clientY < view.documentTop + box.top) return;
  event.preventDefault();
  event.stopPropagation();
};

/**
 * Tab where it leaves the text, as after Escape, goes from the line right above a block to the button of that block, and
 * Shift+Tab from the line right below. From any other line both go where the browser takes them. A reader's note takes no
 * focus, so for a reader the line is the one of their last click.
 */
const tabToToggle = (view: EditorView) => (event: KeyboardEvent) => {
  if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
  const { state, contentDOM } = view;
  const { activeElement, body } = contentDOM.ownerDocument;
  const clicked = activeElement === body ? contentDOM.ownerDocument.getSelection() : null;
  let place = state.selection.main.head;
  if (clicked?.focusNode && contentDOM.contains(clicked.focusNode) && !state.facet(EditorView.editable))
    place = view.posAtDOM(clicked.focusNode, clicked.focusOffset);
  else if (event.target !== contentDOM) return;
  const { from, to } = visualLine(state, place);
  const beside = event.shiftKey ? from - 1 : to + 1;
  const block = drawnBlocks(state).find((block) => block.follows && holds(linesOf(state, block), beside));
  if (block && focusToggle(view, block, { preventScroll: false })) event.preventDefault();
};

const keys: Extension = [
  replacedIn,
  Prec.highest(
    keymap.of([
      { key: "ArrowUp", run: vertically(false), shift: verticallySelecting(false) },
      { key: "ArrowDown", run: vertically(true), shift: verticallySelecting(true) },
      { key: "ArrowLeft", run: sideways(cursorCharLeft), shift: sidewaysSelecting(selectCharLeft) },
      { key: "ArrowRight", run: sideways(cursorCharRight), shift: sidewaysSelecting(selectCharRight) },
      {
        key: "Mod-ArrowLeft",
        mac: "Alt-ArrowLeft",
        run: sideways(cursorGroupLeft),
        shift: sidewaysSelecting(selectGroupLeft),
      },
      {
        key: "Mod-ArrowRight",
        mac: "Alt-ArrowRight",
        run: sideways(cursorGroupRight),
        shift: sidewaysSelecting(selectGroupRight),
      },
      // With Shift these two go through the source step by step, as in any text.
      {
        key: "Alt-ArrowLeft",
        mac: "Ctrl-ArrowLeft",
        run: sideways(cursorSyntaxLeft),
      },
      {
        key: "Alt-ArrowRight",
        mac: "Ctrl-ArrowRight",
        run: sideways(cursorSyntaxRight),
      },
      // What the arrow keys do on a Mac, these do as well.
      { mac: "Ctrl-p", run: vertically(false), shift: verticallySelecting(false) },
      { mac: "Ctrl-n", run: vertically(true), shift: verticallySelecting(true) },
      { mac: "Ctrl-b", run: sideways(cursorCharBackward), shift: sidewaysSelecting(selectCharBackward) },
      { mac: "Ctrl-f", run: sideways(cursorCharForward), shift: sidewaysSelecting(selectCharForward) },
    ]),
  ),
  // After everything else that Escape closes.
  keymap.of([
    {
      key: "Escape",
      run: (view) => {
        const { main, ranges } = view.state.selection;
        return ranges.length === 1 && main.empty && closeSource(view, main.head);
      },
    },
  ]),
  ViewPlugin.fromClass(SourceToggles),
  ViewPlugin.define((view) => {
    const press = pressBeside(view);
    view.scrollDOM.addEventListener("mousedown", press, true);
    const tab = tabToToggle(view);
    // Around the text, so that a key which indents there is already taken, and where the key of a reader arrives.
    const { ownerDocument } = view.dom;
    ownerDocument.addEventListener("keydown", tab);
    return {
      destroy: () => {
        view.scrollDOM.removeEventListener("mousedown", press, true);
        ownerDocument.removeEventListener("keydown", tab);
      },
    };
  }),
];

/** The keys and presses at the blocks of one kind. All kinds share one set of keys, which knows the blocks of each. */
export const drawnBlockKeys = (kind: BlockKind): Extension => [blockKinds.of(kind), keys];

/** The same for a kind that keeps its blocks in a cursor-zone field. */
export const drawnFieldKeys = (field: StateField<CursorZoneState>, selects: Selects): Extension =>
  drawnBlockKeys({ sources: (state) => state.field(field).sources ?? [], selects });
