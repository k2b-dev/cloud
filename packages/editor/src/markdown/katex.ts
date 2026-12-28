import type { EditorState, Extension, Range, Transaction } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import katex from "katex";
import { intersectsMarkdownSpans, mergeMarkdownSpans } from "./_lib/changed-blocks";
import { codeSpans } from "./_lib/code-spans";
import { type CursorZoneState, cursorZoneStateField, revealedSelection, selectionIntersectsRange } from "./_lib/cursor-zone-field";
import { type BlockDrawing, drawnBlocks, noteText, type SourceBlock } from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import { blockMathPattern, hasMathMarker, inlineMathPattern } from "./_lib/math-syntax";
import { markdownMessages, pageLocale } from "./messages";

/** KaTeX takes 1–5 ms a formula, and CodeMirror draws a widget again whenever it scrolls back into view. */
const RENDER_CACHE_MAX = 200;
const renderCache = new Map<string, string>();

/** The formula as KaTeX writes it, or `null` if KaTeX fails outright; a formula it cannot read is drawn as an error. */
const renderKatex = (latex: string, displayMode: boolean): string | null => {
  const key = `${displayMode ? "B" : "I"}:${latex}`;
  let html = renderCache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(latex, { throwOnError: false, displayMode });
    } catch {
      return null;
    }
  }
  // The key drawn longest ago goes first.
  renderCache.delete(key);
  renderCache.set(key, html);
  if (renderCache.size > RENDER_CACHE_MAX) for (const oldest of renderCache.keys()) if (renderCache.delete(oldest)) break;
  return html;
};

class InlineMathWidget extends HtmlWidget {
  constructor(private latex: string) {
    super();
  }

  override html() {
    const error = () => `<span class="cm-katex-error text-red-500">$${escapeHtml(this.latex)}$</span>`;
    return `<span class="cm-katex-inline">${renderKatex(this.latex, false) ?? error()}</span>`;
  }

  override ignoreEvent(event: Event) {
    return event.type !== "mousedown";
  }

  override eq(other: WidgetType) {
    return other instanceof InlineMathWidget && other.latex === this.latex;
  }
}

/** The space a formula takes: KaTeX writes the height of every line into its struts, and its stylesheet leaves room around. */
const formulaHeight = (html: string): number => {
  const struts = [...html.matchAll(/class="katex-strut" style="height:([\d.]+)em/g)].map(([, height]) => Number(height));
  return Math.max(FORMULA_LINE, ...struts.map((height) => height * FORMULA_FONT)) + FORMULA_PADDING;
};
const FORMULA_LINE = 23.2;
const FORMULA_FONT = 19.36;
const FORMULA_PADDING = 40;

class FormulaDrawing implements BlockDrawing {
  readonly className = "cm-katex-block !m-0";

  constructor(private readonly latex: string) {}

  html() {
    const error = () =>
      `<div class="text-red-500 font-mono text-sm"><i class="ti ti-alert-circle"></i> Invalid LaTeX<pre class="mt-2">${escapeHtml(this.latex)}</pre></div>`;
    return `<div class="p-1 overflow-x-auto flex items-center justify-center"><div class="text-center">${renderKatex(this.latex, true) ?? error()}</div></div>`;
  }

  eq(other: FormulaDrawing) {
    return other.latex === this.latex;
  }

  get estimatedHeight() {
    return formulaHeight(renderKatex(this.latex, true) ?? "");
  }
}

/** Predicate for the incremental cursor-zone mode. Cheap O(insert + 4)
 *  scan to decide whether a doc change might introduce or remove a
 *  math marker — `$` or a backslash delimiter in the inserted text or the ±2 char
 *  window around it. False positives (e.g. typing `$` inside code)
 *  fall back to a baseline rebuild; false negatives would leave
 *  stale decorations, so the predicate is intentionally generous. */
const changesMightAffectMath = (tr: Transaction): boolean => {
  let might = false;
  tr.changes.iterChanges((_fromA, _toA, fromB, toB, inserted) => {
    if (might) return;
    if (hasMathMarker(inserted.toString())) {
      might = true;
      return;
    }
    const from = Math.max(0, fromB - 2);
    const to = Math.min(tr.state.doc.length, toB + 2);
    might = hasMathMarker(tr.state.doc.sliceString(from, to));
  });
  return might;
};

const inlineMath = (state: EditorState): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;
  const code = mergeMarkdownSpans([...codeSpans(state).all]);
  for (const match of noteText(state.doc).matchAll(inlineMathPattern())) {
    const from = match.index;
    const to = from + match[0].length;
    ranges.push({ from, to });
    if (intersectsMarkdownSpans(code, from, to) || selectionIntersectsRange(cursor, from, to)) continue;
    decorations.push(Decoration.replace({ widget: new InlineMathWidget(match[1] ?? match[2] ?? "") }).range(from, to));
  }
  return { decorations: Decoration.set(decorations), ranges, hasSyntax: ranges.length > 0 };
};

/** Formulas on lines of their own: a `math` fence, or `$$…$$` and `\[…\]` with nothing beside them. */
const findFormulas = (state: EditorState, locale: string): SourceBlock[] => {
  const { formula, showSource } = markdownMessages.resolve([locale]).t;
  const { fences, all } = codeSpans(state);
  const block = (from: number, to: number, source: string, latex: string) => ({
    from,
    to,
    source,
    name: `${formula}: ${latex.trim()}`,
    showSource,
    drawing: new FormulaDrawing(latex),
  });
  const found = fences.flatMap(({ from, to, language, source, code }) => (language === "math" ? [block(from, to, source, code)] : []));
  const text = noteText(state.doc);
  if (!text.includes("$$") && !text.includes("\\[")) return found;
  const code = mergeMarkdownSpans([...all]);
  for (const match of text.matchAll(blockMathPattern())) {
    const from = match.index;
    const to = from + match[0].length;
    const alone = (from === 0 || text[from - 1] === "\n") && (to === text.length || text[to] === "\n");
    if (alone && !intersectsMarkdownSpans(code, from, to)) found.push(block(from, to, match[0], match[1] ?? match[2] ?? ""));
  }
  return found;
};

/** Draws formulas. `locale` is the language of a formula's name and button; without it, the page's. */
export const katexExtension = (locale = pageLocale()): Extension => {
  const stateField = cursorZoneStateField(inlineMath, {
    changesMightAffectSyntax: changesMightAffectMath,
  });

  const theme = EditorView.theme({
    ".cm-katex-inline": {
      display: "inline-block",
      padding: "0 4px",
      borderRadius: "var(--radius-sm)",
      lineHeight: "1",
    },
    ".cm-katex-inline:hover": { background: "rgba(59, 130, 246, 0.05)" },
    ".cm-katex-block": {
      display: "block",
      margin: "0 !important",
      borderRadius: "var(--radius-sm)",
    },
    ".cm-katex-block:hover": { background: "rgba(59, 130, 246, 0.05)" },
    ".cm-katex-error": {
      fontFamily: "var(--font-mono)",
      fontSize: "0.875em",
      padding: "0 2px",
    },
  });

  return [stateField, drawnBlocks({ find: (state) => findFormulas(state, locale) }), theme];
};
