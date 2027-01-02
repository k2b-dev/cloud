import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { LocaleProvider } from "@k2b/ui";
import { editTableSource } from "@k2b/ui/text-editor";
import { render } from "solid-js/web";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { collab } from "./collab";
import { Editor } from "./Editor";
import { createEditor } from "./editor-state";
import { imageExtension } from "./markdown";

// Two people in one text (steady-press.browser.test.ts): Ada's editor above Grace's, each with a document of its own, as
// two windows have, and what one writes arrives at the other at once. The address's hash sets `mode` ("formatted" or
// "source") and `doc`, the text both start with.

const hash = new URLSearchParams(location.hash.slice(1));
const mode = hash.get("mode") === "source" ? "source" : "formatted";
const start = hash.get("doc") ?? "";

type Person = { ydoc: Y.Doc; awareness: Awareness; view?: EditorView };
const person = (name: string, color: string): Person => {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  awareness.setLocalStateField("user", { name, color });
  return { ydoc, awareness };
};
const ada = person("Ada", "#7c3aed");
const grace = person("Grace", "#059669");
ada.ydoc.getText("text").insert(0, start);
Y.applyUpdate(grace.ydoc, Y.encodeStateAsUpdate(ada.ydoc));
for (const [from, to] of [
  [ada, grace],
  [grace, ada],
] as const) {
  from.ydoc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "arrived") Y.applyUpdate(to.ydoc, update, "arrived");
  });
  from.awareness.on("update", ({ added, updated }: { added: number[]; updated: number[] }, origin: unknown) => {
    if (origin !== "arrived") applyAwarenessUpdate(to.awareness, encodeAwarenessUpdate(from.awareness, [...added, ...updated]), "arrived");
  });
}

function Text(props: { person: Person; label: string }) {
  const editor = createEditor();
  const { ydoc, awareness } = props.person;
  const text = ydoc.getText("text");
  const undoManager = new Y.UndoManager(text);
  return (
    <Editor
      editor={editor}
      label={props.label}
      mode={mode}
      toolbar={false}
      initialValue={text.toString()}
      maxLength={100_000}
      host={{
        undo: () => undoManager.undo() !== null,
        redo: () => undoManager.redo() !== null,
        boundary: () => undoManager.stopCapturing(),
      }}
      extensions={[
        collab({ text, undoManager, awareness }),
        EditorState.allowMultipleSelections.of(true),
        mode === "formatted" ? imageExtension() : [],
      ]}
      onReady={(controller) => {
        props.person.view = controller.view;
      }}
    />
  );
}

const view = ({ view }: Person) => {
  if (!view) throw new Error("The editor is not ready.");
  return view;
};
const placeOf = (text: string, offset: number) => {
  const at = view(ada).state.doc.toString().indexOf(text);
  if (at < 0) throw new Error(`"${text}" is not in the text.`);
  return at + offset;
};

const twoPeople = {
  /** CodeMirror takes Cmd on a Mac and Ctrl elsewhere for a second caret. */
  secondCaretKey: () => (/Mac/.test(navigator.platform) ? "Meta" : "Control"),
  ready: () => !!ada.view && !!grace.view && ada.view.dom.getBoundingClientRect().height > 0,
  text: () => view(ada).state.doc.toString(),
  /** The point of the window where Ada sees the letter `offset` letters into `text`. */
  point: (text: string, offset: number) => {
    // CodeMirror knows only the edges of a drawn table, so its cells and its open source are read from the page.
    const walker = document.createTreeWalker(view(ada).contentDOM, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(text) ?? -1;
      if (start < 0 || !node.parentElement?.closest("table, .k2b-ste-field, .k2b-ste-table-source")) continue;
      const range = document.createRange();
      range.setStart(node, start + offset);
      range.setEnd(node, start + offset + 1);
      const box = range.getBoundingClientRect();
      return { x: box.left, y: (box.top + box.bottom) / 2 };
    }
    const at = view(ada).coordsAtPos(placeOf(text, offset), 1);
    if (!at) throw new Error(`"${text}" is not drawn.`);
    return { x: at.left, y: (at.top + at.bottom) / 2 };
  },
  /** What Ada has selected, each range as its letters; "" is a caret. */
  selected: () => view(ada).state.selection.ranges.map(({ from, to }) => view(ada).state.sliceDoc(from, to)),
  select: (text: string) => {
    const from = placeOf(text, 0);
    view(ada).focus();
    view(ada).dispatch({ selection: { anchor: from, head: from + text.length } });
  },
  /** Opens the Markdown of Ada's table in the small editor that stands in the table's place. */
  openTableSource: () => {
    const table = view(ada).contentDOM.querySelector<HTMLElement>(".k2b-ste-table");
    if (!table) throw new Error("There is no drawn table.");
    editTableSource(view(ada), table);
  },
  /** What the browser has selected, such as in the cell of a drawn table. */
  selectedInPage: () => String(getSelection()),
  /** The Markdown in the open source of the table. */
  tableSource: () => Array.from(document.querySelectorAll(".k2b-ste-table-source .cm-line"), (line) => line.textContent).join("\n"),
  /** Grace writes `insert` right before `text`. */
  graceWrites: (text: string, insert: string) => {
    const at = view(grace).state.doc.toString().indexOf(text);
    if (at < 0) throw new Error(`"${text}" is not in Grace's text.`);
    view(grace).dispatch({ changes: { from: at, insert }, userEvent: "input.type" });
  },
};
declare global {
  interface Window {
    twoPeople: typeof twoPeople;
  }
}
window.twoPeople = twoPeople;

const root = document.getElementById("root");
if (!root) throw new Error("steady-press: #root is missing");
render(
  () => (
    <LocaleProvider locale="en">
      <div style={{ padding: "16px" }}>
        <Text person={ada} label="Ada" />
        <hr />
        <Text person={grace} label="Grace" />
      </div>
    </LocaleProvider>
  ),
  root,
);
