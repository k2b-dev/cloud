import { createSignal, onMount, Show } from "solid-js";

/**
 * The picture of a thing in a row, over its sign in the same box. One that does not come leaves the row again, so the
 * sign stands alone and nobody sees a broken picture.
 */
export function RowPicture(props: { src?: string }) {
  const [missing, setMissing] = createSignal<string>();
  return (
    <Show when={props.src !== missing() && props.src}>
      {(src) => (
        <img
          ref={(image) =>
            // One that failed before the page became interactive reported its error to nobody.
            onMount(() => {
              if (image.complete && image.naturalWidth === 0) setMissing(props.src);
            })
          }
          src={src()}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setMissing(props.src)}
        />
      )}
    </Show>
  );
}
