import { type Accessor, createMemo } from "solid-js";

/** Keep only layout numbers before a source change replaces the port's result. */
export function pendingLayout(source: Accessor<unknown>, pending: Accessor<boolean>) {
  let root: HTMLElement | undefined;
  const shape = createMemo<{ width: number; columns: number[]; times: number[]; heights: number[]; noteHeight: number }>(
    (previous) => {
      source();
      pending();
      const table = root?.querySelector("table");
      if (!table?.isConnected || table.hasAttribute("data-loading")) return previous;
      const columns = [...table.querySelectorAll("thead th")].map((cell) => cell.getBoundingClientRect().width);
      const times = [...root!.querySelectorAll(".fa-prow .fa-time")].map((cell) => cell.getBoundingClientRect().width);
      const heights = [...table.querySelectorAll("tbody tr:not([data-day])")].map((row) => row.getBoundingClientRect().height);
      const width = table.getBoundingClientRect().width;
      const available = table.parentElement?.clientWidth ?? 0;
      return {
        // A fitting table follows its container after a resize; only intrinsic overflow needs a minimum.
        width: width === 0 ? previous.width : width > available + 1 ? width : 0,
        columns: columns.some((width) => width > 0) ? columns : previous.columns,
        times: times.some((width) => width > 0) ? times : previous.times,
        heights: heights.some((height) => height > 0) ? heights : previous.heights,
        noteHeight: root?.querySelector(".fa-lnote")?.getBoundingClientRect().height ?? 0,
      };
    },
    { width: 0, columns: [], times: [], heights: [], noteHeight: 0 },
  );
  return {
    // A root that leaves with its rows (a dialog's table behind a Show) stays known: its owner is disposed before the
    // DOM changes, so the rows it showed are still measured in that update; a detached table is never measured.
    ref: (node: HTMLElement) => {
      root = node;
    },
    shape,
  };
}
