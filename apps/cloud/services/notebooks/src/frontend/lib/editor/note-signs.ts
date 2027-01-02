/**
 * Quotes and headings in the formatted text of a note. Their signs (`>` and `##`) stay in the text, but a person never sees
 * them and the caret never stands in them: a quote has a line at its left side and a heading has its size. The editor and
 * the page's early view draw them from the same state. `note-sign-keys.ts` has the keys that write and delete at them.
 *
 * Boxes (`> [!note]`), the source of a `:::` block and the note's title keep their own ways.
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  type Range,
  type SelectionRange,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state";
import { type Command, Decoration, type DecorationSet, Direction, EditorView, keymap } from "@codemirror/view";
import {
  changedMarkdownBlocks,
  docText,
  exclusionsChanged,
  HtmlWidget,
  intersectsMarkdownSpans,
  type MarkdownSpan,
  mergeMarkdownSpans,
  noticeQuotes,
  noticesIn,
  pastDrawnBlocks,
  treeOrDocChanged,
} from "@k2b/editor/markdown";
import type { Tree } from "@lezer/common";
import { notebookExcludedRanges } from "../../../lib/drawn-parts";
import { titleLines } from "../../../lib/note-insights";

/** Signs beside each other, up to the words behind them. */
type Run = { from: number; to: number; quotes: number };
/** What the signs say about one line of the note. */
export type SignRow = {
  line: Line;
  /** Each `>` with the space behind it. */
  quotes: MarkdownSpan[];
  /** Where each quote around the line begins, the outermost first; a line may go on in a quote without a sign. */
  blocks: number[];
  /** Steps of the list entry that the quote stands in. */
  steps: number;
  first: boolean;
  last: boolean;
  /** The level of the heading, 0 for other text. */
  level: number;
  /** A heading between the blocks of the note, which has room above and below. */
  free: { first: boolean; last: boolean } | null;
  mark: MarkdownSpan | null;
  runs: Run[];
};

export const blank = (text: string) => !text.trim();
const titleOf = (doc: Text) => titleLines(doc.line(1).text, doc.lines > 1 ? doc.line(2).text : undefined);

