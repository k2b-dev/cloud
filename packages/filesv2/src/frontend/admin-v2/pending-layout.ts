import { type Accessor, createMemo } from "solid-js";

/** Keep only layout numbers before a source change replaces the port's result. */
export function pendingLayout(source: Accessor<unknown>, pending: Accessor<boolean>) {
  let root: HTMLElement | undefined;
  const shape = createMemo<{ columns: number[]; times: number[] }>(
    (previous) => {
      source();
      pending();
      const table = root?.querySelector("table");
      if (!table?.isConnected || table.hasAttribute("data-loading")) return previous;
      const columns = [...table.querySelectorAll("thead th")].map((cell) => cell.getBoundingClientRect().width);
      const times = [...root!.querySelectorAll(".fa-prow .fa-time")].map((cell) => cell.getBoundingClientRect().width);
      return {
        columns: columns.some((width) => width > 0) ? columns : previous.columns,
        times: times.some((width) => width > 0) ? times : previous.times,
      };
    },
    { columns: [], times: [] },
  );
  return {
    ref: (node: HTMLElement) => {
      root = node;
    },
    shape,
  };
}
