import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range, Transaction } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import katex from "katex";
import { intersectsMarkdownSpans, mergeMarkdownSpans } from "./_lib/changed-blocks";
import {
  blockWidgetLineNavigationExtension,
  type CursorZoneState,
  cursorZoneStateField,
  placeMarkdownCaret,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import { blockMathPattern, hasMathMarker, inlineMathPattern } from "./_lib/math-syntax";
import { codeFenceLanguage } from "./lib/markdown-fences";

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

class BlockMathWidget extends HtmlWidget {
  constructor(
    private latex: string,
    private fromPos: number,
  ) {
    super();
  }

  override html() {
    const error = () =>
      `<div class="text-red-500 font-mono text-sm"><i class="ti ti-alert-circle"></i> Invalid LaTeX<pre class="mt-2">${escapeHtml(this.latex)}</pre></div>`;
    return `<div class="cm-katex-block !m-0" contenteditable="false"><div class="p-1 overflow-x-auto flex items-center justify-center"><div class="text-center">${renderKatex(this.latex, true) ?? error()}</div></div></div>`;
  }

  protected override connect(container: HTMLElement, view: EditorView) {
    container.onmousedown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.fromPos }, scrollIntoView: true, effects: placeMarkdownCaret.of() });
      view.focus();
    };
    container.ondblclick = (event) => {
      event.stopPropagation();
    };
  }

  override eq(other: WidgetType) {
    return other instanceof BlockMathWidget && other.latex === this.latex && other.fromPos === this.fromPos;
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

const buildKatexDecorations = (state: EditorState): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const atomicDecorations: Range<Decoration>[] = [];
  const cursor = revealedSelection(state)?.main;
  const doc = state.doc.toString();
  let hasSyntax = false;
  const ranges: { from: number; to: number }[] = [];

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
          const prevLine = state.doc.lineAt(Math.max(node.from - 1, 0));
          const nextLine = state.doc.lineAt(Math.min(node.to + 1, state.doc.length));
          ranges.push({ from: prevLine.from, to: nextLine.to });
          if (selectionIntersectsRange(cursor, prevLine.from, nextLine.to)) return false;
          const latex = lines.slice(1, -1).join("\n");
          const blockDecoration = Decoration.replace({
            widget: new BlockMathWidget(latex, node.from),
            block: true,
          }).range(node.from, node.to);
          decorations.push(blockDecoration);
          atomicDecorations.push(blockDecoration);
        }
      }
      if (node.type.name === "InlineCode" || node.type.name === "CodeBlock") {
        codeRanges.push({ from: node.from, to: node.to });
      }
    },
  });

  const code = mergeMarkdownSpans(codeRanges);

  /**
   * Walk a global regex over the doc, push a decoration per match
   * UNLESS the match falls inside a code range (handled separately)
   * or the cursor sits inside it (= edit mode for that math snippet).
   *
   * CRITICAL: advance `match = re.exec(doc)` BEFORE any `continue`.
   * The regex's `lastIndex` only moves when `.exec` runs; a `continue`
   * after a skip-decision without re-exec would pin the regex on the
   * same match → infinite loop → tab freeze. Observed when the doc
   * contained a `$$…$$` or `\[…\]` inside a code block.
   */
  const scanMath = (re: RegExp, makeWidget: (latex: string, from: number) => WidgetType, blockWidget: boolean) => {
    let match: RegExpExecArray | null = re.exec(doc);
    while (match !== null) {
      const from = match.index;
      const to = from + match[0].length;
      const latex = match[1] ?? match[2] ?? "";
      hasSyntax = true;
      let sourceVisibleFrom = from;
      let sourceVisibleTo = to;
      if (blockWidget) {
        const fromLine = state.doc.lineAt(from);
        const toLine = state.doc.lineAt(to);
        if (from !== fromLine.from || to !== toLine.to) {
          match = re.exec(doc);
          continue;
        }
        const prevLine = state.doc.lineAt(Math.max(from - 1, 0));
        const nextLine = state.doc.lineAt(Math.min(to + 1, state.doc.length));
        sourceVisibleFrom = prevLine.from;
        sourceVisibleTo = nextLine.to;
        ranges.push({ from: sourceVisibleFrom, to: sourceVisibleTo });
      } else {
        ranges.push({ from, to });
      }
      const cursorInside = selectionIntersectsRange(cursor, sourceVisibleFrom, sourceVisibleTo);
      const skip = intersectsMarkdownSpans(code, from, to) || cursorInside;
      match = re.exec(doc);
      if (skip) continue;
      const decoration = Decoration.replace(
        blockWidget ? { widget: makeWidget(latex, from), block: true } : { widget: makeWidget(latex, from) },
      ).range(from, to);
      decorations.push(decoration);
      if (blockWidget) atomicDecorations.push(decoration);
    }
  };

  scanMath(blockMathPattern(), (latex, from) => new BlockMathWidget(latex, from), true);
  scanMath(inlineMathPattern(), (latex) => new InlineMathWidget(latex), false);

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    atomicDecorations: atomicDecorations.length > 0 ? RangeSet.of(atomicDecorations, true) : Decoration.none,
    ranges,
    hasSyntax,
  };
};

export const katexExtension = (): Extension => {
  const stateField = cursorZoneStateField(buildKatexDecorations, {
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

  return [stateField, blockWidgetLineNavigationExtension(stateField, (value) => value.atomicDecorations), theme];
};