/** The source of these blocks stays as it is written. Notes without one are not read. */
export const literalSpans = (doc: Text): readonly MarkdownSpan[] => {
  const text = docText(doc);
  if (!text.includes(":::")) return [];
  return mergeMarkdownSpans([...notebookExcludedRanges(text), ...noticesIn(text).map(({ from, to }) => ({ from, to }))]);
};
const NOTICE_START = /^ {0,3}>[ \t]*\[!/;
const isNotice = (doc: Text, from: number) => {
  const line = doc.lineAt(from);
  return NOTICE_START.test(line.text) && noticeQuotes(docText(doc)).has(line.from);
};

/** Reads the signs of the lines between two places. */
export const readRows = (doc: Text, tree: Tree, from: number, to: number, literal: () => readonly MarkdownSpan[]): SignRow[] => {
  const rows = new Map<number, SignRow>();
  const [firstLine, lastLine] = [doc.lineAt(from).number, doc.lineAt(to).number];
  const rowsOf = (from: number, to: number, see: (row: SignRow) => void) => {
    const last = Math.min(lastLine, doc.lineAt(to).number);
    for (let number = Math.max(firstLine, doc.lineAt(from).number); number <= last; number++) {
      let row = rows.get(number);
      if (!row) {
        const line = doc.line(number);
        row = { line, quotes: [], blocks: [], steps: 0, first: false, last: false, level: 0, free: null, mark: null, runs: [] };
        rows.set(number, row);
      }
      see(row);
    }
  };
  const title = firstLine > 2 ? 0 : titleOf(doc);
  const isLiteral = (at: number) => intersectsMarkdownSpans(literal(), at, at + 1);
  const entries: number[] = [];
  let quotes = 0;
  tree.iterate({
    from: doc.line(firstLine).from,
    to: doc.line(lastLine).to,
    enter(node) {
      const { name, from, to } = node;
      if (name === "Document" || name === "BulletList" || name === "OrderedList") return;
      if (name === "ListItem") {
        // A task in a numbered list has its number and its box, each in a step of its own.
        entries.push(node.node.parent?.name === "OrderedList" && node.node.getChild("Task") ? 2 : 1);
        return;
      }
      if (name === "Blockquote") {
        if (!quotes && (isLiteral(from) || isNotice(doc, from))) return false;
        const outermost = !quotes++;
        const steps = entries.length ? entries.length - 1 + entries.at(-1)! : 0;
        const [first, last] = [doc.lineAt(from).number, doc.lineAt(to).number];
        rowsOf(from, to, (row) => {
          row.blocks.push(from);
          if (!outermost) return;
          row.steps = steps;
          row.first = row.line.number === first;
          row.last = row.line.number === last;
        });
        return;
      }
      if (name === "QuoteMark") {
        if (quotes)
          rowsOf(from, from, (row) => row.quotes.push({ from, to: to + Number(/[ \t]/.test(row.line.text.charAt(to - row.line.from))) }));
        return false;
      }
      const level = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
      if (level) {
        if (!quotes && isLiteral(from)) return false;
        const parent = node.node.parent?.name;
        const [first, last] = [doc.lineAt(from).number, doc.lineAt(to).number];
        rowsOf(from, to, (row) => {
          row.level = Number(level[1]);
          const { number } = row.line;
          if (parent === "Document" && number > title) row.free = { first: number === first, last: number === last };
        });
        if (name.startsWith("Setext")) return;
        rowsOf(from, from, (row) => {
          const mark = row.line.number > title ? node.node.getChild("HeaderMark") : null;
          const space = mark && /^[ \t]+/.exec(row.line.text.slice(mark.to - row.line.from));
          if (mark && space) row.mark = { from: parent === "Document" ? row.line.from : mark.from, to: mark.to + space[0].length };
        });
        return false;
      }
      // A list in a quote, a paragraph over several lines or code hold the signs of their later lines.
      if (!quotes) return false;
    },
    leave(node) {
      if (node.name === "ListItem") entries.pop();
      else if (node.name === "Blockquote") quotes--;
    },
  });
  for (const row of rows.values()) {
    const { line, quotes, mark, runs } = row;
    for (const sign of mark ? [...quotes, mark] : quotes) {
      const count = Number(sign !== mark);
      const run = runs.at(-1);
      if (run && blank(line.text.slice(run.to - line.from, sign.from - line.from))) {
        run.to = sign.to;
        run.quotes += count;
      } else {
        // The spaces before the first `>` belong to the list entry or to nothing, and its line stands there.
        const spaces = count && !run && blank(line.text.slice(0, sign.from - line.from));
        runs.push({ from: spaces ? line.from : sign.from, to: sign.to, quotes: count });
      }
    }
  }
  return [...rows.values()].sort((a, b) => a.line.number - b.line.number);
};

/** What the signs say about a line, or null for a line without any and for a box. */
export const rowAt = (state: EditorState, line: Line): SignRow | null => {
  const tree = ensureSyntaxTree(state, line.to, 50);
  // The bar above the note asks after every key, and the editor knows the boxes already.
  const literal = () => state.field(signField, false)?.literal ?? literalSpans(state.doc);
  return tree && (readRows(state.doc, tree, line.from, line.to, literal)[0] ?? null);
};
/** Whether a line stands in a quote, also one that Markdown counts to it without a sign. The signs of a box are shown. */
export const inQuote = (line: Line, row: SignRow | null): boolean => (row ? row.blocks.length > 0 : line.text.startsWith(">"));

/** In place of the signs. Behind the sign of a list entry and inside a line, it draws the quote's line itself. */
class SignWidget extends HtmlWidget {
  constructor(readonly quotes: number) {
    super();
  }
  override eq(other: SignWidget) {
    return other.quotes === this.quotes;
  }
  override html() {
    return this.quotes ? `<span class="nb-quote-sign" style="--nb-quotes: ${this.quotes}"></span>` : "<span></span>";
  }
}

/** The level of a heading that has room around it, 0 for every other line. */
const freeLevel = (doc: Text, tree: Tree, number: number, title: number): number => {
  if (number <= title || number > doc.lines) return 0;
  const line = doc.line(number);
  const at = line.from + line.text.length - line.text.trimStart().length;
  for (let node = tree.resolveInner(at, 1); node.parent; node = node.parent) {
    const level = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
    if (level) return node.parent.name === "Document" ? Number(level[1]) : 0;
  }
  return 0;
};
/** There are three sizes; the smaller levels share the last one. */
const size = (level: number) => Math.min(level, 3);

/**
 * The room around a heading. An empty line between two blocks is part of the room above, and the single empty line below
 * a heading is drawn as the room below it, so the text stands as near as in Book and nothing moves with the caret.
 */
const room = (doc: Text, tree: Tree, row: SignRow, title: number): { classes: string[]; gap: Line | null } => {
  const { line, free } = row;
  const classes: string[] = [];
  const empty = (number: number) => number >= 1 && number <= doc.lines && blank(doc.line(number).text);
  if (free?.first) {
    const above = line.number - 1;
    // Above the first line stands at most what is under a title (`title-line.ts`).
    classes.push(above ? "nb-heading-above" : "nb-heading-first");
    const beside = freeLevel(doc, tree, above, title);
    const over = empty(above) ? freeLevel(doc, tree, above - 1, title) : 0;
    if (beside) classes.push(`nb-below-${size(beside)}`);
    else if (over) classes.push(`nb-below-${size(over)}`);
    else if (empty(above)) classes.push("nb-below-blank");
  }
  if (!free?.last || line.number === doc.lines) return { classes, gap: null };
  const below = line.number + 1;
  if (empty(below) && below < doc.lines && !empty(below + 1)) return { classes, gap: doc.line(below) };
  return { classes: [...classes, "nb-heading-below"], gap: null };
};

const lineClass = new Map<string, Decoration>();
/** Most lines look the same, so one decoration serves them all. */
const lineDecoration = (classes: string, attributes?: Record<string, string>) => {
  const key = `${classes}|${JSON.stringify(attributes)}`;
  let decoration = lineClass.get(key);
  if (!decoration) {
    decoration = Decoration.line({ class: classes, attributes });
    lineClass.set(key, decoration);
  }
  return decoration;
};

const signDecorations = [0, 1, 2].map((quotes) => Decoration.replace({ widget: new SignWidget(quotes) }));
const signDecoration = (quotes: number) => signDecorations[quotes] ?? Decoration.replace({ widget: new SignWidget(quotes) });

type Signs = {
  hidden: DecorationSet;
  lines: DecorationSet;
  literal: readonly MarkdownSpan[] | undefined;
};

const draw = (state: EditorState, span: MarkdownSpan, literal: () => readonly MarkdownSpan[]) => {
  const { doc } = state;
  const tree = syntaxTree(state);
  const title = titleOf(doc);
  const hidden: Range<Decoration>[] = [];
  const lines: Range<Decoration>[] = [];
  for (const row of readRows(doc, tree, span.from, span.to, literal)) {
    const { line } = row;
    const inner = row.runs.slice(row.runs[0]?.from === line.from ? 1 : 0).reduce((sum, run) => sum + run.quotes, 0);
    // The line at the left of a quote that starts behind a list sign stands on every row of the line, also a wrapped one.
    const behindSign = row.runs[0] && row.runs[0].from > line.from && row.blocks[0]! >= line.from ? row.runs[0].quotes : 0;
    const beside = row.blocks.length - inner + behindSign;
    if (beside > 0) {
      const classes = ["nb-quote-line", ...(row.first ? ["nb-quote-first"] : []), ...(row.last ? ["nb-quote-last"] : [])].join(" ");
      const style = `--nb-quotes: ${beside}${row.steps ? `; --nb-quote-steps: ${row.steps}` : ""}`;
      lines.push(lineDecoration(classes, { role: "blockquote", style }).range(line.from));
    }
    if (row.level) {
      const { classes, gap } = room(doc, tree, row, title);
      const heading = ["nb-heading-line", `nb-heading-line-${size(row.level)}`, ...classes].join(" ");
      // A quote already says what it is, and a line has one role.
      const attributes = row.blocks.length || line.number <= title ? undefined : { role: "heading", "aria-level": `${row.level}` };
      lines.push(lineDecoration(heading, attributes).range(line.from));
      if (gap && gap.from <= span.to) lines.push(lineDecoration(`nb-heading-gap nb-heading-gap-${size(row.level)}`).range(gap.from));
    }
    for (const run of row.runs) hidden.push(signDecoration(run.from === line.from ? 0 : run.quotes).range(run.from, run.to));
  }
  return { hidden, lines };
};

/** From the last line with words above a change to the first one below it: the room around a heading reaches as far. */
const around = (doc: Text, { from, to }: MarkdownSpan): MarkdownSpan => {
  let first = doc.lineAt(Math.min(from, doc.length)).number;
  let last = doc.lineAt(Math.min(to, doc.length)).number;
  do first--;
  while (first > 1 && blank(doc.line(first).text));
  do last++;
  while (last < doc.lines && blank(doc.line(last).text));
  return { from: doc.line(Math.max(1, first)).from, to: doc.line(Math.min(doc.lines, last)).to + 1 };
};

const drawAll = (state: EditorState): Signs => {
  let literal: readonly MarkdownSpan[] | undefined;
  const read = () => (literal ??= literalSpans(state.doc));
  const { hidden, lines } = draw(state, { from: 0, to: state.doc.length }, read);
  return { hidden: Decoration.set(hidden, true), lines: Decoration.set(lines, true), literal };
};

const redraw = (value: Signs, tr: Transaction): Signs => {
  const { state } = tr;
  const spans: MarkdownSpan[] = changedMarkdownBlocks(tr).map((span) => around(state.doc, span));
  tr.changes.iterChangedRanges((_fromA, _toA, from, to) => spans.push(around(state.doc, { from, to })));
  const changed = mergeMarkdownSpans(spans);
  let literal = value.literal?.map(({ from, to }) => ({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(to, 1) }));
  const read = () => (literal ??= [...literalSpans(state.doc)]);
  const drawn = changed.map((span) => draw(state, { from: span.from, to: span.to - 1 }, read));
  const update = (set: DecorationSet, add: Range<Decoration>[]) => {
    const mapped = set.map(tr.changes);
    if (!changed.length) return mapped;
    return mapped.update({
      filterFrom: changed[0]!.from,
      filterTo: Math.min(state.doc.length, changed.at(-1)!.to),
      filter: (from) => !intersectsMarkdownSpans(changed, from, from + 1),
      add,
      sort: true,
    });
  };
  return {
    hidden: update(
      value.hidden,
      drawn.flatMap(({ hidden }) => hidden),
    ),
    lines: update(
      value.lines,
      drawn.flatMap(({ lines }) => lines),
    ),
    literal,
  };
};

const signField = StateField.define<Signs>({
  create: drawAll,
  update(value, tr) {
    if (!treeOrDocChanged(tr)) return value;
    // A `:::` that comes or goes decides about everything below it.
    const all = tr.docChanged && exclusionsChanged(tr) && (!!value.literal?.length || docText(tr.newDoc).includes(":::"));
    return all ? drawAll(tr.state) : redraw(value, tr);
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ lines }) => lines),
    EditorView.decorations.from(field, ({ hidden }) => hidden),
    // A key that goes on in front of signs takes back one letter of them, as in the Markdown view (`inFront`, note-sign-keys.ts).
    EditorView.atomicRanges.of(({ state }) => {
      const { hidden } = state.field(field);
      const { empty, head } = state.selection.main;
      return empty && wordsAt(hidden, head) > head ? Decoration.none : hidden;
    }),
  ],
});

