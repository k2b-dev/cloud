import { onMount } from "solid-js";
import { fitPicture } from "./fit";

/** Shrinks the pictures of a component index until each shows its whole example. */
export default function FitPictures() {
  onMount(() => {
    for (const picture of document.querySelectorAll<HTMLElement>(".ui-component-sample > .ui-demo__picture")) fitPicture(picture);
  });
  return <span hidden />;
}
