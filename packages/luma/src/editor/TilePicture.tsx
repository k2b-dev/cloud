import { Icon } from "@k2b/ui/v2";
import { createMemo, createRenderEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { EditorPhoto, PhotoKey } from "./photos";
import { SmallPicture } from "./SmallPicture";
import type { Thumbs } from "./thumbs";

/** The small picture of a photo that is there. It is drawn from the file. */
const DrawnPicture = (props: { source: Blob; thumbs: Thumbs }) => {
  const { source, thumbs } = props;
  onMount(() => thumbs.see(source, true));
  onCleanup(() => thumbs.see(source, false));
  /** The same small picture may stand in two places at once, so each one draws its own copy. */
  const copy = (from: HTMLCanvasElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = from.width;
    canvas.height = from.height;
    canvas.getContext("2d")?.drawImage(from, 0, 0);
    return canvas;
  };
  return (
    <Show keyed when={thumbs.of(source)}>
      {(small) => (small === "failed" ? <Icon name="photo-off" /> : copy(small))}
    </Show>
  );
};
/** The small picture that the caller has. Its place stays quiet where there is none. */
const GivenPicture = (props: { address?: string }) => {
  const [isFailed, setFailed] = createSignal(false);
  // The same address in a new list changes nothing. Another one, such as after a save, is another try.
  const address = createMemo(() => props.address);
  createRenderEffect(on(address, () => setFailed(false), { defer: true }));
  return (
    <Show when={!isFailed() && address()} fallback={<Icon name="photo" />}>
      {(address) => <SmallPicture address={address()} onFailed={() => setFailed(true)} />}
    </Show>
  );
};

/** The small picture of a photo, without its edits: the one that the caller has, or one drawn from the file that is there. */
export const TilePicture = (props: { photo: PhotoKey; pictures: { find: (key: PhotoKey) => EditorPhoto | undefined; thumbs: Thumbs } }) => {
  // Neither changes for a picture.
  const { photo: key, pictures } = props;
  /** The address, as long as the photo is in the list. */
  const thumbnail = () => {
    const photo = pictures.find(key);
    return photo?.source ? undefined : photo?.thumbnail;
  };
  return typeof key === "string" ? <GivenPicture address={thumbnail()} /> : <DrawnPicture source={key} thumbs={pictures.thumbs} />;
};
