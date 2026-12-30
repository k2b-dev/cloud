import { onCleanup, onMount } from "solid-js";

/** A page that opens sooner needs no sign beside the page's own progress line. */
const SLOW_MS = 1_000;
const PLACES = "a, button, [role='option'], [role='menuitem'], .cm-link-open";

/**
 * Where the person pressed breathes quietly while the page behind it takes longer than a second. Only its opacity
 * changes, so nothing moves and the text around it stays as it is.
 */
export const followSlowPresses = () => {
  onMount(() => {
    const roots = [document.documentElement, ...document.querySelectorAll("[data-nav-shell]")];
    let pressed: { place: Element; at: number } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sign: Animation | undefined;
    let waiting = false;
    const pending = () => roots.some((root) => root.hasAttribute("data-nav-pending"));
    const stop = () => {
      waiting = false;
      clearTimeout(timer);
      sign?.cancel();
      sign = undefined;
    };
    const start = () => {
      stop();
      const press = pressed;
      // Back, Forward and pages that open by themselves have no pressed place.
      if (!press || performance.now() - press.at > SLOW_MS) return;
      waiting = true;
      timer = setTimeout(
        () => {
          const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          sign = press.place.animate(still ? { opacity: [0.55, 0.55] } : { opacity: [1, 0.45, 1] }, {
            duration: 1_400,
            iterations: Number.POSITIVE_INFINITY,
            easing: "ease-in-out",
          });
        },
        SLOW_MS - (performance.now() - press.at),
      );
    };
    const onClick = (event: MouseEvent) => {
      const place = event.target instanceof Element ? event.target.closest(PLACES) : null;
      pressed = place ? { place, at: performance.now() } : undefined;
      // Another note pressed while one still loads takes the sign with it.
      if (place && !place.matches("button") && pending()) start();
    };
    const observer = new MutationObserver(() => {
      if (!pending()) stop();
      // Words on their way to the server and the note after them are one wait.
      else if (!waiting) start();
    });
    for (const root of roots) observer.observe(root, { attributeFilter: ["data-nav-pending"] });
    document.addEventListener("click", onClick, true);
    onCleanup(() => {
      observer.disconnect();
      document.removeEventListener("click", onClick, true);
      stop();
    });
  });
};
