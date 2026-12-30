import { isComposingKey } from "@k2b/stdlib/browser";
import { createSignal, type JSX, onMount, sharedConfig } from "solid-js";
import { type MarkdownEditorProps, MarkdownFrame, type StartMarkdownEditing } from "./MarkdownFrame";
import { editorShortcut } from "./shortcut-keys";

/** The field before its editor is there: it takes text and keeps the room of the toolbar and the counts. */
const startPlainEditing: StartMarkdownEditing = (props, frame) => {
  const write = (text: string) => {
    frame.setValue(text);
    props.onValueChange?.(text);
  };
  // The server's field takes text before the page's script comes. What a person typed there is part of the text.
  if (sharedConfig.context)
    onMount(() => {
      const textarea = frame.textarea;
      if (textarea && textarea.value !== textarea.defaultValue) write(textarea.value);
    });
  return {
    root: { "data-plain": "" },
    control: {
      get placeholder() {
        return props.placeholder;
      },
      onInput: (event) => write(event.currentTarget.value),
      // On the element itself, so that the field hears Escape before a dialog around it does.
      "on:keydown": (event) => {
        if (isComposingKey(event) || event.defaultPrevented) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && props.onSubmit) props.onSubmit();
        // As in the editor: Escape leaves a field with suggestions and does not close the dialog around it.
        else if (event.key === "Escape" && (props.completions || props.abbreviations)) event.currentTarget.blur();
        else if (!editorShortcut(event)) return;
        event.preventDefault();
      },
    },
    toolbar: () => <div class="k2b-markdown-editor__toolbar" />,
    after: () =>
      props.disabled ? undefined : (
        <div class="k2b-markdown-editor__stats" aria-hidden="true" data-empty="true">
          &nbsp;
        </div>
      ),
  };
};

let loaded: StartMarkdownEditing | undefined;

/**
 * A Markdown editor that loads only when a page shows it. Until then, and for good when it cannot be loaded, the same
 * textarea is a plain field. Each new field asks once, so a failed load ends there and the next field may try again.
 */
export function MarkdownField(props: MarkdownEditorProps): JSX.Element {
  // The server draws the plain field, so the browser first draws the same over the server's markup.
  const [start, setStart] = createSignal((!sharedConfig.context && loaded) || startPlainEditing);
  onMount(() => {
    import("./MarkdownEditor").then(
      ({ startMarkdownEditing }) => {
        loaded = startMarkdownEditing;
        setStart(() => startMarkdownEditing);
      },
      () => undefined,
    );
  });
  return <MarkdownFrame {...props} start={start()} />;
}
