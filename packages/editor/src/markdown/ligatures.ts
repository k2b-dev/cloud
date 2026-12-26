/**
 * Display ligatures for the rich editor: `->` shows as `→`, `!=` as `≠` and
 * so on (see `lib/ligatures.ts`). The document text never changes. A
 * sequence shows its typed characters again while the selection touches it,
 * the same way hidden Markdown marks reappear.
 *
 * Only visible ranges are scanned. The Markdown syntax tree decides what is
 * prose; code, HTML, URLs, links, marks and table rules are skipped. Notebook
 * syntax that the tree does not model (math, data, query and TOC blocks, YAML
 * front matter) is read from the whole text, and only when a visible
 * candidate needs it. An edit that cannot change it moves it along.
 */
import { syntaxTree } from "@codemirror/language";
import { type Text as DocText, type EditorSelection, type Extension, Prec, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { lineEdit } from "@k2b/ui/text-editor/model";
import {
  holdsDecorations,
  markdownEditorFocused,
  pointerSelectionHeld,
  refreshesMarkdownDecorations,
  revealedSelection,
} from "./_lib/cursor-zone-field";
import type { MarkdownRangeOptions } from "./_lib/list-structure";
import { blockMathPattern, hasMathMarker, inlineMathPattern, mathMarkers } from "./_lib/math-syntax";
import { findLigatures, frontMatterLength, type LigatureMatch } from "./lib/ligatures";

type Span = { from: number; to: number; math?: boolean };

/** Syntax-tree nodes whose text is never prose. Children are not visited. */
const EXCLUDED_NODES = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "URL",
  "Autolink",
  "Link",
  "Image",
  "LinkReference",
  "Escape",
  "HorizontalRule",
  "TableDelimiter",
  "HeaderMark",
  "QuoteMark",
  "ListMark",
  "EmphasisMark",
  "StrikethroughMark",
  "TaskMarker",
]);

const overlaps = (spans: readonly Span[], from: number, to: number): boolean => spans.some((span) => from < span.to && to > span.from);

/** Math, data, query and TOC blocks and front matter: whole-document syntax, cached per document version. */
const notebookSyntax = (doc: DocText, options: MarkdownRangeOptions, cache: WeakMap<DocText, Span[]>): Span[] => {
  const cached = cache.get(doc);
  if (cached) return cached;
  const markdown = doc.toString();
  const spans: Span[] = [];
  const frontMatter = frontMatterLength(markdown);
  if (frontMatter) spans.push({ from: 0, to: frontMatter });
  if (hasMathMarker(markdown)) {
    for (const pattern of [blockMathPattern(), inlineMathPattern()]) {
      for (const match of markdown.matchAll(pattern)) spans.push({ from: match.index, to: match.index + match[0].length, math: true });
    }
  }
  spans.push(...(options.excludedRanges?.(markdown) ?? []));
  cache.set(doc, spans);
  return spans;
};

/** Carries the spans over to the new text when an edit of words only moves them and leaves the marks of every formula. */
const followNotebookSyntax = ({ changes, startState, state }: ViewUpdate, cache: WeakMap<DocText, Span[]>): void => {
  const spans = cache.get(startState.doc);
  const edit = spans && lineEdit(changes, startState.doc, state.doc);
  if (!edit || mathMarkers(edit.line.text) !== mathMarkers(startState.doc.lineAt(edit.line.from).text)) return;
  cache.set(
    state.doc,
    // Words right beside a formula stay outside of it; words at the end of an open block belong to it.
    spans.map(({ from, to, math }) => ({ from: changes.mapPos(from, math ? 1 : -1), to: changes.mapPos(to, math ? -1 : 1), math })),
  );
};

/** Ligature candidates in the visible prose. */
const findVisibleLigatures = (view: EditorView, options: MarkdownRangeOptions, cache: WeakMap<DocText, Span[]>): LigatureMatch[] => {
  const { state } = view;
  const matches: LigatureMatch[] = [];
  for (const visible of view.visibleRanges) {
    const excluded: Span[] = [];
    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter: (node) => {
        if (!EXCLUDED_NODES.has(node.name)) return;
        excluded.push({ from: node.from, to: node.to });
        return false;
      },
    });
    for (let position = visible.from; position <= visible.to; ) {
      const line = state.doc.lineAt(position);
      const from = Math.max(line.from, visible.from) - line.from;
      const to = Math.min(line.to, visible.to) - line.from;
      for (const match of findLigatures(line.text, from, to)) {
        const found = { ...match, from: match.from + line.from, to: match.to + line.from };
        if (!overlaps(excluded, found.from, found.to)) matches.push(found);
      }
      position = line.to + 1;
    }
  }
  if (matches.length === 0) return matches;
  const notebook = notebookSyntax(state.doc, options, cache);
  return matches.filter((match) => !overlaps(notebook, match.from, match.to));
};

