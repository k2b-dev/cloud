import { startCompletion } from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { type ChangeSet, type ChangeSpec, EditorSelection, type EditorState, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  buildDataBlockTemplate,
  dataBlockRefSelection,
  inCode,
  listIndentAvailability,
  listKindAt,
  MARK_REGEX,
  TAG_REGEX,
} from "@k2b/editor/markdown";
import type { SyntaxNode, Tree } from "@lezer/common";
import { notebookExcludedRanges } from "../../../../lib/drawn-parts";
import { whileUnsent } from "../../../lib/unsent-words";
import { notebookWorkspaceMessages } from "../../messages";
import { openNoteLinkPrompt } from "../search/openNoteSearchPrompt";
import { requestWebLink } from "./web-link";

/**
 * Editor-level actions used by the toolbar AND the slash-command palette.
 *
 * Pure DOM-aware operations on a `EditorView` — no SolidJS state. Some
 * actions open prompts (`openNoteLinkPrompt`) which are
 * async; the editor stays non-modal while a prompt is open, so callers
 * use the live selection mapped through intervening document changes.
 */

// ==========================
// Inline marks
// ==========================

export type InlineMark = "bold" | "italic" | "strikethrough" | "highlight" | "code";

const inlineMarks = {
  bold: { node: "StrongEmphasis", delimiter: "**" },
  italic: { node: "Emphasis", delimiter: "*" },
  strikethrough: { node: "Strikethrough", delimiter: "~~" },
  highlight: { node: "Highlight", delimiter: "==" },
  code: { node: "InlineCode", delimiter: "`" },
};

/** Same parse budget as the list commands; a range that cannot be parsed in time is left alone. */
const PARSE_BUDGET_MS = 50;
const parsedTree = (state: EditorState, pos: number) => ensureSyntaxTree(state, state.doc.lineAt(pos).to, PARSE_BUDGET_MS);
const delimiterMarks = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark"]);

/** True when `pos` sits inside a `#tag` or right before its `#`, where a mark would break the tag. */
const breaksTag = (state: EditorState, pos: number, opening: boolean) => {
  const line = state.doc.lineAt(pos);
  for (const match of line.text.matchAll(TAG_REGEX)) {
    const start = line.from + match.index + match[1]!.length;
    const end = start + 1 + match[2]!.length;
    if ((opening ? start <= pos : start < pos) && pos < end) return true;
  }
  return false;
};

const trimmedRange = (state: EditorState) => {
  const selection = state.selection.main;
  const selected = state.sliceDoc(selection.from, selection.to);
  const from = selection.from + selected.length - selected.trimStart().length;
  return { from, to: from + selected.trim().length };
};

const highlightCodeOverlap = (tree: Tree, from: number, to: number) => {
  let blocked = false;
  tree.iterate({
    from,
    to,
    enter(node) {
      if (["InlineCode", "FencedCode", "CodeBlock", "URL"].includes(node.name) && node.from < to && node.to > from) blocked = true;
    },
  });
  return blocked;
};
const highlightBlocked = (state: EditorState, tree: Tree, from: number, to: number) =>
  highlightCodeOverlap(tree, from, to) || breaksTag(state, from, true) || breaksTag(state, to, false);

const markSpans = (state: EditorState, tree: Tree, mark: InlineMark, from: number, to: number) => {
  const found: { from: number; to: number; opening: { from: number; to: number }; closing: { from: number; to: number } }[] = [];
  if (mark === "highlight") {
    for (let number = state.doc.lineAt(from).number; number <= state.doc.lineAt(to).number; number++) {
      const line = state.doc.line(number);
      for (const match of line.text.matchAll(MARK_REGEX)) {
        const start = line.from + match.index;
        const end = start + match[0].length;
        if (
          start <= to &&
          end >= from &&
          !highlightCodeOverlap(tree, start, start + 2) &&
          !highlightCodeOverlap(tree, end - 2, end) &&
          !breaksTag(state, start, true) &&
          !breaksTag(state, end, false)
        )
          found.push({ from: start, to: end, opening: { from: start, to: start + 2 }, closing: { from: end - 2, to: end } });
      }
    }
  } else {
    tree.iterate({
      from,
      to,
      enter: ({ name, node }) => {
        if (name === inlineMarks[mark].node && node.firstChild && node.lastChild)
          found.push({ from: node.from, to: node.to, opening: node.firstChild, closing: node.lastChild });
      },
    });
  }
  return found;
};

