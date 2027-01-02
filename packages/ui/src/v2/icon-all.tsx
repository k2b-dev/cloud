import { For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { useVirtualRows } from "./behavior/virtual";

// What an icon picker loads once it opens: the names of all icons and the rows that draw only those in view.

export { iconNames } from "../icons/icon-names";

/** The height of a row, as `.k2-icons-cell` has it. */
const ROW = 64;

export const IconRows = (props: {
  count: number;
  row: (index: number) => JSX.Element;
  /** Gets what draws a row and brings it into view, and nothing once the rows are gone. */
  show: (show: ((row: number) => void) | undefined) => void;
}) => {
  let root: HTMLDivElement | undefined;
  const windowed = useVirtualRows({ count: () => props.count, height: () => ROW, root: () => root });
  let gone = false;
  // the rows find what they scroll in once they stand in the page
  onMount(() => queueMicrotask(() => !gone && props.show(windowed.scrollToIndex)));
  onCleanup(() => {
    gone = true;
    props.show(undefined);
  });
  const gap = (height: () => number) => (
    <Show when={height() > 0}>
      <div role="presentation" aria-hidden="true" style={{ height: `${height()}px` }} />
    </Show>
  );
  return (
    <div ref={root} role="rowgroup">
      <For each={windowed.indices()}>
        {(index) => (
          <>
            {gap(() => windowed.gap(index))}
            {props.row(index)}
          </>
        )}
      </For>
      {gap(windowed.tail)}
    </div>
  );
};
