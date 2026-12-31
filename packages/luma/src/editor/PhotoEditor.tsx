import { Button, Failed, Text } from "@k2b/ui/v2";
import { createMemo, onCleanup, onMount, Show } from "solid-js";
import { Editor } from "./Editor";
import { openingText } from "./errors";
import { useMessages } from "./messages";
import { NotSaved } from "./NotSaved";
import type { EditorPhoto, PhotoKey } from "./photos";
import { createPictures, type SavePhoto } from "./pictures";
import { Strip } from "./Strip";
import { createStripRoom } from "./stripRoom";

/** What the caller can ask an open editor. */
export type PhotoEditorHandle = {
  /**
   * Whether the editor may go away now. With unsaved edits in any photo, or while one is saved, it asks the person, and
   * resolves to false if they stay. Call it before you close the place around the editor.
   */
  mayLeave: () => Promise<boolean>;
};
export type PhotoEditorProps = {
  /**
   * The photos to edit, at least one. With more than one, a strip shows all of them. A photo is either there with its file,
   * or the editor loads it when a person opens it. The list may change: before a photo leaves it, the editor asks if
   * something would be lost.
   */
  photos: readonly EditorPhoto[];
  /** The photo that is open first: its `id`, or its `source`. Without it, or if `photos` does not have it, it is the first one. */
  first?: PhotoKey;
  /**
   * Stores a photo in its full size, in its own format and under its name. With it, "Save" stands at the top. Without it, there
   * is no such button, and an export counts as the save. `photo` says which one it is, which need not be the one that is open by
   * then. The editor waits for the promise. If it rejects, the editor shows the message of the error to the person, keeps the
   * edits and offers another try. The signal ends when the editor or the photo goes away.
   */
  onSave?: SavePhoto;
  /** Shows a way to close, and is called when the person takes it and agreed to what would be lost. */
  onClose?: () => void;
  /** Shows a way to add photos. Put the ones that the person chooses into `photos`. */
  onAdd?: () => void;
  /** The person kept the edits of a photo that is no longer in `photos`. Set `photos` back to these. */
  onPhotosKept?: (photos: readonly EditorPhoto[]) => void;
  ref?: (handle: PhotoEditorHandle) => void;
};

/** Lets a person crop, adjust and mark photos, hands them to the caller to be stored, and gives the person files. It fills the place it stands in. */
export const PhotoEditor = (props: PhotoEditorProps) => {
  const t = useMessages();
  const pictures = createPictures(
    {
      photos: () => props.photos,
      first: () => props.first,
      onSave: () => props.onSave,
      onKept: (photos) => props.onPhotosKept?.(photos),
    },
    t,
  );
  const room = createStripRoom();
  const { shown, mayLeave } = pictures;
  /** The photo in sight, or what stands there while one loads. */
  const inSight = createMemo(() => {
    const { edits, standIn } = shown();
    if (edits) return { edits };
    return standIn && { edits: standIn.edits, standIn };
  });
  const close = async () => {
    if (await mayLeave()) props.onClose?.();
  };
  let section!: HTMLElement;
  onMount(() => {
    props.ref?.({ mayLeave });
    // Without a picture nobody measures the bar, so the strip takes the whole width once the place has another one.
    const watch = new ResizeObserver(() => {
      if (!inSight() && section.clientWidth !== room.taken().width) room.measure({ left: 0, right: 0, width: 0 });
    });
    watch.observe(section);
    onCleanup(() => watch.disconnect());
  });
  const several = () => pictures.keys().length > 1 || props.onAdd !== undefined;
  /** Without a picture in sight, the strip is the way to another one, wherever it has room. Before the first one, nobody needs it. */
  const wasOpened = createMemo<boolean>(
    (before) => before || (shown().key !== undefined && (!shown().opening || inSight() !== undefined)),
    false,
  );
  const hasStrip = () => several() && wasOpened() && (room.beside() || !inSight());
  const name = () => pictures.find(shown().key)?.name;

  return (
    <section ref={section} class="luma" aria-label={name() ? t().editorOf({ name: name()! }) : t().editor}>
      <Show when={inSight()}>
        {(inSight) => (
          <Editor
            edits={inSight().edits}
            standIn={inSight().standIn}
            pictures={pictures}
            room={room}
            name={name()}
            waits={shown().opening ?? false}
            several={several()}
            onAdd={props.onAdd}
            close={props.onClose ? () => void close() : undefined}
          />
        )}
      </Show>
      <Show when={shown().opening && !shown().standIn}>
        <div class="luma-opening" data-over={shown().edits ? "" : undefined} role="status">
          <Text>{t().opening}</Text>
        </div>
      </Show>
      <Show when={shown().failure}>
        {(failure) => (
          <div class="luma-opening">
            <NotSaved pictures={pictures} />
            {/* Its own box, because the message would take the whole height and push the way out to the bottom. */}
            <div>
              <Failed text={openingText(t(), failure())} onRetry={() => void pictures.retry()} />
            </div>
            <Show when={props.onClose}>
              <Button variant="ghost" onClick={() => void close()}>
                {t().close}
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={hasStrip()}>
        <div
          class="k2b-overlay-surface luma-strip-beside"
          style={room.beside() ? { "--luma-left": `${room.taken().left}px`, "--luma-right": `${room.taken().right}px` } : undefined}
        >
          <Strip pictures={pictures} onAdd={props.onAdd} />
        </div>
      </Show>
    </section>
  );
};
