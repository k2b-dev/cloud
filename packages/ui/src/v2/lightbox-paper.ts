// Only the active viewer participates in the browser's synchronous print events.
export function printSurface(container: HTMLElement, signal: AbortSignal, fill?: (paper: HTMLElement) => void) {
  const output = document.createElement("section");
  output.className = "k2-lightbox-paper";
  output.hidden = true;
  const layout = document.createElement("style");

  const before = () => {
    const dialog = container.closest("dialog");
    if (!dialog?.matches(":modal") && !dialog?.contains(document.activeElement)) return;
    fill?.(output);
    if (!output.childElementCount) return;
    document.body.append(output, layout);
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

  const css = `@media print {
  html:has(body>.k2-lightbox-paper),body:has(>.k2-lightbox-paper){display:block!important;overflow:visible!important;margin:0!important;padding:0!important;width:auto!important;height:auto!important;background:white!important}
  body:has(>.k2-lightbox-paper)>:not(.k2-lightbox-paper),body:has(>.k2-lightbox-paper) dialog {display:none!important}
  body:has(>.k2-lightbox-paper) dialog::backdrop {display:none!important}
  body>.k2-lightbox-paper {display:block}
  body>.k2-lightbox-paper img {display:block;width:100%;max-height:100vh;object-fit:contain;break-after:page}
  body>.k2-lightbox-paper img:last-child {break-after:auto}
}
 @media print {body>.k2-lightbox-paper pre{white-space:pre-wrap;overflow-wrap:anywhere;color:black;font:11pt/1.5 monospace}}
 `;
  layout.textContent = css;
  return { output, layout, css };
}