/** Where the words behind the signs at a place begin, or the place itself. */
const wordsAt = (hidden: DecorationSet, at: number): number => {
  let words = at;
  hidden.between(at, at, (from, to) => {
    if (from <= at && at < to) words = to;
  });
  return words;
};
/** The beginning of the signs that end at a place, or null. */
const signsBefore = (hidden: DecorationSet, at: number): number | null => {
  let start: number | null = null;
  hidden.between(at, at, (from, to) => {
    if (to === at && from < at) start = from;
  });
  return start;
};

const SIGNS = /^(?:[ \t]*(?:>|#{1,6}|[-+*]|\d{1,9}[.)]|\[[ xX]\]))+[ \t]*/;
/**
 * Whether a place may lie in hidden signs or, for the end of a selection, right behind them; only then the new state is
 * read while a transaction is still on its way.
 */
const mayStandInSigns = (doc: Text, at: number, orBehind: boolean): boolean => {
  const line = doc.lineAt(at);
  const signs = SIGNS.exec(line.text)?.[0];
  return !!signs && at - line.from < signs.length + Number(orBehind) && /[>#]/.test(signs);
};

const settledRange = (doc: Text, hidden: DecorationSet, range: SelectionRange, pointer: boolean): SelectionRange => {
  if (range.empty) return EditorSelection.cursor(wordsAt(hidden, range.head), 1, range.bidiLevel ?? undefined, range.goalColumn);
  let { from, to } = range;
  if (from === 0 && to === doc.length) return range;
  const make = (from: number, to: number) =>
    range.anchor <= range.head
      ? EditorSelection.range(from, to, range.goalColumn, range.bidiLevel ?? undefined)
      : EditorSelection.range(to, from, range.goalColumn, range.bidiLevel ?? undefined);
  const lines = from === doc.lineAt(from).from;
  const signs = wordsAt(hidden, from) > from;
  const last = doc.lineAt(to);
  // Three quick clicks choose a line with its end. Its words are meant, not the sign of the next line.
  if (pointer && lines && to === last.from && last.number === doc.lineAt(from).number + 1 && (signs || wordsAt(hidden, to) > to))
    return make(wordsAt(hidden, from), Math.max(wordsAt(hidden, from), to - 1));
  // Whole lines go with their signs, and the quote below them keeps its own. Its first letter stands at the same place.
  // Within one line, as with Shift and Home, the words alone are meant.
  if (lines && last.from > from && !(pointer && signs)) {
    if (signsBefore(hidden, to) === last.from) return make(from, last.from);
    if (to === last.from || (signs && to === doc.length)) return make(from, to);
  }
  from = wordsAt(hidden, from);
  to = Math.max(from, wordsAt(hidden, to));
  return make(from, to);
};

const typedSign = StateEffect.define<number>();
/**
 * Where a person has just written or deleted something in front of signs: an empty line with Enter, a part of a sign, whole
 * lines. The caret went on to the words behind them all, but it is meant here. So more signs and more lines go here, and
 * Backspace goes on from here: `> ` in front of `> a` is `> > a`, and Enter twice in front of a heading leaves two empty
 * lines above it.
 * Any other step ends it and goes to the words.
 */
const typedSignField = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    for (const effect of tr.effects) if (effect.is(typedSign)) return effect.value;
    if (at === null || (!tr.docChanged && !tr.selection)) return at;
    // What another person writes carries no selection, and the editor may report the same caret once more.
    if (tr.docChanged ? tr.selection : !tr.newSelection.eq(tr.startState.selection)) return null;
    return tr.changes.mapPos(at, 1);
  },
});
/** The place that the next part of a sign, Enter and Backspace are meant for: mostly the caret. */
export const writingAt = (state: EditorState): number => state.field(typedSignField, false) ?? state.selection.main.head;
const SIGN_PART = /^[>#\s]+$/;

const goOnWithSign = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  const at = writingAt(state);
  if (state.readOnly || from !== to || from !== state.selection.main.head || at === from || !SIGN_PART.test(text)) return false;
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
  return true;
});

