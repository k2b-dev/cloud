import { type EditorState, type Extension, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { HtmlWidget } from "@k2b/editor/markdown";
import { TITLE_LINE } from "../title-meta";

class TitleMetaWidget extends HtmlWidget {
  constructor(
    readonly meta: string,
    readonly blankAfter: boolean,
  ) {
    super();
  }
  override eq(other: TitleMetaWidget) {
    return other.meta === this.meta && other.blankAfter === this.blankAfter;
  }
  override html() {
    // A blank line under the title holds the gap to the text itself (`nb-title-gap`, note.port.css).
    // The string comes from `titleMetaHtml`, which escapes every name and word it holds.
    return `<div class="nb-title-meta-block" contenteditable="false"${this.blankAfter ? ' data-blank-after=""' : ""}>${this.meta}</div>`;
  }
  override ignoreEvent() {
    return true;
  }
}

const decorate = (state: EditorState, meta: string | null): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const first = state.doc.line(1);
  if (!TITLE_LINE.test(first.text)) return builder.finish();
  builder.add(first.from, first.from, Decoration.line({ class: "nb-title-line" }));
  if (!meta) return builder.finish();
  const second = state.doc.lines > 1 ? state.doc.line(2) : null;
  const blankAfter = second?.text.trim() === "";
  builder.add(first.to, first.to, Decoration.widget({ widget: new TitleMetaWidget(meta, blankAfter), block: true, side: 1 }));
  if (second && blankAfter) builder.add(second.from, second.from, Decoration.line({ class: "nb-title-gap" }));
  return builder.finish();
};

/**
 * The note's title as the editor draws it (cloud-dev/notebooks-lesen v3, C): its first line in the title's type, and
 * under it the quiet line of who changed the note last (`titleMetaHtml`), as the server's preview and Book draw them,
 * so nothing moves when the editor takes over and the title stands where Book has it. The line is no text of the note.
 */
export const titleLineExtension = (meta: string | null): Extension =>
  StateField.define<DecorationSet>({
    create: (state) => decorate(state, meta),
    update: (decorations, transaction) => (transaction.docChanged ? decorate(transaction.state, meta) : decorations),
    provide: (field) => EditorView.decorations.from(field),
  });