const containingMark = (state: EditorState, tree: Tree, mark: InlineMark, from: number, to: number) =>
  markSpans(state, tree, mark, from, to).findLast((span) => span.opening.to <= from && to <= span.closing.from);

const headingNodeAt = (state: EditorState, tree: Tree) => {
  const line = state.doc.lineAt(state.selection.main.head);
  let heading: SyntaxNode | undefined;
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (/^(?:ATXHeading[1-6]|SetextHeading[12])$/.test(node.name)) heading = node.node;
    },
  });
  return heading;
};
const headingAt = (state: EditorState, tree: Tree) => Number(headingNodeAt(state, tree)?.name.at(-1) ?? 0);

/** Whether the caret stands in a block of code, its fences included. */
const inCodeBlock = (state: EditorState, tree: Tree) => {
  for (const side of [-1, 1] as const)
    for (let node: SyntaxNode | null = tree.resolveInner(state.selection.main.head, side); node; node = node.parent)
      if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  return false;
};

/** The lines a quote is set on or taken from: a selection that ends at the start of a line leaves that line out. */
const quotedLines = (state: EditorState) => {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const end = to > from && last.from === to ? last.number - 1 : last.number;
  return Array.from({ length: end - first.number + 1 }, (_, i) => state.doc.line(first.number + i));
};

export type CaretFormat = ReturnType<typeof caretFormat>;

/** Lets a signal skip updates while the caret moves within the same formats. */
export const sameCaretFormat = (a: CaretFormat, b: CaretFormat) =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.strikethrough === b.strikethrough &&
  a.highlight === b.highlight &&
  a.code === b.code &&
  a.quote === b.quote &&
  a.codeBlock === b.codeBlock &&
  a.list === b.list &&
  a.heading === b.heading &&
  a.indent === b.indent &&
  a.outdent === b.outdent;

/**
 * Formats at the selection. A mark counts when its toggle would remove it; list is the kind shared by every
 * selected line. The list toggle only turns top-level items without children back into text.
 */
export const caretFormat = (state: EditorState) => {
  const inactive = {
    bold: false,
    italic: false,
    strikethrough: false,
    highlight: false,
    code: false,
    quote: false,
    codeBlock: false,
    list: null,
    heading: 0,
    indent: false,
    outdent: false,
  };
  const { from, to } = trimmedRange(state);
  const tree = parsedTree(state, Math.max(to, ...state.selection.ranges.map((range) => range.to)));
  if (!tree) return inactive;
  const pressed = (mark: InlineMark) => (state.selection.main.empty || from < to) && !!containingMark(state, tree, mark, from, to);
  return {
    bold: pressed("bold"),
    italic: pressed("italic"),
    strikethrough: pressed("strikethrough"),
    highlight: pressed("highlight"),
    code: pressed("code"),
    quote: quotedLines(state).every((line) => line.text.startsWith(">")),
    codeBlock: inCodeBlock(state, tree),
    list: listKindAt(state),
    heading: headingAt(state, tree),
    ...listIndentAvailability(state),
  };
};

/**
 * Toggle an inline Markdown mark on the selection, or on the word at the
 * caret. Whitespace at the selection edges stays outside the mark.
 *
 * - Inside a span of the same kind (also `_x_` or `__x__`), the span's marks
 *   are removed. A selection strictly inside the span's text is split out of
 *   it instead, so only the selected part loses the mark. A caret on the
 *   span's marks next to a word formats that word instead.
 * - Otherwise the mark wraps the range and absorbs same-kind spans it
 *   overlaps or touches.
 *
 * Highlight uses the same single-line `==text==` syntax as the preview.
 * Every inserted mark must parse as Markdown markup (or match MARK_REGEX); otherwise nothing
 * changes. This covers code, link targets, ranges that cross blocks or other
 * spans, and runs that CommonMark cannot close. The command also does
 * nothing inside a `#tag` or before the syntax tree covers the range. Only
 * the marks change, in one transaction that is its own undo step, so a
 * peer's concurrent edit inside the text survives.
 */