/** The caret never stands in the signs, also when another person adds one in front of it. */
const caretBehindSigns = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr;
  const { newDoc: doc, newSelection: selection } = tr;
  if (!selection.ranges.some(({ from, to, empty }) => mayStandInSigns(doc, from, false) || (!empty && mayStandInSigns(doc, to, true))))
    return tr;
  const { hidden } = tr.state.field(signField);
  const pointer = tr.isUserEvent("select.pointer");
  const settled = EditorSelection.create(
    selection.ranges.map((range) => settledRange(doc, hidden, range, pointer)),
    selection.mainIndex,
  );
  if (settled.eq(selection)) return tr;
  const at = selection.main.head;
  const start = doc.lineAt(at).from;
  const typed =
    (tr.isUserEvent("input") || tr.isUserEvent("delete")) &&
    selection.ranges.length === 1 &&
    (at === start || SIGN_PART.test(doc.sliceString(start, at)));
  return [tr, { selection: settled, effects: typed ? typedSign.of(at) : [], sequential: true }];
});

/** Whether whole lines down to hidden signs are chosen, so that what is written in their place stands in front of the signs. */
const endsAtSigns = ({ doc, readOnly, selection }: EditorState, hidden: DecorationSet) => {
  const { from, to } = selection.main;
  return !readOnly && selection.ranges.length === 1 && doc.lineAt(from).to < to && wordsAt(hidden, to) > to;
};
const composeAbove = StateEffect.define<number | null>();
/** The end of the line that an input method has for itself while it writes in front of hidden signs. */
const composeAboveField = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    for (const effect of tr.effects) if (effect.is(composeAbove)) return effect.value;
    return at === null ? null : tr.changes.mapPos(at, 1);
  },
});
/**
 * An input method writes into the page on its own, also in place of whole lines above a quote. So the lines go before it
 * begins, and its word has a line of its own until it is written. CodeMirror takes chosen lines away at the same event, in
 * an observer that runs behind this one, and would leave the caret behind the signs.
 */
