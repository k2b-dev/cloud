import { createMemo, For, onMount } from "solid-js";
import { isOrHoldsCurrent, NavEntry, type NavItem } from "./components";
import { custom } from "./marks";
import { createVirtualWindow } from "./virtual";

/**
 * The entries of a long group (a base with 1,000 tables): only those in view and a margin around them are in the
 * page, in the same window as a list of items (`createVirtualWindow`). Its own module: a `Nav` loads it only once a
 * group is longer than the server's first window and shows that window's entries itself until then (`NavLong`), so a
 * page whose groups are short pays nothing for it. Once it stands, it shows the current entry wherever it stands.
 */
export const NavWindow = (props: { items: readonly NavItem[] }) => {
  let box: HTMLDivElement | undefined;
  // one place per position, kept while the list changes, so an entry's place is made once
  const places: { index: number }[] = [];
  const at = createMemo(() => {
    for (let index = places.length; index < props.items.length; index++) places.push({ index });
    return places.slice(0, props.items.length);
  });
  // the current page (or the fold that holds it) always stays in the page
  const current = () => {
    const index = props.items.findIndex(isOrHoldsCurrent);
    return index < 0 ? undefined : String(index);
  };
  const view = createVirtualWindow({ items: at, key: (place) => String(place.index), pinned: current });
  onMount(() => {
    if (!box) return;
    view.mount(box);
    const shown = current();
    if (shown === undefined) return;
    view.reveal(shown);
    // the page itself inside its place (the last entry of an open fold), once the window's first render settled
    queueMicrotask(() => box?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" }));
  });
  return (
    <div ref={box} class="k2-nav-window" style={custom({ "--k2-before": `${view.before()}px`, "--k2-after": `${view.after()}px` })}>
      <For each={view.shown()}>
        {(place) => {
          // each entry in a place of its own, so an open fold counts with its entries
          const node = (
            <div class="k2-nav-place">
              <NavEntry item={props.items[place.index]!} />
            </div>
          );
          if (typeof Element !== "undefined" && node instanceof Element) view.observe(node, place);
          return node;
        }}
      </For>
    </div>
  );
};