export const toggleInlineMark = (view: EditorView, mark: InlineMark): void => {
  const { state } = view;
  const selection = state.selection.main;
  let { from, to } = trimmedRange(state);
  if (!selection.empty && from === to) return;
  const tree = parsedTree(state, to);
  if (!tree || (mark === "highlight" && state.doc.lineAt(from).number !== state.doc.lineAt(to).number)) return;
  const { node: nodeType, delimiter } = inlineMarks[mark];
  const spans = (from: number, to: number) => markSpans(state, tree, mark, from, to);
  const edits: ChangeSpec[] = [];
  const inserts: { at: number; text: string }[] = [];
  const removeMarks = ({ opening, closing }: { opening: { from: number; to: number }; closing: { from: number; to: number } }) => {
    edits.push({ from: opening.from, to: opening.to }, { from: closing.from, to: closing.to });
  };
  const insert = (at: number, text: string) => {
    edits.push({ from: at, insert: text });
    inserts.push({ at, text });
  };

  /** Dispatch unless an inserted delimiter stays literal text, or a wrap does not produce a span. */
  const apply = (selectionAfter: (changes: ChangeSet) => SelectionRange, wrapped?: { from: number; to: number }) => {
    const changes = state.changes(edits);
    if (inserts.length > 0) {
      const next = state.update({ changes }).state;
      const placed = inserts.map(({ at, text }) => ({ from: changes.mapPos(at, -1), to: changes.mapPos(at, -1) + text.length }));
      const nextTree = parsedTree(next, Math.max(...placed.map((range) => range.to)));
      if (!nextTree) return;
      const marks: { from: number; to: number }[] = [];
      const nodes: { from: number; to: number }[] = [];
      if (mark === "highlight") {
        for (const span of markSpans(
          next,
          nextTree,
          mark,
          Math.min(...placed.map((range) => range.from)),
          Math.max(...placed.map((range) => range.to)),
        )) {
          marks.push(span.opening, span.closing);
          nodes.push(span);
        }
      }
      nextTree.iterate({
        from: Math.min(...placed.map((range) => range.from)),
        to: Math.max(...placed.map((range) => range.to)),
        enter: (node) => {
          if (delimiterMarks.has(node.name)) marks.push({ from: node.from, to: node.to });
          if (node.name === nodeType) nodes.push({ from: node.from, to: node.to });
        },
      });
      const isMarkup = (pos: number) => marks.some((range) => range.from <= pos && pos < range.to);
      for (const range of placed) {
        for (let pos = range.from; pos < range.to; pos++) if (!isMarkup(pos)) return;
      }
      if (wrapped) {
        const a = changes.mapPos(wrapped.from, -1);
        const b = changes.mapPos(wrapped.to, 1);
        const span = nodes.some((node) =>
          mark === "highlight"
            ? node.from === a && node.to === b
            : a <= node.from && node.to <= b && node.from <= a + delimiter.length && node.to >= b - delimiter.length,
        );
        if (!span) return;
      }
    }
    view.dispatch({ changes, selection: selectionAfter(changes), annotations: isolateHistory.of("full") });
    view.focus();
  };
  const mapSelection = (changes: ChangeSet) =>
    EditorSelection.range(changes.mapPos(selection.anchor, 1), changes.mapPos(selection.head, 1));

  // Spans are visited outside in, so the last containing one is the innermost.
  const containing = spans(from, to).findLast((span) => span.from <= from && to <= span.to);
  const word = selection.empty ? state.wordAt(selection.head) : null;
  if (containing) {
    const { opening, closing } = containing;
    if (!selection.empty && (from > opening.to || to < closing.from)) {
      // Split the selected text out of the span; an empty side drops its mark.
      const text = state.sliceDoc(opening.from, opening.to);
      const before = state.sliceDoc(opening.to, Math.max(opening.to, from)).trimEnd();
      const after = state.sliceDoc(Math.min(to, closing.from), closing.from);
      if (before) insert(opening.to + before.length, text);
      else edits.push({ from: opening.from, to: opening.to });
      if (after.trim()) insert(closing.from - after.trimStart().length, text);
      else edits.push({ from: closing.from, to: closing.to });
      const forward = selection.anchor <= selection.head;
      return apply((changes) => {
        const start = changes.mapPos(from, 1);
        const end = changes.mapPos(to, -1);
        return forward ? EditorSelection.range(start, end) : EditorSelection.range(end, start);
      });
    }
    const caretOnMarksNextToWord = word && (from < opening.to || to > closing.from);
    if (!caretOnMarksNextToWord) {
      removeMarks(containing);
      return apply(mapSelection);
    }
  }

  if (selection.empty) {
    if (!word) return;
    ({ from, to } = word);
  }
  for (const node of spans(from, to)) {
    removeMarks(node);
    from = Math.min(from, node.from);
    to = Math.max(to, node.to);
  }
  if (breaksTag(state, from, true) || breaksTag(state, to, false)) return;
  if (mark === "highlight" && highlightBlocked(state, tree, from, to)) return;
  insert(from, delimiter);
  insert(to, delimiter);
  apply(
    (changes) => {
      const start = changes.mapPos(from, -1) + delimiter.length;
      const end = changes.mapPos(to, 1) - delimiter.length;
      if (selection.empty) return EditorSelection.cursor(Math.max(start, Math.min(end, changes.mapPos(selection.head, 1))));
      return selection.anchor <= selection.head ? EditorSelection.range(start, end) : EditorSelection.range(end, start);
    },
    { from, to },
  );
};

