import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";

/**
 * A small picture from an address of the caller. Its request ends when nobody has the place in sight any more. Safari
 * loads an image to its end, whatever happens to its element, so the page fetches the file itself.
 */
export const SmallPicture = (props: { address: string; onArrived?: (image: HTMLImageElement) => void; onFailed: () => void }) => {
  const [picture, setPicture] = createSignal<string>();
  const show = (next?: string) => {
    const before = untrack(picture);
    setPicture(next);
    if (before) URL.revokeObjectURL(before);
  };
  const load = async (address: string, signal: AbortSignal) => {
    try {
      const response = await fetch(address, { signal });
      if (!response.ok) throw new Error(`The small picture came with status ${response.status}`);
      const file = await response.blob();
      if (!signal.aborted) show(URL.createObjectURL(file));
    } catch {
      if (!signal.aborted) props.onFailed();
    }
  };
  createEffect(() => {
    const end = new AbortController();
    onCleanup(() => end.abort());
    // The one before stays until another address has delivered.
    void load(props.address, end.signal);
  });
  onCleanup(() => show());
  return (
    <Show when={picture()}>
      {(picture) => (
        <img
          src={picture()}
          alt=""
          decoding="async"
          draggable={false}
          onLoad={({ currentTarget }) => props.onArrived?.(currentTarget)}
          onError={() => props.onFailed()}
        />
      )}
    </Show>
  );
};
