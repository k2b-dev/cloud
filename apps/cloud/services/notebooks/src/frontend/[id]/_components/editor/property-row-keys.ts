import { type EditorState, type Extension, Prec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { titleLineEnd } from "./title-line";

/** The rows of the properties in the head under the title, by their values and the "+" below them. */
const rowsOf = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".nb-props :is([data-nb-value], [data-nb-add-property])")].filter(
    (row) => row.offsetParent !== null,
  );

const caret = (state: EditorState) => (state.selection.ranges.length === 1 && state.selection.main.empty ? state.selection.main : null);

/**
 * The arrow keys go from the title into the rows of the properties and from the text below back into them
 * (`PropertyEditors` takes the keys inside). A title or line of several rows is walked through first.
 */
const into = (view: EditorView, down: boolean): boolean => {
  const at = caret(view.state);
  const title = titleLineEnd(view.state);
  if (!at) return false;
  const here = view.state.doc.lineAt(at.head);
  const inPlace = down ? here.to === title : here.from === title + 1;
  if (!inPlace) return false;
  const next = view.moveVertically(at, down);
  if (next.head >= here.from && next.head <= here.to && next.head !== at.head) {
    // Still the same line of the text: another row of it, unless the key only went to its edge.
    const rows = (pos: number) => view.coordsAtPos(pos)?.top;
    if (rows(next.head) !== rows(at.head)) return false;
  }
  const rows = rowsOf(view);
  const row = down ? rows[0] : rows.at(-1);
  if (!row) return false;
  row.focus();
  return true;
};

export const propertyRowKeys: Extension = Prec.high(
  keymap.of([
    { key: "ArrowDown", run: (view) => into(view, true) },
    { key: "ArrowUp", run: (view) => into(view, false) },
  ]),
);
