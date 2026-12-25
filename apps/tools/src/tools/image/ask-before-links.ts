import { onCleanup, onMount } from "solid-js";

/**
 * Asks in the page before a link leads away, because Safari on the phone never asks when a page is left. `leave` asks, and
 * closes the photo if the person agrees, so that the browser does not ask a second time.
 */
export const askBeforeLinks = (open: () => boolean, leave: () => Promise<boolean>) =>
  onMount(() => {
    const clicked = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      if (!open()) return;
      event.preventDefault();
      void leave().then((agreed) => {
        if (agreed) location.assign(link.href);
      });
    };
    document.addEventListener("click", clicked, true);
    onCleanup(() => document.removeEventListener("click", clicked, true));
  });
