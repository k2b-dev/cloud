import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";

/** The sign stays this long after the last movement. */
const STAY_MS = 1200;
/** A scroll this soon after a finger, the wheel or a key is the person's, and so is what rolls on from it. */
const OWN_MS = 500;
/** These keys scroll a document; the others go to another file, which opens at its own place. */
const SCROLLS = /^(?:ArrowUp|ArrowDown|PageUp|PageDown|Home|End)$/;

/**
 * The page in view, while a person scrolls a document on a phone, where no tools name it. It is for the eyes alone: a
 * screen reader would read it at every page. A document that scrolls by itself, as at its opening, shows no sign.
 */
export const LightboxPageSign = (props: { stage: HTMLElement; page: number; pages: number }): JSX.Element => {
  const [shown, setShown] = createSignal(false);
  onMount(() => {
    const scope = new AbortController();
    const heard = { capture: true, passive: true, signal: scope.signal } as const;
    let moved = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const own = () => {
      moved = performance.now();
    };
    // a press in the file can take its scroll bar
    for (const type of ["touchmove", "wheel", "pointerdown"]) props.stage.addEventListener(type, own, heard);
    document.addEventListener("keydown", (event) => SCROLLS.test(event.key) && own(), heard);
    // a scroll does not bubble, so it is caught on its way down
    props.stage.addEventListener(
      "scroll",
      () => {
        if (performance.now() - moved > OWN_MS) return;
        moved = performance.now();
        setShown(true);
        clearTimeout(timer);
        timer = setTimeout(() => setShown(false), STAY_MS);
      },
      heard,
    );
    onCleanup(() => {
      scope.abort();
      clearTimeout(timer);
    });
  });
  return (
    <Show when={shown() && props.pages > 1}>
      <span class="k2-lightbox-sign" aria-hidden="true">
        {props.page + 1} / {props.pages}
      </span>
    </Show>
  );
};
