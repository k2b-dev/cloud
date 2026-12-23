import { lightboxRenderers } from "@k2b/ui";
import { Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";

/** A selection rests this long before its file is read, so going through a folder with the arrow keys reads nothing. */
const SETTLE_MS = 150;

/** One file as the Lightbox shows it in place, once its selection rests. */
export function SmallViewer(props: { item: LightboxItem; onOpen: () => void; onPageChange: (page: number) => void }) {
  const [rested, setRested] = createSignal(false);
  onMount(() => {
    const timer = setTimeout(() => setRested(true), SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Show when={rested()}>
      <Lightbox
        embedded
        compact
        renderers={lightboxRenderers}
        items={[props.item]}
        onOpen={props.onOpen}
        onPageChange={props.onPageChange}
      />
    </Show>
  );
}
