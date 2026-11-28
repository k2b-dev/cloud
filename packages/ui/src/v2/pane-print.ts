/**
 * The print of a `Pane print` (layout.tsx loads this only for such a pane). From the browser's `beforeprint` to its
 * `afterprint`, which also comes when the print is cancelled, the pane marks the page (`data-k2-print` on the root)
 * and its way up to it (`data-k2-print-path`). The print rule of v2.css asks only these marks, so it opens each box on
 * the way and hides everything else without asking each element what it holds. Any print starts it: an app's "Print",
 * Ctrl+P, the browser's menu. The returned function ends the watch and takes the marks away.
 */
export const watchPanePrint = (pane: HTMLElement): (() => void) => {
  const root = document.documentElement;
  let way: Element[] = [];
  const unmark = () => {
    for (const node of way) node.removeAttribute("data-k2-print-path");
    way = [];
    root.removeAttribute("data-k2-print");
  };
  const mark = () => {
    unmark();
    for (let node = pane.parentElement; node && node !== root; node = node.parentElement) {
      node.setAttribute("data-k2-print-path", "");
      way.push(node);
    }
    root.setAttribute("data-k2-print", "");
  };
  window.addEventListener("beforeprint", mark);
  window.addEventListener("afterprint", unmark);
  return () => {
    window.removeEventListener("beforeprint", mark);
    window.removeEventListener("afterprint", unmark);
    unmark();
  };
};