// ==========================
// Headings
// ==========================

type HeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Make the caret's line a heading of `level`, or normal text for 0. The `#` marks go after quote and list markers,
 * so the line stays in its quote or list, and the caret stays in the text. Code and data blocks stay unchanged.
 */
export const setHeadingLevel = (view: EditorView, level: HeadingLevel): void => {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const tree = parsedTree(state, line.to);
  if (!tree) return;
  const node = headingNodeAt(state, tree);
  const setext = node?.name.startsWith("SetextHeading") ? node : undefined;
  const content = setext ? state.doc.lineAt(setext.from) : line;
  const underline = setext?.getChild("HeaderMark");
  if (setext && (!underline || state.doc.lineAt(underline.from).number !== content.number + 1)) return;
  const leading = /^[ \t]*(?:(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)[ \t]*)*/.exec(content.text)![0];
  if (/(?:[-+*]|\d{1,9}[.)])[ \t]+$/.test(leading) && /^\[[ xX]\](?:[ \t]+|$)/.test(content.text.slice(leading.length))) return;
  const from = content.from + leading.length;
  if (inCode(tree, from) || notebookExcludedRanges(state.doc.toString()).some((span) => from >= span.from && from < span.to)) return;
  const heading = /^(#{1,6})(?:[ \t]+|$)/.exec(content.text.slice(leading.length));
  const prefix = level ? `${"#".repeat(level)} ` : "";
  const changes = state.changes(
    underline
      ? level
        ? [
            { from, insert: prefix },
            { from: content.to, to: state.doc.lineAt(underline.to).to },
          ]
        : { from: underline.from, to: state.doc.lineAt(underline.to).to }
      : { from, to: from + (heading?.[0].length ?? 0), insert: prefix },
  );
  let selection = state.selection.map(changes, 1);
  if (setext && state.selection.main.empty && state.selection.main.head > content.to)
    selection = selection.replaceRange(EditorSelection.cursor(changes.mapPos(content.to, 1)));
  view.dispatch({ changes, selection, annotations: isolateHistory.of("full") });
  view.focus();
};

