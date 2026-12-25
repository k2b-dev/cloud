import { onCleanup, onMount } from "solid-js";

/**
 * Empties what must not stay in a page that a person leaves. The browser may keep the whole page to show it again on
 * "Back", with every field as it was, so a tool with keys or passwords forgets them on the way out.
 */
export const forgetOnLeave = (forget: () => void) =>
  onMount(() => {
    addEventListener("pagehide", forget);
    onCleanup(() => removeEventListener("pagehide", forget));
  });