/** Same rule as hidden Markdown marks: a selection that touches the sequence reveals it. */
const touched = (selection: EditorSelection | null, match: LigatureMatch): boolean =>
  selection?.ranges.some((range) => range.from <= match.to && range.to >= match.from) ?? false;

const touchedKey = (selection: EditorSelection | null, matches: readonly LigatureMatch[]): string =>
  matches.flatMap((match, index) => (touched(selection, match) ? [index] : [])).join(",");

class LigatureWidget extends WidgetType {
  constructor(private readonly symbol: string) {
    super();
  }

  override eq(other: WidgetType) {
    return other instanceof LigatureWidget && other.symbol === this.symbol;
  }

  override toDOM() {
    const span = document.createElement("span");
    span.className = "cm-ligature";
    span.textContent = this.symbol;
    return span;
  }

  /** Let the editor place the cursor on click, which then reveals the typed characters. */
  override ignoreEvent() {
    return false;
  }
}

const widgets = new Map<string, Decoration>();
const ligatureDecoration = (symbol: string): Decoration => {
  let decoration = widgets.get(symbol);
  if (!decoration) {
    decoration = Decoration.replace({ widget: new LigatureWidget(symbol) });
    widgets.set(symbol, decoration);
  }
  return decoration;
};

const decorate = (selection: EditorSelection | null, matches: readonly LigatureMatch[]): DecorationSet => {
  const ranges: Range<Decoration>[] = [];
  for (const match of matches) {
    if (!touched(selection, match)) ranges.push(ligatureDecoration(match.symbol).range(match.from, match.to));
  }
  return Decoration.set(ranges, true);
};

/** Highest precedence: only marks of lower precedence, such as syntax highlighting, wrap a replaced widget, so the symbol keeps heading and emphasis styling. */
export const ligaturesExtension = (options: MarkdownRangeOptions = {}): Extension => {
  const cache = new WeakMap<DocText, Span[]>();
  return [
    markdownEditorFocused,
    Prec.highest(
      ViewPlugin.fromClass(
        class {
          matches: LigatureMatch[];
          selection: EditorSelection | null;
          key: string;
          decorations: DecorationSet;

          constructor(view: EditorView) {
            this.matches = findVisibleLigatures(view, options, cache);
            this.selection = revealedSelection(view.state);
            this.key = touchedKey(this.selection, this.matches);
            this.decorations = decorate(this.selection, this.matches);
          }

          update(update: ViewUpdate) {
            if (update.docChanged) followNotebookSyntax(update, cache);
            const refresh = update.transactions.some(refreshesMarkdownDecorations);
            // While the button is down only pointer selections wait for the release; scrolling and edits keep the press-time selection.
            const held =
              update.state.field(pointerSelectionHeld, false) === true &&
              !refresh &&
              update.transactions.every((tr) => !tr.selection || holdsDecorations(tr));
            if (held) {
              if (update.docChanged) this.selection = this.selection?.map(update.changes) ?? null;
            } else {
              this.selection = revealedSelection(update.state);
            }
            const rescan =
              update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state) || refresh;
            if (rescan) this.matches = findVisibleLigatures(update.view, options, cache);
            else if (!update.selectionSet || update.transactions.every(holdsDecorations)) return;
            const key = touchedKey(this.selection, this.matches);
            if (!rescan && key === this.key) return;
            this.key = key;
            this.decorations = decorate(this.selection, this.matches);
          }
        },
        { decorations: (plugin) => plugin.decorations },
      ),
    ),
  ];
};

const LIGATURE_SKIP = "code, pre, a, time, .katex, .md-formula-ok, .md-formula-error";

/**
 * Applies the same display ligatures to prose inside a rendered widget (notice
 * cards, table previews), so they match the editor text and the Book.
 */
export const applyLigatures = (root: HTMLElement): void => {
  const textNodes = (node: Node): ChildNode[] =>
    Array.from(node.childNodes).flatMap((child) =>
      child.nodeType !== child.TEXT_NODE ? textNodes(child) : child.parentElement?.closest(LIGATURE_SKIP) ? [] : [child],
    );
  for (const node of textNodes(root)) {
    const text = node.textContent ?? "";
    const matches = findLigatures(text);
    if (matches.length === 0) continue;
    const parts: Array<string | HTMLElement> = [];
    let last = 0;
    for (const match of matches) {
      const span = root.ownerDocument.createElement("span");
      span.className = "cm-ligature";
      span.title = match.source;
      span.textContent = match.symbol;
      parts.push(text.slice(last, match.from), span);
      last = match.to;
    }
    // One wrapper keeps the text a single item in flex containers such as table cells.
    const wrapper = root.ownerDocument.createElement("span");
    wrapper.append(...parts, text.slice(last));
    node.replaceWith(wrapper);
  }
};
