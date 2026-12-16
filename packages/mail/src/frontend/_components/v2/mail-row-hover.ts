import { phoneQuery } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";

/** Keep row actions visible on phones and wherever a pointer cannot hover. */
export function useMailRowHover() {
  const [hover, setHover] = createSignal(false);
  onMount(() => {
    const mouse = window.matchMedia("(hover: hover) and (pointer: fine)");
    const phone = window.matchMedia(phoneQuery);
    const update = () => setHover(mouse.matches && !phone.matches);
    update();
    for (const media of [mouse, phone]) {
      media.addEventListener("change", update);
      onCleanup(() => media.removeEventListener("change", update));
    }
  });
  return hover;
}