const composeOverLines = EditorView.domEventObservers({
  compositionstart(_event, view) {
    const { state } = view;
    if (view.compositionStarted || !endsAtSigns(state, state.field(signField).hidden)) return;
    const { from, to } = state.selection.main;
    view.dispatch({
      changes: { from, to, insert: state.lineBreak },
      selection: { anchor: from },
      effects: composeAbove.of(from),
      userEvent: "input.type.compose",
    });
  },
  compositionend(_event, view) {
    // CodeMirror reads the last word of the input method first.
    setTimeout(() => {
      const end = view.dom.isConnected && !view.compositionStarted ? view.state.field(composeAboveField) : null;
      if (end === null) return;
      const changes = view.state.sliceDoc(end, end + 1) === "\n" ? { from: end, to: end + 1 } : [];
      view.dispatch({ changes, effects: composeAbove.of(null), userEvent: "input.type.compose" });
    });
  },
});
/**
 * A letter in place of whole lines above a quote. The browser would join the lines itself and lose what is drawn for the
 * signs, and CodeMirror puts that right only when no more than 50 ms have passed.
 */
const typeOverLines = EditorView.domEventHandlers({
  beforeinput(event, view) {
    const { state } = view;
    const { data: text } = event;
    const { from, to } = state.selection.main;
    if (event.inputType !== "insertText" || !text || view.composing || !endsAtSigns(state, state.field(signField).hidden)) return false;
    const insert = () => state.update(state.replaceSelection(text), { userEvent: "input.type", scrollIntoView: true });
    if (!state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert))) view.dispatch(insert());
    return true;
  },
});

