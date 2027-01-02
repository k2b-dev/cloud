import { type EditorState, type Extension, RangeSetBuilder, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { drawnByPage, HtmlWidget } from "@k2b/editor/markdown";
import { titleLines } from "../../../../lib/note-insights";
import { patchHead } from "../head/patch-head";
import { propertiesEnd } from "./property-lines";

/** Room of the line, of the properties below it, and of the contents beside them: their head, rows and the room below (note-head.port.css). */
const LINE_HEIGHT = 48;
const PROPERTY_HEIGHT = 34;
const PROPERTIES_BELOW = 22;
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
    const properties = this.head.match(/class="nb-prop(?:-add)?"/g)?.length ?? 0;
    const beside = properties > 0 ? properties * PROPERTY_HEIGHT + PROPERTIES_BELOW : 0;
    return LINE_HEIGHT + Math.max(beside, rows > 0 ? CONTENTS_HEIGHT + rows * ROW_HEIGHT : 0);
  }
  override ignoreEvent() {
    return true;
  }
}

/** The offers behind the title (`titleOffersHtml`): a part of its line that takes no room in it. */
class TitleOffersWidget extends HtmlWidget {
  constructor(readonly offers: string) {
    super();
  }
  override eq(other: TitleOffersWidget) {
    return other.offers === this.offers;
  }
  override html() {
    return this.offers;
  }
  /** The offer that opened a picker, or has the focus, stays the same element. */
  override updateDOM(dom: HTMLElement) {
    if (!dom.classList.contains("nb-offers")) return false;
    patchHead(dom, this.offers);
    return true;
  }
  override ignoreEvent() {
    return true;
  }
}

/** Under the title; above the text of a note that begins without one; nowhere while a note is still empty. */
type Place = "title" | "above" | "none";
/** `held`: the person writes in the first line, so the line keeps its place until their caret leaves it. */
type Head = { html: string | null; offers: string | null; place: Place; held: boolean; decorations: DecorationSet };

const setNoteHead = StateEffect.define<string | null>();
const setTitleOffers = StateEffect.define<string | null>();
const leaveNote = StateEffect.define<null>();

/** The first line of the text, below the lines of the properties. */
const firstLine = ({ doc }: EditorState) => doc.lineAt(propertiesEnd(doc));
/** The title's last line, or 0 without a title. */
const titleOf = (state: EditorState): number => {
  const { number, text } = firstLine(state);
  const lines = titleLines(text, state.doc.lines > number ? state.doc.line(number + 1).text : undefined);
  return lines && number + lines - 1;
};

/** Where the title ends, or the first line of a note without one. */
export const titleLineEnd = (state: EditorState): number => {
  const title = titleOf(state);
  return title ? state.doc.line(title).to : firstLine(state).to;
};

/** Whether the offers have a title to stand behind: not in Markdown, and not in a note that begins without one. */
export const offersStand = (state: EditorState, rich: boolean): boolean => rich && titleOf(state) > 0;

const placeOf = (state: EditorState): Place => (titleOf(state) ? "title" : state.doc.length > firstLine(state).from ? "above" : "none");

const decorate = (state: EditorState, { html, offers, place }: Pick<Head, "html" | "offers" | "place">, rich: boolean): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const title = titleOf(state);
  const first = firstLine(state);
  /** The line above the head: the title's last one, or the first line of a note whose title is still being written. */
  const last = title ? state.doc.line(title) : first;
  const next = state.doc.lines > last.number ? state.doc.line(last.number + 1) : null;
  const blankAfter = rich && title > 0 && next?.text.trim() === "";
  if (html && place === "above")
    builder.add(first.from, first.from, Decoration.widget({ widget: new NoteHeadWidget(html, false, true), block: true, side: -1 }));
  // With "===" under it, too: that line stays the note's own Markdown.
  if (rich && title > 0) builder.add(first.from, first.from, Decoration.line({ class: "nb-title-line" }));
  if (offers && offersStand(state, rich))
    builder.add(first.to, first.to, Decoration.widget({ widget: new TitleOffersWidget(offers), side: 1 }));
  if (!html || place !== "title") return builder.finish();
  builder.add(last.to, last.to, Decoration.widget({ widget: new NoteHeadWidget(html, blankAfter, false), block: true, side: 1 }));
  if (next && blankAfter) builder.add(next.from, next.from, Decoration.line({ class: "nb-title-gap" }));
  return builder.finish();
};

/** Whether the change leaves the title and the line below it, and with them everything drawn here, as they are. */
const touchesTitle = (state: EditorState, changes: { touchesRange(from: number, to: number): boolean | "cover" }) =>
  changes.touchesRange(0, state.doc.line(Math.min(firstLine(state).number + 2, state.doc.lines)).to) !== false;

/** The person writes in the first line, or goes on doing so. */
const holds = (held: boolean, transaction: Transaction): boolean => {
  if (transaction.effects.some((effect) => effect.is(leaveNote))) return false;
  const { state } = transaction;
  const writes = transaction.docChanged && (transaction.isUserEvent("input") || transaction.isUserEvent("delete"));
  return (held || writes) && state.doc.lineAt(state.selection.main.head).number <= (titleOf(state) || firstLine(state).number);
};

/**
 * The note's title as the editor draws it (cloud-dev/notebooks-lesen v3, C): its first line in the title's type, and
 * under it what stands there (`noteHeadHtml`), as the server's preview and Book draw it, so nothing moves when the
 * editor takes over. It is no text of the note. Markdown shows the same line and contents, without the title's type.
 *
 * The place follows the text. While the person writes in the first line it waits, so their row does not move: in an empty
 * note the line comes in below that row, and once the caret is in another line it goes above a first line that is no
 * title. Both places are equally high, so then only the first line moves, and the row with the caret stays.
 */
export const titleLineExtension = (head: string | null, options: { rich: boolean; offers?: string | null }): Extension => [
  StateField.define<Head>({
    create: (state) => {
      const place = placeOf(state);
      const drawn = { html: head, offers: options.offers ?? null, place };
      return { ...drawn, held: false, decorations: decorate(state, drawn, options.rich) };
    },
    update: (value, transaction) => {
      let { html, offers } = value;
      for (const effect of transaction.effects) {
        if (effect.is(setNoteHead)) html = effect.value;
        if (effect.is(setTitleOffers)) offers = effect.value;
      }
      const held = holds(value.held, transaction);
      const touched = transaction.docChanged && touchesTitle(transaction.startState, transaction.changes);
      if (html === value.html && offers === value.offers && held === value.held && !touched)
        return transaction.docChanged ? { ...value, decorations: value.decorations.map(transaction.changes) } : value;
      const wanted = placeOf(transaction.state);
      const place = !held ? wanted : value.place === "none" && wanted !== "none" ? "title" : value.place;
      return { html, offers, place, held, decorations: decorate(transaction.state, { html, offers, place }, options.rich) };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  }),
  EditorView.focusChangeEffect.of((_state, focusing) => (focusing ? null : leaveNote.of(null))),
];

/** Brings the line and the contents up to date without a new extension, so nothing else of the note is drawn anew. */
export const showNoteHead = (view: EditorView, head: string | null): void =>
  view.dispatch({ effects: setNoteHead.of(head), annotations: drawnByPage.of(true) });

/** The same for the offers behind the title: one comes back with what was taken away. */
export const showTitleOffers = (view: EditorView, offers: string | null): void =>
  view.dispatch({ effects: setTitleOffers.of(offers), annotations: drawnByPage.of(true) });
