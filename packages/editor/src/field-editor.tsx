import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import { markdownActions } from "./actions";
import { Editor } from "./Editor";
import { createEditor } from "./editor-state";
import type { Spot } from "./field";
import { Toolbar } from "./Toolbar";

/** Bold text gets a class of its own, so the field's styles give it the weight of bold in Prose (field.css). */
const fieldType = syntaxHighlighting(HighlightStyle.define([{ tag: tags.strong, class: "k2-mdfield-strong" }]));

/** Where the clicked words stand in the Markdown: their `nth` occurrence, plus the offset in them. */
const placeOf = (markdown: string, spot: Spot | undefined) => {
  if (!spot) return;
  let index = -1;
  for (let found = 0; found <= spot.nth; found++) {
    index = markdown.indexOf(spot.text, index + 1);
    if (index < 0) return;
  }
  return index + Math.min(spot.offset, spot.text.length);
};

/**
 * The editing half of `MarkdownField` (`field.tsx`), loaded with its first edit: the formatting bar where the field's
 * dimmed bar stood, and the editor in the frame's place. It takes the focus at once, with the caret where the person
 * clicked (or at the end), and adds the keys typed while it loaded.
 */
export function FieldEditor(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength: number;
  locale: string;
  typed: string;
  spot?: Spot;
  onTaken: () => void;
}) {
  const editor = createEditor();
  const actions = markdownActions(editor, props.locale);
  return (
    <>
      <Toolbar
        editor={editor}
        class="k2-mdfield-bar k2-mdfield-tools"
        groups={[
          { items: [actions.bold, actions.italic, actions.code, actions.link] },
          { items: [actions.heading1, actions.heading2, actions.heading3] },
          { items: [actions.bulletList, actions.numberedList, actions.quote] },
        ]}
      />
      {/* Reading text while written: the type of Prose, so it keeps the lines it had while read. */}
      <div class="k2-mdfield-edit" data-k2-prose="">
        <Editor
          editor={editor}
          label={props.label}
          extensions={fieldType}
          initialValue={props.value}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          mode="formatted"
          toolbar={false}
          onChange={props.onChange}
          onReady={(controller) => {
            const view = controller.view;
            // The editor shows only once it stands (its host is hidden until then): place the caret and focus after.
            queueMicrotask(() => {
              if (!view.dom.isConnected) return;
              // The caret at the words the person clicked, found in the Markdown; else at the end.
              const at = placeOf(view.state.doc.toString(), props.spot) ?? view.state.doc.length;
              view.dispatch({
                ...(props.typed ? { changes: { from: at, insert: props.typed } } : {}),
                selection: EditorSelection.cursor(at + props.typed.length),
                scrollIntoView: true,
              });
              props.onTaken();
              view.focus();
            });
          }}
        />
      </div>
    </>
  );
}
