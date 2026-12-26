/**
 * Inline `#tag` pill widget — renders body-level tag references as
 * coloured pills in rich-mode. Click navigates to the tag-overview
 * page filtered to that tag.
 *
 * Disambiguation from headings: `# Title` (with space) is a heading;
 * `#tag` (no space, must start with letter) is a tag. Code blocks /
 * inline code / heading marks are excluded via the Lezer syntax tree
 * so neither documentation about the tag syntax nor `#define` macros
 * inside fenced code accidentally render as pills.
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range, Transaction } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import { type CursorZoneState, cursorZoneStateField, HtmlWidget, revealedSelection, selectionIntersectsRange } from "@k2b/editor/markdown";
import { connectAddTag, connectInlineTag, inlineTagHtml, tagGroupEndHtml, tagOccurrences } from "./tag-inline";
import { tagPicker } from "./tag-picker";

class TagWidget extends HtmlWidget {
  constructor(
    private notebookId: string,
    private tag: string,
    private locale: string,
  ) {
    super();
  }

  override html() {
    return inlineTagHtml(this.notebookId, this.tag, this.locale);
  }

  protected override connect(span: HTMLElement, view: EditorView) {
    connectInlineTag(span, this.notebookId, this.tag, view);
  }

  override eq(other: WidgetType) {
    return other instanceof TagWidget && other.tag === this.tag && other.notebookId === this.notebookId && other.locale === this.locale;
  }

  override ignoreEvent(event: Event) {
    return event.type !== "mousedown";
  }
}

/** Keep the action in place when the last tag reveals its source for typing. */
class GroupEnd extends HtmlWidget {
  constructor(
    private notebookId: string,
    private names: string[],
    private locale: string,
  ) {
    super();
  }

  override html() {
    return tagGroupEndHtml(this.locale);
  }

  protected override connect(span: HTMLElement, view: EditorView) {
    connectAddTag(span, this.notebookId, this.names, () => {
      if (!span.isConnected) return;
      return { view, to: view.posAtDOM(span) };
    });
  }

  override eq(other: WidgetType) {
    return (
      other instanceof GroupEnd &&
      this.notebookId === other.notebookId &&
      this.names.join(" ") === other.names.join(" ") &&
      this.locale === other.locale
    );
  }
}

/** Walk the syntax tree once, collect ranges where tag-decoration must be
 *  skipped (any code, any heading marker). Used as the exclusion set when
 *  scanning the doc text for tag matches. */
const collectExcludedRanges = (state: EditorState): { from: number; to: number }[] => {
  const ranges: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      const name = node.type.name;
      if (name === "FencedCode" || name === "InlineCode" || name === "CodeBlock" || name === "HeaderMark") {
        ranges.push({ from: node.from, to: node.to });
      }
    },
  });
  return ranges;
};

const isInsideExcluded = (excluded: { from: number; to: number }[], from: number, to: number): boolean =>
  excluded.some((r) => from >= r.from && to <= r.to);

/** Source ranges of every `#tag` occurrence drive the cursor-zone
 *  rebuild gate — cursor moves through plain prose skip the full
 *  doc.toString() + matchAll() rescan because the key doesn't change.
 *  Doc changes are gated by `changesMightAffectTags` below — typing
 *  plain prose without `#` chars skips the rescan entirely. */
const findTags = (state: EditorState, notebookId: string, locale: string): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;
  const excluded = collectExcludedRanges(state);
  const text = state.doc.toString();
  const tags = tagOccurrences(text, (from, to) => isInsideExcluded(excluded, from, to));
  for (const { from, to, name, group } of tags) {
    ranges.push({ from, to });
    if (!selectionIntersectsRange(cursor, from, to)) {
      decorations.push(Decoration.replace({ widget: new TagWidget(notebookId, name, locale) }).range(from, to));
    }
    if (group) decorations.push(Decoration.widget({ widget: new GroupEnd(notebookId, group, locale), side: 1 }).range(to));
  }
  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    ranges,
    hasSyntax: tags.length > 0,
  };
};

/** Keep edits away from code, tag markers and gaps between tags on the incremental path. */
const changesMightAffectTags = (tr: Transaction): boolean => {
  let might = false;
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    if (might) return;
    if (/[#`~]/.test(inserted.toString()) || /[#`~]/.test(tr.startState.doc.sliceString(fromA, toA))) {
      might = true;
      return;
    }
    // Joining or splitting a run through whitespace can change its add button.
    for (const [doc, pos] of [
      [tr.startState.doc, fromA],
      [tr.state.doc, fromB],
    ] as const) {
      const line = doc.lineAt(pos);
      const offset = pos - line.from;
      if (line.text.lastIndexOf("#", offset) >= 0 && line.text.indexOf("#", offset) >= 0) {
        might = true;
        return;
      }
    }
    const from = Math.max(0, fromB - 2);
    const to = Math.min(tr.state.doc.length, toB + 2);
    might = tr.state.doc.sliceString(from, to).includes("#");
  });
  return might;
};

/** `settling` keeps the look of an editable note while its document opens: the tags' buttons wait, and nothing moves. */
export const tagPillExtension = (notebookId: string, locale: string, settling: () => boolean = () => false): Extension => {
  const stateField = cursorZoneStateField((state) => findTags(state, notebookId, locale), {
    changesMightAffectSyntax: changesMightAffectTags,
  });

  return [
    stateField,
    tagPicker,
    EditorView.editorAttributes.of((view) => (view.state.readOnly && !settling() ? { "data-tags-readonly": "" } : null)),
  ];
};
