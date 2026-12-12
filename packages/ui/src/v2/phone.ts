import { createSignal, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";

// Its own module, so a part that only asks whether the window is a phone loads nothing else with it.

/**
 * The phone of v2: every width below 1024 px, the one query v2.css lays out the phone with. A width between 1023 and
 * 1024 px at a zoom is no gap: there is no second query that could miss it.
 */
export const phoneQuery = "not all and (min-width: 1024px)";

/**
 * Whether the window is the v2 phone, following it as the window changes. False on the server; in the browser it is
 * known from the first render, so a dialog, a popover's panel or a menu on the phone is a sheet from its first render
 * on. Where the server's markup already depends on it (an island that hydrates), read it only in what the server does
 * not draw, such as a dialog, a menu or a handler, or start from `false` and follow it after the mount.
 */
export const usePhone = () => {
  const [phone, setPhone] = createSignal(!isServer && matchMedia(phoneQuery).matches);
  onMount(() => {
    const media = matchMedia(phoneQuery);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener("change", update);
    onCleanup(() => media.removeEventListener("change", update));
  });
  return phone;
};