/** The heading shortcuts: the line's own level again turns it back into normal text. */
export const toggleHeadingLevel = (view: EditorView, level: HeadingLevel): void => {
  const tree = parsedTree(view.state, view.state.selection.main.head);
  if (tree) setHeadingLevel(view, headingAt(view.state, tree) === level ? 0 : level);
};

/**
 * Insert plain text AT the current caret and place the caret right after
 * the inserted text. Use this from slash commands where the line is empty
 * (the `/<name>` was just stripped by the apply handler) and the caret
 * must end up *past* the new content — CM's default cursor mapping leaves
 * the caret BEFORE an at-cursor insertion.
 */
export const insertAtCursor = (view: EditorView, text: string): void => {
  const { from } = view.state.selection.main;
  view.dispatch({
    changes: { from, insert: text },
    selection: { anchor: from + text.length },
  });
  view.focus();
};

/** A line of tags and nothing else. */
const TAG_LINE = /^\s*#[a-zA-Z][\w/-]*(?:\s+#[a-zA-Z][\w/-]*)*\s*$/;

/**
 * Start a tag at the end of the note and open the list of tags: on its last line when that line holds only tags, else
 * as a paragraph of its own. Where the note already ends with a bare `#`, the list opens there again.
 */
export const startTagAtEnd = (view: EditorView): void => {
  const { state } = view;
  if (state.readOnly) return;
  let line = state.doc.lineAt(state.doc.length);
  while (line.number > 1 && !line.text.trim()) line = state.doc.line(line.number - 1);
  const text = line.text.trimEnd();
  const from = line.from + text.length;
  const started = /(?:^|\s)#$/.test(text);
  const insert = started ? "" : !text ? "#" : TAG_LINE.test(text) ? " #" : "\n\n#";
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
  });
  view.focus();
  // After the insertion has settled, so the completion sees the `#`.
  queueMicrotask(() => startCompletion(view));
};

// ==========================
// Block insertion
// ==========================

/**
 * Insert a fenced code block at the current line and place the cursor on
 * the empty line between the fences, ready for typing.
 */
export const insertCodeBlock = (
  view: EditorView,
  options?: {
    /** Language tag appended to the opening fence (e.g. `javascript`,
     *  `python`, `mermaid`, `math`). Omit for an untagged fence. */
    language?: string;
    /** Pre-filled body content. If provided, the cursor lands at
     *  the END of the body (so the user can extend it). If absent,
     *  the body is empty and the cursor lands on the empty line
     *  between the fences. */
    body?: string;
  },
): void => {
  const language = options?.language ?? "";
  const body = options?.body ?? "";
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const separator = line.text.trim() ? "\n\n" : "";
  const opening = `\`\`\`${language}\n`;
  const closing = "\n```";
  // Body sits between opening and closing fence. When body is
  // non-empty we add it verbatim; when empty we leave a single
  // empty line for the user to fill in.
  const insert = `${separator}${opening}${body}${closing}\n`;
  // Caret position: end of body when body is pre-filled (so the
  // user can keep typing the snippet); otherwise the empty line
  // between the fences (the "blank canvas" UX).
  const caretOffset = separator.length + opening.length + body.length;
  view.dispatch({
    changes: { from: line.to, insert },
    selection: { anchor: line.to + caretOffset },
  });
  view.focus();
};

/**
 * Insert a `:::<type>` callout / info block and place the cursor on the
 * empty line between the markers.
 */
export const insertCallout = (view: EditorView, type: string): void => {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const separator = line.text.trim() ? "\n\n" : "";
  const opening = `:::${type}\n`;
  const closing = "\n:::";
  const insert = `${separator}${opening}${closing}\n`;
  view.dispatch({
    changes: { from: line.to, insert },
    selection: { anchor: line.to + separator.length + opening.length },
  });
  view.focus();
};

/**
 * Insert a referenceable data block. The `@ref` handle is selected
 * after insertion so the user can give it a descriptive name.
 */
