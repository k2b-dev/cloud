import { Button, Dialog, openDialog, Text } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { EditorMessages } from "./messages";
import type { EditorPhoto, PhotoKey } from "./photos";
import { isSave } from "./shortcuts";
import { TilePicture } from "./TilePicture";
import type { Thumbs } from "./thumbs";

type Question = {
  t: () => EditorMessages;
  /** The photos that are not saved. */
  photos: readonly PhotoKey[];
  text: string;
  pictures: { find: (key: PhotoKey) => EditorPhoto | undefined; thumbs: Thumbs };
  /** Stores them, and says whether all of them are stored. It begins with no other photo once nobody waits for it. */
  store: (isWaiting: () => boolean) => Promise<boolean>;
};
/** So many small pictures have room. With more photos, the last place says how many are not shown. */
const places = 4;

const SaveFirst = (props: Question & { answer: (mayLeave: boolean) => void }) => {
  // Nothing of it changes while the question is open.
  const { t, photos, pictures } = props;
  const [isSaving, setSaving] = createSignal(false);
  const shown = photos.length > places ? photos.slice(0, places - 1) : photos;
  let small!: HTMLDivElement;
  let isOpen = true;
  const answer = (mayLeave: boolean) => {
    isOpen = false;
    props.answer(mayLeave);
  };
  const save = async () => {
    if (isSaving()) return;
    setSaving(true);
    const isStored = await props.store(() => isOpen);
    // Where a save failed, the editor says so, and offers another try.
    if (isOpen) answer(isStored);
  };
  onMount(() => {
    const press = (event: KeyboardEvent) => {
      if (!isSave(event)) return;
      event.preventDefault();
      if (!event.repeat) void save();
    };
    window.addEventListener("keydown", press, true);
    onCleanup(() => window.removeEventListener("keydown", press, true));
  });
  return (
    <Dialog
      open
      title={t().saveFirst}
      // Escape goes back to the photo. A press beside the question does nothing.
      dismissible={false}
      onOpenChange={(open) => !open && answer(false)}
      firstFocus={() => small.closest(".k2-dialog")?.querySelector<HTMLElement>('.k2-btn[data-variant="primary"]') ?? undefined}
      foot={
        <>
          {/* It is there while a save runs, however long the caller takes. That save goes on, and no other one begins. */}
          <Button onClick={() => answer(false)}>{t().discardCancel}</Button>
          <Button danger disabled={isSaving()} onClick={() => answer(true)}>
            {t().discardConfirm}
          </Button>
          <Button variant="primary" icon="device-floppy" busy={isSaving()} onClick={() => void save()}>
            {t().save}
          </Button>
        </>
      }
    >
      <Text>{props.text}</Text>
      <div ref={small} class="luma-asked" aria-hidden="true">
        <For each={shown}>
          {(photo) => (
            <span>
              <TilePicture photo={photo} pictures={pictures} />
            </span>
          )}
        </For>
        <Show when={photos.length > shown.length}>
          <span>+{photos.length - shown.length}</span>
        </Show>
      </div>
    </Dialog>
  );
};

/** Asks before edits are lost where the caller can store them. Resolves to true when the person may leave. */
export const askToSaveFirst = (question: Question, locale: string): Promise<boolean> =>
  openDialog<boolean>((answer) => <SaveFirst {...question} answer={answer} />, locale);