/**
 * The signs are no step of their own: from the first letter of a line, one step back leads over them to the end of the line
 * above, and a selection that ends in front of them goes on behind the first letter.
 */
const stepOver = (key: "left" | "right", by: "moveByChar" | "moveByGroup", extend: boolean): Command =>
  pastDrawnBlocks((view) => {
    const { state } = view;
    const range = state.selection.main;
    if (state.selection.ranges.length > 1 || (!extend && !range.empty)) return false;
    const { hidden } = state.field(signField);
    let head: number;
    if ((view.textDirectionAt(range.head) === Direction.LTR) === (key === "left")) {
      const signs = signsBefore(hidden, range.head);
      if (signs === null) return false;
      const line = state.doc.lineAt(signs);
      const start = EditorSelection.cursor(signs);
      head = signs > line.from || by === "moveByGroup" ? view[by](start, false).head : line.number > 1 ? line.from - 1 : range.head;
    } else {
      const words = wordsAt(hidden, range.head);
      if (words === range.head) return false;
      head = view[by](EditorSelection.cursor(words), true).head;
    }
    view.dispatch(
      state.update({
        selection: extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head),
        scrollIntoView: true,
        userEvent: "select",
      }),
    );
    return true;
  }, extend);
const stepKeys = (["left", "right"] as const).flatMap((key) => {
  const arrow = key === "left" ? "ArrowLeft" : "ArrowRight";
  const letter = { run: stepOver(key, "moveByChar", false), shift: stepOver(key, "moveByChar", true) };
  return [
    { key: arrow, ...letter },
    { mac: key === "left" ? "Ctrl-b" : "Ctrl-f", ...letter },
    { key: `Mod-${arrow}`, mac: `Alt-${arrow}`, run: stepOver(key, "moveByGroup", false), shift: stepOver(key, "moveByGroup", true) },
  ];
});

/** Draws quotes and headings without their signs. The title keeps its own way (`title-line.ts`). */
export const noteSigns = (): Extension => [
  signField,
  typedSignField,
  composeAboveField,
  caretBehindSigns,
  goOnWithSign,
  composeOverLines,
  typeOverLines,
  Prec.high(keymap.of(stepKeys)),
];

/** Whether `noteSigns` draws the heading at a place, and not `markupExtension`. */
export const drawsHeadingSign = (state: EditorState, from: number): boolean => state.doc.lineAt(from).number > titleOf(state.doc);
