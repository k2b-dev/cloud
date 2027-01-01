import { MODAL } from "../internal/top-layer";

// Only the active viewer participates in the browser's synchronous print events. `turn` says whether this surface is the
// one to print, where a viewer holds a second document for a moment.
export function printSurface(container: HTMLElement, signal: AbortSignal, fill?: (paper: HTMLElement) => void, turn = () => true) {
  const output = document.createElement("section");
  output.className = "k2-lightbox-paper";
  output.hidden = true;
  const layout = document.createElement("style");

  const before = () => {
    if (!turn()) return;
    const dialog = container.closest("dialog");
    if (!dialog?.matches(MODAL) && !dialog?.contains(document.activeElement)) return;
    fill?.(output);
    if (!output.childElementCount) return;
    // Beside the body, not in it: the page's own print rules name the body's content, such as Cloud's note that a view does
    // not print well, and would hide the paper with everything else.
    document.head.append(layout);
    document.documentElement.append(output);
    output.hidden = false;
  };
  const after = () => {
    output.remove();
    layout.remove();
    output.hidden = true;
  };
  window.addEventListener("beforeprint", before);
  window.addEventListener("afterprint", after);
  signal.addEventListener(
    "abort",
    () => {
      after();
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    },
    { once: true },
  );

  // `:not(#k2-paper)` only raises the weight, so no print rule of the page shows the body again.
  const css = `@media print {
  html:has(>.k2-lightbox-paper){display:block!important;overflow:visible!important;margin:0!important;padding:0!important;width:auto!important;height:auto!important;background:white!important}
  html:has(>.k2-lightbox-paper)>body:not(#k2-paper) {display:none!important}
  .k2-lightbox-paper {display:block}
  .k2-lightbox-paper img {display:block;width:100%;max-height:100vh;object-fit:contain;break-after:page}
  .k2-lightbox-paper img:last-child {break-after:auto}
  .k2-lightbox-paper pre {white-space:pre-wrap;overflow-wrap:anywhere;color:black;font:11pt/1.5 monospace}
}`;
  layout.textContent = css;
  return { output, layout, css };
}
