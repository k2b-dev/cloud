import { Button, Failed, Text } from "@k2b/ui/v2";
import { createSignal, Match, onMount, Show, Switch } from "solid-js";
import { Editor } from "./Editor";
import { openingText } from "./errors";
import { createLeave } from "./leave";
import { useMessages } from "./messages";
import type { EditorModel } from "./model";
import { createOpening } from "./opening";
import type { SaveHandler } from "./saving";

/** What the caller can ask an open editor. */
export type PhotoEditorHandle = {
  /**
   * Whether the editor may go away now. With unsaved edits, or while a picture is saved, it asks the person, and resolves
   * to false if they stay. Call it before you close the place around the editor.
   */
  mayLeave: () => Promise<boolean>;
};
export type PhotoEditorProps = {
  /** The photo to edit. Another one replaces it, after a question if something would be lost. */
  source: Blob;
  /** Name of the photo, to be shown. */
  name?: string;
  /**
   * The media type of the chosen file, where `source` is a picture that the caller made from it, such as a decoded HEIC
   * photo. The editor then offers and names formats as it does for the file itself.
   */
  originalType?: string;
  /**
   * Stores the finished picture. The editor waits for the promise. If it rejects, the editor shows the message of the
   * error to the person, keeps the edits and offers another try. The signal ends when the editor goes away.
   */
  onSave: SaveHandler;
  /** Shows a way to close, and is called when the person takes it and agreed to what would be lost. */
  onClose?: () => void;
  /** The person kept the edits of this photo instead of opening the new `source`. Set `source` back to it. */
  onSourceKept?: (source: Blob) => void;
  ref?: (handle: PhotoEditorHandle) => void;
};

/** Opens one photo, lets a person crop and adjust it, and hands the result to the caller. It fills the place it stands in. */
export const PhotoEditor = (props: PhotoEditorProps) => {
  const t = useMessages();
  const [model, setModel] = createSignal<EditorModel>();
  const mayLeave = createLeave(model, t);
  const { shown, retry } = createOpening(
    () => props.source,
    () => props.originalType,
    mayLeave,
    (source) => props.onSourceKept?.(source),
  );
  const close = async () => {
    if (await mayLeave()) props.onClose?.();
  };
  onMount(() => props.ref?.({ mayLeave }));
  return (
    <section class="luma" aria-label={props.name ? t().editorOf({ name: props.name }) : t().editor}>
      <Switch
        fallback={
          <div class="luma-opening" role="status">
            <Text>{t().opening}</Text>
          </div>
        }
      >
        <Match when={shown().opened} keyed>
          {(opened) => (
            <Editor
              {...opened}
              name={props.name}
              onSave={props.onSave}
              close={props.onClose ? () => void close() : undefined}
              onModel={setModel}
            />
          )}
        </Match>
        <Match when={shown().failure}>
          {(failure) => (
            <div class="luma-opening">
              {/* Its own box, because the message would take the whole height and push the way out to the bottom. */}
              <div>
                <Failed text={openingText(t(), failure())} onRetry={() => void retry()} />
              </div>
              <Show when={props.onClose}>
                <Button variant="ghost" onClick={() => void close()}>
                  {t().close}
                </Button>
              </Show>
            </div>
          )}
        </Match>
      </Switch>
    </section>
  );
};
