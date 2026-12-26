import { type EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { HtmlWidget } from "@k2b/editor/markdown";
import { TITLE_LINE } from "../head/note-head";
import { patchHead } from "../head/patch-head";

/** Room of the line, and of the contents with their head, their rows and the room below them (note-head.port.css). */
const LINE_HEIGHT = 48;
const CONTENTS_HEIGHT = 56;
const ROW_HEIGHT = 30;

class NoteHeadWidget extends HtmlWidget {
  constructor(
    readonly head: string,
    readonly blankAfter: boolean,
    readonly above: boolean,
  ) {
    super();
  }
  override eq(other: NoteHeadWidget) {
    return other.head === this.head && other.blankAfter === this.blankAfter && other.above === this.above;
  }
  override html() {
    // A blank line under the title holds the gap to the text itself (`nb-title-gap`, note.port.css).
    // The string comes from `noteHeadHtml`, which escapes every name and word it holds.
    return `<div class="nb-title-meta-block" contenteditable="false"${this.blankAfter ? ' data-blank-after=""' : ""}${this.above ? ' data-above=""' : ""}>${this.head}</div>`;
  }
  /** A save or a new heading changes the words in place: the focused button and an open panel's button stay. */
  override updateDOM(dom: HTMLElement) {
    const head = dom.firstElementChild;
    if (!head || !dom.classList.contains("nb-title-meta-block")) return false;
    patchHead(head, this.head);
    dom.toggleAttribute("data-blank-after", this.blankAfter);
    dom.toggleAttribute("data-above", this.above);
    return true;
  }
  /** Before it is drawn, such as in a note opened further down, so the text above keeps about its height. */
  override get estimatedHeight() {
    const rows = this.head.match(/<li /g)?.length ?? 0;
    return LINE_HEIGHT + (rows > 0 ? CONTENTS_HEIGHT + rows * ROW_HEIGHT : 0);
  }
  override ignoreEvent() {
    return true;
  }
}

/** Under the title; above the text of a note that begins without one; nowhere while a note is still empty. */
type Place = "title" | "above" | "none";
type Head = { html: string | null; place: Place; decorations: DecorationSet };

const setNoteHead = StateEffect.define<string | null>();

const placeOf = (state: EditorState, before?: Place): Place => {
  if (TITLE_LINE.test(state.doc.line(1).text)) return "title";
  // While someone rewrites the title, or begins a note without one, the line stays where it is.
  return before ?? (state.doc.length > 0 ? "above" : "none");
};

const decorate = (state: EditorState, html: string | null, place: Place, rich: boolean): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const first = state.doc.line(1);
  const second = state.doc.lines > 1 ? state.doc.line(2) : null;
  const blankAfter = rich && place === "title" && second?.text.trim() === "";
  if (html && place === "above")
    builder.add(0, 0, Decoration.widget({ widget: new NoteHeadWidget(html, false, true), block: true, side: -1 }));
  if (rich && TITLE_LINE.test(first.text)) builder.add(first.from, first.from, Decoration.line({ class: "nb-title-line" }));
  if (!html || place !== "title") return builder.finish();
  builder.add(first.to, first.to, Decoration.widget({ widget: new NoteHeadWidget(html, blankAfter, false), block: true, side: 1 }));
  if (second && blankAfter) builder.add(second.from, second.from, Decoration.line({ class: "nb-title-gap" }));
  return builder.finish();
};

/** Whether the change leaves the first two lines, and with them everything drawn here, as they are. */
const touchesTitle = (state: EditorState, changes: { touchesRange(from: number, to: number): boolean | "cover" }) =>
  changes.touchesRange(0, state.doc.lines > 1 ? state.doc.line(2).to : state.doc.length) !== false;

/**
 * The note's title as the editor draws it (cloud-dev/notebooks-lesen v3, C): its first line in the title's type, and
 * under it what stands there (`noteHeadHtml`), as the server's preview and Book draw it, so nothing moves when the
 * editor takes over. It is no text of the note. Markdown shows the same line and contents, without the title's type.
 */
export const titleLineExtension = (head: string | null, options: { rich: boolean }): Extension =>
  StateField.define<Head>({
    create: (state) => {
      const place = placeOf(state);
      return { html: head, place, decorations: decorate(state, head, place, options.rich) };
    },
    update: (value, transaction) => {
      let html = value.html;
      for (const effect of transaction.effects) if (effect.is(setNoteHead)) html = effect.value;
      if (html === value.html && !transaction.docChanged) return value;
      if (html === value.html && !touchesTitle(transaction.startState, transaction.changes))
        return { ...value, decorations: value.decorations.map(transaction.changes) };
      const place = placeOf(transaction.state, value.place);
      return { html, place, decorations: decorate(transaction.state, html, place, options.rich) };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });

/** Brings the line and the contents up to date without a new extension, so nothing else of the note is drawn anew. */
export const showNoteHead = (view: EditorView, head: string | null): void => view.dispatch({ effects: setNoteHead.of(head) });
