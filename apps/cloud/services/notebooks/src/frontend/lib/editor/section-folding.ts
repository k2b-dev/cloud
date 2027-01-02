import { codeFolding, ensureSyntaxTree, foldable, foldEffect, foldedRanges, syntaxTree, unfoldEffect } from "@codemirror/language";
import type { EditorState, Extension, Range, StateEffect } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { escapeHtml, HtmlWidget } from "@k2b/editor/markdown";

type Labels = { foldSection: string; showSection: string };

function foldedAt(state: EditorState, pos: number) {
  const iter = foldedRanges(state).iter(pos);
  return iter.value && iter.from === pos ? { from: iter.from, to: iter.to } : null;
}

/** Opens every folded section around a place, for a view that leads there without moving the caret. */
export const openSectionsAt = (state: EditorState, pos: number): StateEffect<unknown>[] => {
  const effects: StateEffect<unknown>[] = [];
  foldedRanges(state).between(pos, pos, (from, to) => {
    if (from < pos && pos < to) effects.push(unfoldEffect.of({ from, to }));
  });
  return effects;
};

class SectionArrow extends HtmlWidget {
  constructor(
    readonly folded: boolean,
    readonly label: string,
  ) {
    super();
  }
  override eq(other: SectionArrow) {
    return this.label === other.label && this.folded === other.folded;
  }
  override html() {
    const label = escapeHtml(this.label);
    return `<button type="button" class="note-section-arrow" title="${label}" aria-label="${label}" aria-expanded="${!this.folded}"></button>`;
  }
  protected override connect(button: HTMLElement, view: EditorView) {
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      const { state } = view;
      const line = state.doc.lineAt(view.posAtDOM(button));
      const closed = foldedAt(state, line.to);
      // The visible parse may end halfway through a long section. Only fold a known complete range.
      if (!closed && !ensureSyntaxTree(state, state.doc.length, 80)) return;
      const range = closed ?? foldable(state, line.from, line.to);
      if (!range) return;
      const inside = state.selection.ranges.some((sel) => sel.head > range.from && sel.head <= range.to);
      view.dispatch({ effects: (closed ? unfoldEffect : foldEffect).of(range), selection: inside ? { anchor: line.to } : undefined });
      view.focus();
    });
  }
}

const arrowsIn = (state: EditorState, ranges: readonly { from: number; to: number }[], labels: Labels) => {
  const marks: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  for (const { from, to } of ranges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name === "Document") return;
        if (!node.name.startsWith("ATXHeading") || node.from < from || node.from > to) return false;
        const line = state.doc.lineAt(node.from);
        const folded = !!foldedAt(state, line.to);
        const next = node.node.nextSibling;
        if (!folded && (!next || (next.name.startsWith("ATXHeading") && next.name <= node.name))) return false;
        marks.push(Decoration.line({ class: "note-section-heading" }).range(line.from));
        marks.push(
          Decoration.widget({ widget: new SectionArrow(folded, folded ? labels.showSection : labels.foldSection), side: -1 }).range(
            line.from,
          ),
        );
        return false;
      },
    });
  }
  return Decoration.set(marks, true);
};

const sectionTheme = EditorView.baseTheme({
  ".note-section-heading": { position: "relative" },
  ".note-section-arrow": {
    position: "absolute",
    insetInlineStart: "-16px",
    // Beside the words, also where the heading has room above and below (note-type.css).
    top: "calc(var(--nb-heading-pad, 0px) + 1lh / 2)",
    lineHeight: "inherit",
    transform: "translateY(-50%)",
    display: "grid",
    placeItems: "center",
    width: "16px",
    height: "24px",
    border: "none",
    padding: "0",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
    opacity: "0.55",
  },
  ".note-section-arrow::before": {
    content: "''",
    width: "6px",
    height: "6px",
    borderInlineEnd: "1.5px solid",
    borderBottom: "1.5px solid",
    transform: "translateY(-1px) rotate(45deg)",
  },
  ".note-section-arrow[aria-expanded=false]::before": { transform: "rotate(-45deg)" },
  "@media (hover: hover) and (pointer: fine)": {
    ".note-section-heading .note-section-arrow": { opacity: "0" },
    ".note-section-heading:hover .note-section-arrow": { opacity: "0.55" },
  },
  ".note-section-heading .note-section-arrow:hover, .note-section-heading .note-section-arrow:focus-visible": { opacity: "1" },
});

/** The arrows of a page without a view, where every section stands open. */
export const staticSectionArrows = (labels: Labels): Extension => [
  sectionTheme,
  EditorView.decorations.compute(["doc"], (state) => arrowsIn(state, [{ from: 0, to: state.doc.length }], labels)),
];

/** Fold state lives in this editor only. No markdown, shared selection or persisted preference is written. */
export function sectionFolding(labels: Labels) {
  const arrows = (view: EditorView) => arrowsIn(view.state, view.visibleRanges, labels);
  return [
    codeFolding(),
    ViewPlugin.fromClass(
      class {
        decorations;
        constructor(view: EditorView) {
          this.decorations = arrows(view);
        }
        update(update: ViewUpdate) {
          if (
            update.viewportChanged ||
            update.docChanged ||
            syntaxTree(update.state) !== syntaxTree(update.startState) ||
            foldedRanges(update.state) !== foldedRanges(update.startState)
          )
            this.decorations = arrows(update.view);
        }
      },
      { decorations: (p) => p.decorations },
    ),
    sectionTheme,
  ];
}
