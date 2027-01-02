/**
 * The tags of a note in its text. A drawn tag is one sign: the caret steps over it, Backspace behind it takes it away
 * whole, and a press opens its menu (`tag-press.ts`). While a person writes a tag, it shows as the text it is.
 */
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Range, RangeSet, StateField, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import {
  type CursorZoneState,
  cursorZoneStateField,
  HtmlWidget,
  refreshMarkdownDecorationsEffect,
  revealedSelection,
} from "@k2b/editor/markdown";
import { hashWords } from "@k2b/editor/markdown/lib/tags";
import { addTagHtml, inlineTagHtml, tagOccurrences } from "./tag-inline";
import { tagPicker } from "./tag-picker";
import { tagPresses } from "./tag-press";

class TagWidget extends HtmlWidget {
  constructor(
    private tag: string,
    private locale: string,
  ) {
    super();
  }

  override html() {
    return inlineTagHtml(this.tag, this.locale);
  }

  override eq(other: WidgetType) {
    return other instanceof TagWidget && other.tag === this.tag && other.locale === this.locale;
  }

  // A drag that begins on a tag selects text.
  override ignoreEvent(event: Event) {
    return event.type !== "mousedown";
  }
}

class GroupEnd extends HtmlWidget {
  constructor(
    private names: string[],
    private locale: string,
  ) {
    super();
  }

  override html() {
    return addTagHtml(this.locale, this.names);
  }

  override eq(other: WidgetType) {
    return other instanceof GroupEnd && this.names.join(" ") === other.names.join(" ") && this.locale === other.locale;
  }
}

/** The tag that the caret stands in or beside, by its text alone. */
const tagAtCaret = (state: EditorState) => {
  const { head, empty } = state.selection.main;
  if (!empty) return null;
  const line = state.doc.lineAt(head);
  const word = line.text.includes("#")
    ? hashWords(line.text).find(({ from, to, starts }) => starts && line.from + from < head && head <= line.from + to)
    : undefined;
  return word ? line.from + word.from : null;
};

/**
 * Where the tag begins that the person is writing. It begins with a typed sign and ends with a space, with a sign that
 * belongs to no tag, as the caret leaves, or with a press.
 */
const writtenTag = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (tr.effects.some((effect) => effect.is(refreshMarkdownDecorationsEffect))) return null;
    if (!tr.docChanged && !tr.selection) return value;
    if (value === null && !tr.isUserEvent("input.type")) return null;
    const at = tagAtCaret(tr.state);
    if (at === null || tr.isUserEvent("input.type")) return at;
    return value !== null && tr.changes.mapPos(value, 1) === at ? at : null;
  },
});

const findTags = (state: EditorState, locale: string): CursorZoneState => {
  const text = state.doc.toString();
  const tags = tagOccurrences(text, syntaxTree(state));
  if (!tags.length) return { decorations: Decoration.none, atomicDecorations: Decoration.none, ranges: [], hasSyntax: false };
  const caret = revealedSelection(state)?.main;
  const written = state.field(writtenTag);
  const drawn: Range<Decoration>[] = [];
  const all: Range<Decoration>[] = [];
  for (const { from, to, name, group } of tags) {
    const inside = caret && [caret.from, caret.to].some((pos) => from < pos && pos < to);
    if (!inside && !(caret && written === from)) {
      const tag = Decoration.replace({ widget: new TagWidget(name, locale) }).range(from, to);
      drawn.push(tag);
      all.push(tag);
    }
    if (group) all.push(Decoration.widget({ widget: new GroupEnd(group, locale), side: 1 }).range(to));
  }
  return {
    decorations: RangeSet.of(all, true),
    atomicDecorations: RangeSet.of(drawn, true),
    ranges: tags.map(({ from, to }) => ({ from, to })),
    hasSyntax: true,
  };
};

/** Signs that begin or end a tag, code, a link, HTML or a block. */
const SIGNS = /[#`~()[\]<>:|=]/;

/** Keep edits away from code, tag markers and gaps between tags on the incremental path. */
const changesMightAffectTags = (tr: Transaction): boolean => {
  let might = false;
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    if (might) return;
    if (SIGNS.test(inserted.toString()) || SIGNS.test(tr.startState.doc.sliceString(fromA, toA))) {
      might = true;
      return;
    }
    // Joining or splitting a run through whitespace can change its add button, and a deeper line can become code.
    for (const [doc, pos] of [
      [tr.startState.doc, fromA],
      [tr.state.doc, fromB],
    ] as const) {
      const line = doc.lineAt(pos);
      const offset = pos - line.from;
      const before = line.text.slice(0, offset);
      if (line.text.includes("#", offset) && (before.includes("#") || !before.trim())) {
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
  const drawnTags = cursorZoneStateField((state) => findTags(state, locale), { changesMightAffectSyntax: changesMightAffectTags });

  return [
    writtenTag,
    drawnTags,
    // Taking a tag away is one step for undo, whatever was written before and after it.
    EditorState.transactionExtender.of((tr) => {
      if (!tr.docChanged || !tr.isUserEvent("delete")) return null;
      let whole = false;
      const drawn = tr.startState.field(drawnTags, false)?.atomicDecorations;
      tr.changes.iterChangedRanges((from, to) => {
        drawn?.between(from, to, (start, end) => {
          if (start === from && end === to) whole = true;
        });
      });
      return whole ? { annotations: isolateHistory.of("full") } : null;
    }),
    tagPicker,
    tagPresses(notebookId, locale),
    EditorView.editorAttributes.of((view) => (view.state.readOnly && !settling() ? { "data-tags-readonly": "" } : null)),
  ];
};
