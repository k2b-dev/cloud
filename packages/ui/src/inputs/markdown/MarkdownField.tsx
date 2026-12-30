import { createSignal, type JSX, onCleanup, onMount, sharedConfig } from "solid-js";
import { type MarkdownEditorProps, MarkdownFrame, type StartMarkdownEditing } from "./MarkdownFrame";

let loaded: StartMarkdownEditing | undefined;

/**
 * A Markdown editor that loads only when a page shows it. Until then, and for good when it cannot be loaded, the same
 * textarea is a plain field. Each new field asks once, so a failed load ends there and the next field may try again.
 */
export function MarkdownField(props: MarkdownEditorProps): JSX.Element {
  // The server draws the plain field, so the browser first draws the same over the server's markup.
  const [start, setStart] = createSignal(sharedConfig.context ? undefined : loaded);
  onMount(() => {
    if (start()) return;
    let gone = false;
    onCleanup(() => {
      gone = true;
    });
    import("./MarkdownEditor").then(
      ({ startMarkdownEditing }) => {
        loaded = startMarkdownEditing;
        if (!gone) setStart(() => startMarkdownEditing);
      },
      () => undefined,
    );
  });
  return <MarkdownFrame {...props} start={start()} />;
}