export const insertDataBlock = (view: EditorView): void => {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const separator = line.text.trim() ? "\n\n" : "";
  const block = buildDataBlockTemplate();
  const insert = `${separator}${block}\n`;
  const insertStart = line.to;
  const blockStart = insertStart + separator.length;

  view.dispatch({
    changes: { from: insertStart, insert },
    selection: dataBlockRefSelection(blockStart),
  });
  view.focus();
};

// ==========================
// Tables
// ==========================

/** Build a markdown table skeleton with placeholder headers. */
const buildTable = (rows: number, cols: number, locale?: string): string => {
  const t = notebookWorkspaceMessages.resolve(locale ? [locale] : []).t;
  const header = `| ${Array.from({ length: cols }, (_, i) => t.tableHeader({ index: i + 1 })).join(" | ")} |`;
  const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const body = Array.from({ length: rows }, () => `| ${Array.from({ length: cols }, () => "   ").join(" | ")} |`).join("\n");
  return `${header}\n${sep}\n${body}`;
};

/** Insert a sized table and select its first header placeholder. All interactive sizing uses the shared picker. */
export const insertTable = async (view: EditorView, dimensions: { rows: number; cols: number }, locale?: string): Promise<void> => {
  // Permissions can change while the shared picker is open.
  if (view.state.readOnly) return;
  const resolvedLocale = locale ?? (typeof document === "undefined" ? "en" : document.documentElement.lang);
  const t = notebookWorkspaceMessages.resolve([resolvedLocale]).t;
  const rows = Math.max(1, Math.min(50, Math.floor(dimensions.rows)));
  const cols = Math.max(1, Math.min(20, Math.floor(dimensions.cols)));

  const block = buildTable(rows, cols, resolvedLocale);
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const separator = line.text.trim() ? "\n\n" : "";
  const insert = `${separator}${block}\n`;
  const insertStart = line.to;
  const header1 = t.tableHeader({ index: 1 });
  const header1Offset = insert.indexOf(header1);

  view.dispatch({
    changes: { from: insertStart, insert },
    selection:
      header1Offset >= 0
        ? {
            anchor: insertStart + header1Offset,
            head: insertStart + header1Offset + header1.length,
          }
        : { anchor: insertStart + insert.length },
  });
  view.focus();
};

// ==========================
// Links
// ==========================

// CodeMirror maps the selection through edits from peers while either picker is open.
function writeLink(view: EditorView, title: string, url: string) {
  if (!view.dom.isConnected || view.state.readOnly) return;
  const { from, to } = view.state.selection.main;
  const text = (view.state.sliceDoc(from, to) || title).replace(/[\\[\]]/g, "\\$&");
  const space = to === view.state.doc.length || /\w/u.test(view.state.sliceDoc(to, to + 1)) ? " " : "";
  const insert = `[${text}](${url})${space}`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, annotations: isolateHistory.of("full") });
}

export const insertLink = async (view: EditorView, locale?: string): Promise<void> => {
  const url = await whileUnsent(requestWebLink(locale));
  if (url) writeLink(view, url, url);
  if (view.dom.isConnected) view.focus();
};

export const insertNoteLink = async (view: EditorView, notebookId: string, locale?: string): Promise<void> => {
  const picked = await whileUnsent(openNoteLinkPrompt(notebookId, locale));
  if (picked) writeLink(view, picked.title, `note://${picked.id}`);
  if (view.dom.isConnected) view.focus();
};

/** Toggle one Markdown quote level over whole lines, keeping the direction of the selection. */
export function toggleQuote(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return;
  const lines = quotedLines(state);
  const remove = lines.every((line) => line.text.startsWith(">"));
  const changes = state.changes(
    lines.map((line) =>
      remove ? { from: line.from, to: line.from + (line.text.startsWith("> ") ? 2 : 1) } : { from: line.from, insert: "> " },
    ),
  );
  view.dispatch({ changes, selection: state.selection.map(changes, 1), annotations: isolateHistory.of("full") });
}
