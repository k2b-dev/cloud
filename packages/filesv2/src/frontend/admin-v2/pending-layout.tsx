import { type Accessor, createMemo, For, type JSX } from "solid-js";

type Shape = { at: number; heights: number[]; noteHeight: number };
const fresh = (at: number): Shape => ({ at, heights: [], noteHeight: 0 });

/** Keep only dimensions across a source change. No names or actions survive in the loading state. */
export function pendingLayout(source: Accessor<unknown>, pending: Accessor<boolean>) {
  let root: HTMLElement | undefined;
  const shape = createMemo<Shape>(
    (previous) => {
      source();
      pending();
      const at = typeof window === "undefined" ? 0 : window.innerWidth;
      if (previous.at !== at) previous = fresh(at);
      if (!root?.isConnected || root.querySelector(".fa-pending-event")) return previous;
      const rows = root.querySelectorAll('.fa-events > [data-k2-part="Digest"] > [data-k2-part="Digest.Entry"]');
      const heights = [...rows].map((row) => row.getBoundingClientRect().height);
      if (!heights.some(Boolean)) return previous;
      return { at, heights, noteHeight: root.querySelector(".fa-lnote")?.getBoundingClientRect().height ?? 0 };
    },
    fresh(typeof window === "undefined" ? 0 : window.innerWidth),
  );
  return {
    ref: (node: HTMLElement) => {
      root = node;
    },
    shape,
  };
}

export function PendingRows(props: { count: number; heights?: readonly number[]; children: () => JSX.Element }) {
  return (
    <For each={Array.from({ length: props.count }, (_, index) => index)}>
      {(index) => (
        <div class="fa-pending-event" style={{ height: props.heights?.[index] ? `${props.heights[index]}px` : undefined }}>
          {props.children()}
        </div>
      )}
    </For>
  );
}
