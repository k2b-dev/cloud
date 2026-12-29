import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range, Transaction } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import katex from "katex";
import { intersectsMarkdownSpans, mergeMarkdownSpans } from "./_lib/changed-blocks";
import {
  type CursorZoneRange,
  type CursorZoneState,
  cursorZoneStateField,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import {
  caretPlaces,
  connectDrawnBlock,
  drawInPlace,
  drawnFieldKeys,
  openSourceToggle,
  showsSource,
  sourceToggleHtml,
  sourceZone,
} from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import { blockMathPattern, hasMathMarker, inlineMathPattern } from "./_lib/math-syntax";
import { codeFenceLanguage } from "./lib/markdown-fences";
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

class BlockMathWidget extends HtmlWidget {
  constructor(
    private latex: string,
    private locale: string,
  ) {
    super();
  }

  override html() {
    const { t } = markdownMessages.resolve([this.locale]);
    const error = () =>
      `<div class="text-red-500 font-mono text-sm"><i class="ti ti-alert-circle"></i> Invalid LaTeX<pre class="mt-2">${escapeHtml(this.latex)}</pre></div>`;
    return `<div class="cm-katex-block !m-0" contenteditable="false" role="group" aria-label="${escapeHtml(t.formula)}">${sourceToggleHtml(t.showSource)}<div class="p-1 overflow-x-auto flex items-center justify-center"><div class="text-center">${renderKatex(this.latex, true) ?? error()}</div></div></div>`;
  }

  protected override connect(container: HTMLElement, view: EditorView) {
    connectDrawnBlock(container, view);
  }

  override eq(other: WidgetType) {
    return other instanceof BlockMathWidget && other.latex === this.latex && other.locale === this.locale;
  }

  override get estimatedHeight() {
    return formulaHeight(renderKatex(this.latex, true) ?? "");
  }

  override ignoreEvent() {
    return true;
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

const buildKatexDecorations = (state: EditorState, locale: string): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const atomicDecorations: Range<Decoration>[] = [];
  const cursor = revealedSelection(state)?.main;
  const doc = state.doc.toString();
  let hasSyntax = false;
  const ranges: CursorZoneRange[] = [];
  const sources: CursorZoneRange[] = [];
  const watched: CursorZoneRange[] = [];

  /** A formula on lines of its own. */
  const addBlock = (latex: string, from: number, to: number) => {
    const zone = sourceZone(state, from, to);
    sources.push({ from, to });
    ranges.push(...caretPlaces(state, [zone]));
    // An edit in the lines beside it can make the formula part of something else.
    watched.push({
      from: state.doc.lineAt(Math.max(from - 1, 0)).from,
      to: state.doc.lineAt(Math.min(to + 1, state.doc.length)).to,
    });
    if (showsSource(state, zone)) {
      decorations.push(...openSourceToggle(state, from, markdownMessages.resolve([locale]).t.showSource));
      return;
    }
    const { block, edges } = drawInPlace(state, new BlockMathWidget(latex, locale), from, to);
    decorations.push(block, ...edges);
    atomicDecorations.push(block);
  };

  const codeRanges: { from: number; to: number }[] = [];

  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.type.name === "FencedCode") {
        codeRanges.push({ from: node.from, to: node.to });

        const text = state.sliceDoc(node.from, node.to);
        const lines = text.split("\n");
        const language = codeFenceLanguage(lines[0] ?? "");

        if (language === "math") {
          hasSyntax = true;
          addBlock(lines.slice(1, -1).join("\n"), node.from, node.to);
          return false;
        }
      }
      if (node.type.name === "InlineCode" || node.type.name === "CodeBlock") {
        codeRanges.push({ from: node.from, to: node.to });
      }
    },
  });

  const code = mergeMarkdownSpans(codeRanges);

  /** Tells `found` every match of `re` in the note, except in code, which is shown as it is. */
  const scanMath = (re: RegExp, found: (latex: string, from: number, to: number) => void) => {
    let match: RegExpExecArray | null = re.exec(doc);
    while (match !== null) {
      const from = match.index;
      const to = from + match[0].length;
      const latex = match[1] ?? match[2] ?? "";
      hasSyntax = true;
      match = re.exec(doc);
      if (intersectsMarkdownSpans(code, from, to)) watched.push({ from, to });
      else found(latex, from, to);
    }
  };

  scanMath(blockMathPattern(), (latex, from, to) => {
    if (from === state.doc.lineAt(from).from && to === state.doc.lineAt(to).to) addBlock(latex, from, to);
  });
  scanMath(inlineMathPattern(), (latex, from, to) => {
    ranges.push({ from, to });
    if (selectionIntersectsRange(cursor, from, to)) return;
    decorations.push(Decoration.replace({ widget: new InlineMathWidget(latex) }).range(from, to));
  });

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    atomicDecorations: atomicDecorations.length > 0 ? RangeSet.of(atomicDecorations, true) : Decoration.none,
    ranges,
    watched,
    sources,
    hasSyntax,
  };
};

/** Draws formulas. `locale` is the language of a formula's name and button; without it, the page's. */
export const katexExtension = (locale = pageLocale()): Extension => {
  const stateField = cursorZoneStateField((state) => buildKatexDecorations(state, locale), {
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

  return [stateField, drawnFieldKeys(stateField), theme];
};
