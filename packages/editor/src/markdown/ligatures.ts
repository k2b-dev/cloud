/**
 * Display ligatures for the rich editor: `->` shows as `→`, `!=` as `≠` and
 * so on (see `lib/ligatures.ts`). The document text never changes. A
 * sequence shows its typed characters again while the selection touches it,
 * the same way hidden Markdown marks reappear.
 *
 * Only visible ranges are scanned. The Markdown syntax tree decides what is
 * prose; code, HTML, URLs, links, marks and table rules are skipped. Notebook
 * syntax that the tree does not model (math, data, query and TOC blocks, YAML
 * front matter) is resolved once per document version, and only when a
 * visible candidate needs it.
 */
import { syntaxTree } from "@codemirror/language";
import { type Text as DocText, type EditorSelection, type EditorState, type Extension, Prec, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, type WidgetType } from "@codemirror/view";
import {
  holdsDecorations,
  markdownEditorFocused,
  pointerSelectionHeld,
  refreshesMarkdownDecorations,
  revealedSelection,
} from "./_lib/cursor-zone-field";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget, mapHtmlText } from "./_lib/html-widget";
import type { MarkdownRangeOptions } from "./_lib/list-structure";
import { blockMathPattern, hasMathMarker, inlineMathPattern } from "./_lib/math-syntax";
import { findLigatures, frontMatterLength, type LigatureMatch } from "./lib/ligatures";

type Span = { from: number; to: number };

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
      for (const match of markdown.matchAll(pattern)) spans.push({ from: match.index, to: match.index + match[0].length });
    }
  }
  spans.push(...(options.excludedRanges?.(markdown) ?? []));
  cache.set(doc, spans);
  return spans;
};

/** Ligature candidates in the prose of these ranges. */
const ligaturesIn = (
  state: EditorState,
  ranges: readonly Span[],
  options: MarkdownRangeOptions,
  cache: WeakMap<DocText, Span[]>,
): LigatureMatch[] => {
  const matches: LigatureMatch[] = [];
  for (const visible of ranges) {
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

class LigatureWidget extends HtmlWidget {
  constructor(private readonly symbol: string) {
    super();
  }

  override eq(other: WidgetType) {
    return other instanceof LigatureWidget && other.symbol === this.symbol;
  }

  override html() {
    return `<span class="cm-ligature">${escapeHtml(this.symbol)}</span>`;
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
            this.matches = ligaturesIn(view.state, view.visibleRanges, options, cache);
            this.selection = revealedSelection(view.state);
            this.key = touchedKey(this.selection, this.matches);
            this.decorations = decorate(this.selection, this.matches);
          }

          update(update: ViewUpdate) {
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
            if (rescan) this.matches = ligaturesIn(update.state, update.view.visibleRanges, options, cache);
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

/** What `ligaturesExtension` draws before the person edits, for the whole document of a state without a view. */
export const staticLigatures = (options: MarkdownRangeOptions = {}): Extension =>
  Prec.highest(
    EditorView.decorations.compute(["doc"], (state) =>
      decorate(null, ligaturesIn(state, [{ from: 0, to: state.doc.length }], options, new WeakMap())),
    ),
  );

const LIGATURE_SKIP = /^<(?:code|pre|a|time)[\s>]|\bclass="[^"]*\b(?:katex|md-formula-ok|md-formula-error)\b/;

/**
 * The same display ligatures in the HTML of a rendered widget (notice cards, table cells), so its prose matches the
 * editor text and the Book.
 */
export const applyLigatures = (html: string): string =>
  mapHtmlText(html, LIGATURE_SKIP, (text) => {
    const matches = findLigatures(text);
    if (matches.length === 0) return null;
    let drawn = "";
    let last = 0;
    for (const match of matches) {
      drawn += `${escapeHtml(text.slice(last, match.from))}<span class="cm-ligature" title="${escapeHtml(match.source)}">${match.symbol}</span>`;
      last = match.to;
    }
    // One wrapper keeps the text a single item in flex containers such as table cells.
    return `<span>${drawn}${escapeHtml(text.slice(last))}</span>`;
  });
