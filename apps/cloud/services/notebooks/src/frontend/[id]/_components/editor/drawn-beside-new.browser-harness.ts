/** Compares what an editor draws after its edits with an editor that is built from the same text and selection. */
import { ensureSyntaxTree } from "@codemirror/language";
import { type Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownEditorFocused } from "@k2b/editor/markdown";

/** CodeMirror keeps the extensions of a state and the first measurement of a view to itself. */
type Internals = { config: { base: Extension; compartments: Map<Compartment, Extension> } };
type Measured = { measure: () => void };

/**
 * The place and the class of every decoration, then every line and block as a person sees it. Where two blocks overlap,
 * such as `:::data` inside a formula, CodeMirror draws one or both, depending on the edits before. Then only the places
 * count.
 */
const drawn = (view: EditorView): string[] => {
  const { doc } = view.state;
  const blockRanges: { from: number; to: number }[] = [];
  (view as unknown as Measured).measure();
  const places = view.state.facet(EditorView.decorations).flatMap((set, index) => {
    const found: string[] = [];
    if (typeof set === "function") return found;
    for (let cursor = set.iter(); cursor.value; cursor.next()) {
      const { class: name, widget, block } = cursor.value.spec;
      if (block) blockRanges.push({ from: cursor.from, to: cursor.to });
      found.push(
        `${index}: ${cursor.from}-${cursor.to} ${name ?? ""}${widget ? " widget" : ""}${block ? " block" : ""} ${JSON.stringify(doc.sliceString(cursor.from, Math.min(cursor.to, cursor.from + 30)))}`,
      );
    }
    return found;
  });
  blockRanges.sort((a, b) => a.from - b.from || a.to - b.to);
  if (blockRanges.some(({ from }, index) => blockRanges.slice(0, index).some(({ to }) => from < to))) return places;
  const blocks = [...view.contentDOM.children].map((child) => {
    const block = child.cloneNode(true) as HTMLElement;
    // The input field of a table holds what the person writes; the cell below it is drawn as in a new editor.
    block.querySelectorAll(".k2b-ste-field, .k2b-ste-announcement").forEach((element) => element.remove());
    const cells = [...block.querySelectorAll<HTMLElement>(".k2b-ste-cell")].map((cell) => cell.dataset.raw);
    const boxes = [...child.querySelectorAll<HTMLInputElement>("input")].map((box) => box.checked);
    const pictures = [...block.querySelectorAll("img")].map((picture) => picture.getAttribute("src"));
    return [block.className, block.textContent, ...cells, ...boxes, ...pictures].join("|");
  });
  return [...places, ...blocks];
};

export const drawnBesideNew = (view: EditorView): { open: string[]; built: string[] } => {
  const { doc, selection } = view.state;
  const { base, compartments } = (view.state as unknown as Internals).config;
  const focused = view.state.field(markdownEditorFocused);
  let state = EditorState.create({ doc, selection, extensions: [markdownEditorFocused.init(() => focused), base] });
  state = state.update({ effects: [...compartments].map(([compartment, content]) => compartment.reconfigure(content)) }).state;
  ensureSyntaxTree(state, doc.length, 5000);
  // Beside the open editor, in the same place and width, so both draw the same part of the note.
  const parent = document.createElement("div");
  parent.style.cssText = "position: absolute; inset: 0;";
  view.dom.parentElement!.append(parent);
  const built = new EditorView({ state: state.update({}).state, parent });
  try {
    return { open: drawn(view), built: drawn(built) };
  } finally {
    built.destroy();
    parent.remove();
  }
};
