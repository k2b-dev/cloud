import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createEffect, Show, untrack } from "solid-js";
import { markdownActions } from "./actions";
import { Editor } from "./Editor";
import { createEditor } from "./editor-state";
import { Toolbar } from "./Toolbar";

/** Bold text gets a class of its own, so the field's styles give it the weight of bold in Prose (field.css). */
const strong = syntaxHighlighting(HighlightStyle.define([{ tag: tags.strong, class: "k2-mdfield-strong" }]));

const gap = Decoration.line({ class: "k2-mdfield-gap" });
const item = Decoration.line({ class: "k2-mdfield-li" });
const marker = Decoration.mark({ class: "k2-mdfield-marker" });

/**
 * The blocks in the places Prose gives them (field.css): an empty line between blocks is Prose's gap of 8 px, and a
 * list item's line has the list's indent with its marker ("1. ", "- ") hanging before the text, as a list marker does.
 */
const blocks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state))
        this.decorations = this.build(update.view);
    }
    build(view: EditorView) {
      const { state } = view;
      const out: Range<Decoration>[] = [];
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to; ) {
          const line = state.doc.lineAt(pos);
          if (!line.text.trim()) out.push(gap.range(line.from));
          pos = line.to + 1;
        }
        syntaxTree(state).iterate({
          from,
          to,
          enter: (node) => {
            if (node.name !== "ListItem") return;
            const mark = node.node.getChild("ListMark");
            if (!mark) return;
            out.push(item.range(state.doc.lineAt(node.from).from));
            const end = state.sliceDoc(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to;
            out.push(marker.range(mark.from, end));
          },
        });
      }
      return Decoration.set(out, true);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const fieldType = [strong, blocks];

/**
 * The editing half of `MarkdownField` (`field.tsx`), loaded with its first edit: the formatting bar where the field's
 * dimmed bar stood, and the editor in the frame's place. It starts with the field's value and the selection of the
 * textarea it replaces, takes the focus only if that textarea had it, follows the host's value (such as after
 * "Discard") without echoing it back, and takes no input while `readOnly`.
 */
export function FieldEditor(props: {
  label: string;
  toolbar: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength: number;
  readOnly: boolean;
  /** Ctrl or Cmd with Enter, before any other use of the keys; without it the keys go on to the editor. */
  onSubmit?: () => void;
  locale: string;
  /** A host with its own actions can insert text where the person left the caret. */
  onInsertReady?: (insert: (text: string) => void) => void;
  /** The selection it starts with, in the Markdown. */
  selection: { anchor: number; head: number };
  /** Whether it takes the focus: the textarea it replaces had it. */
  focus: boolean;
  /** How far the text was scrolled before: the editor starts there. */
  scrollTop: number;
}) {
  const editor = createEditor();
  const actions = markdownActions(editor, props.locale);
  let view: EditorView | undefined;
  let frame: HTMLDivElement | undefined;
  let following = false;
  /** Brings the host's value into the editor as the smallest change, so the caret and the rest of the text stay. */
  const follow = (next: string) => {
    if (!view) return;
    const current = view.state.doc.toString();
    if (next === current) return;
    let from = 0;
    while (from < next.length && from < current.length && next[from] === current[from]) from++;
    let end = current.length;
    let nextEnd = next.length;
    while (end > from && nextEnd > from && current[end - 1] === next[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
    following = true;
    try {
      view.dispatch({ changes: { from, to: end, insert: next.slice(from, nextEnd) } });
    } finally {
      following = false;
    }
  };
  createEffect(() => follow(props.value));
  const submit = Prec.highest(
    keymap.of([
      {
        key: "Mod-Enter",
        run: () => {
          const send = props.onSubmit;
          if (!send) return false;
          send();
          return true;
        },
      },
    ]),
  );
  return (
    <>
      <Show when={props.toolbar}>
        <Toolbar
          editor={editor}
          class="k2-mdfield-bar k2-mdfield-tools"
          groups={[
            { items: [actions.bold, actions.italic, actions.code, actions.link] },
            { items: [actions.heading1, actions.heading2, actions.heading3] },
            { items: [actions.bulletList, actions.numberedList, actions.quote] },
          ]}
        />
      </Show>
      {/* Reading text while written: the type of Prose, so it keeps the lines it had while read. */}
      <div ref={frame} class="k2-mdfield-edit" data-k2-prose="">
        <Editor
          editor={editor}
          label={props.label}
          extensions={[fieldType, submit]}
          initialValue={untrack(() => props.value)}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          readOnly={props.readOnly}
          mode="formatted"
          toolbar={false}
          onChange={(text) => {
            if (!following) props.onChange(text);
          }}
          onReady={(controller) => {
            view = controller.view;
            // a value that changed while the editor started
            follow(untrack(() => props.value));
            const ready = controller.view;
            props.onInsertReady?.((text) => {
              if (props.readOnly || ready.composing || !ready.dom.isConnected) return;
              // Match the native textarea. A refused action has no typed text to recover.
              const change = ready.state.replaceSelection(text);
              if (ready.state.changes(change.changes ?? []).newLength <= Math.max(ready.state.doc.length, props.maxLength)) {
                ready.dispatch(change, { scrollIntoView: true, userEvent: "input" });
              }
              ready.focus();
            });
            const { anchor, head } = props.selection;
            const top = props.scrollTop;
            const focus = props.focus;
            // The editor shows only once it stands (its host is hidden until then): place the selection and focus after.
            queueMicrotask(() => {
              if (!ready.dom.isConnected) return;
              const length = ready.state.doc.length;
              // the text stays where it stood: no scroll to the caret (typing brings it into view)
              ready.dispatch({ selection: EditorSelection.single(Math.min(anchor, length), Math.min(head, length)) });
              if (focus) ready.contentDOM.focus({ preventScroll: true });
              if (frame) frame.scrollTop = top;
            });
          }}
        />
      </div>
    </>
  );
}
