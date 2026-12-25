import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { createPreview, type Drawing, type Preview } from "./preview";

/**
 * A canvas that always shows the present state, and over it a second one with every pixel of the `section` that a person
 * looks at closely. It is decoration for assistive technology; the stage has the name.
 */
export const Picture = (props: Omit<Drawing, "canvas" | "detail"> & { ref?: (preview: Preview) => void }) => {
  let canvas!: HTMLCanvasElement;
  const [detail, setDetail] = createSignal<HTMLCanvasElement>();
  const { ref, ...drawing } = props;
  onMount(() => {
    const preview = createPreview({ ...drawing, canvas, detail });
    ref?.(preview);
  });
  return (
    <>
      <canvas ref={canvas} class="luma-canvas" aria-hidden="true" />
      <Show when={drawing.section?.()}>
        {(section) => (
          <canvas
            ref={(element) => {
              setDetail(element);
              onCleanup(() => setDetail(undefined));
            }}
            class="luma-canvas luma-detail"
            aria-hidden="true"
            style={{
              left: `${section().x * 100}%`,
              top: `${section().y * 100}%`,
              width: `${section().width * 100}%`,
              height: `${section().height * 100}%`,
            }}
          />
        )}
      </Show>
    </>
  );
};
