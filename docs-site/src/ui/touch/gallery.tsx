import { ImageButton, Lightbox } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { pictures } from "./pictures";
import type { Item } from "./stock";

/** The same item stays on screen under the viewer. */
export function Gallery(props: { item: Item }) {
  const photos = createMemo(() => pictures(props.item));
  const [index, show] = createSignal<number>();
  return (
    <>
      <ImageButton
        src={photos()[0].src}
        ratio="4/3"
        label={photos().length > 1 ? "View photo +" + (photos().length - 1) + " more" : "Enlarge image"}
        remaining={photos().length - 1}
        onClick={() => show(0)}
      />
      <Show when={index() !== undefined}>
        <Lightbox items={photos()} index={index() ?? 0} onIndexChange={show} onClose={() => show(undefined)} renderers={null} />
      </Show>
    </>
  );
}
