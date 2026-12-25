import { onMount } from "solid-js";
import { createPreview, type Drawing, type Preview } from "./preview";

/** A canvas that always shows the present state. It is decoration for assistive technology; the stage has the name. */
export const Picture = (props: Omit<Drawing, "canvas"> & { ref?: (preview: Preview) => void }) => {
  let canvas!: HTMLCanvasElement;
  const { ref, ...drawing } = props;
  onMount(() => {
    const preview = createPreview({ ...drawing, canvas });
    ref?.(preview);
  });
  return <canvas ref={canvas} class="luma-canvas" aria-hidden="true" />;
};
