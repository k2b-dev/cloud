import { createSignal, type JSX, onCleanup, onMount } from "solid-js";

export type PaneNameProps = {
  /** The name of the open object, such as the title of a task: it shows once the object's head scrolled away. */
  name: string;
  /** What the place shows while the object's head is in sight, such as "4 von 12"; nothing by default. */
  children?: JSX.Element;
};

/**
 * The name of an open object in its pane's head (in the head `Bar`'s `start`): while the object's own head, the first
 * part of the pane's content, is in sight, the place shows `children`; once it scrolled away, the name, cut with "…".
 * Both share one place, so the head never moves and keeps its line (the pane's head is pinned already). The name is
 * there for assistive technology only while it shows; the object's head names it before.
 */
export const PaneName = (props: PaneNameProps) => {
  const [away, setAway] = createSignal(false);
  let place: HTMLSpanElement | undefined;
  onMount(() => {
    const scroller = place?.closest(".k2-pane")?.querySelector<HTMLElement>(":scope > .k2-scroll");
    // the first part with a box of its own: an island's wrapper (`display: contents`) is looked through
    let first = scroller?.firstElementChild ?? null;
    while (first && getComputedStyle(first).display === "contents") first = first.firstElementChild;
    if (!scroller || !first || typeof IntersectionObserver === "undefined") return;
    // away once the first part is wholly above the top of the column
    const sight = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        setAway(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0) + 1);
      },
      { root: scroller },
    );
    sight.observe(first);
    onCleanup(() => sight.disconnect());
  });
  return (
    <span ref={place} class="k2-pane-name" data-k2-part="PaneName" data-away={away() ? "" : undefined}>
      <span class="k2-pane-name-rest">{props.children}</span>
      <span class="k2-pane-name-text" title={props.name}>
        {props.name}
      </span>
    </span>
  );
};
