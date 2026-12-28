import type { PdfDocumentHandle } from "../content/pdf-limits";
import { printSurface } from "./lightbox-paper";

// The browser's print menu cannot wait for promises. Prepare ordinary documents while reading.
// Cap the decoded print surface at 80 MP, as in the preview study. Large originals print in
// the browser's native PDF viewer without building a second copy of every page in the app.
export function printDocument(
  doc: PdfDocumentHandle,
  container: HTMLElement,
  signal: AbortSignal,
  original: string,
  printHint: string,
  turn: () => boolean,
) {
  const pixels = doc.pages.reduce((total, page) => total + Math.min(4e6, page.width * page.height * 6.25), 0);
  // Browser menu printing is synchronous. Never expose the surrounding app when pages
  // are still rendering or only the native viewer can handle this document.
  const { output, layout, css } = printSurface(
    container,
    signal,
    (sheet) => {
      if (sheet.childElementCount) return;
      const hint = document.createElement("pre");
      hint.textContent = printHint;
      sheet.append(hint);
    },
    turn,
  );
  if (pixels > 80e6) {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    signal.addEventListener("abort", () => frame.remove(), { once: true });
    return async () => {
      signal.throwIfAborted();
      if (!frame.isConnected) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          frame.onerror = () => {
            frame.remove();
            signal.removeEventListener("abort", abort);
            reject(new Error("Cannot open PDF for print"));
          };
          frame.onload = () => {
            signal.removeEventListener("abort", abort);
            resolve();
          };
          frame.src = original;
          document.body.append(frame);
        });
      }
      signal.throwIfAborted();
      if (!frame.contentWindow) throw new Error("Missing print window");
      frame.contentWindow.print();
    };
  }
  const urls: string[] = [];
  const clear = () => {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  };
  signal.addEventListener("abort", clear, { once: true });
  const prepare = async () => {
    const fragment = document.createDocumentFragment(),
      rules: string[] = [];
    for (const [index, page] of doc.pages.entries()) {
      if (signal.aborted) return;
      const scale = Math.min(2.5, Math.sqrt(4e6 / (page.width * page.height)));
      const image = await doc.draw(index, Math.max(1, Math.round(page.width * scale)), signal, "print");
      if (!image) throw new Error("Missing print page");
      if (signal.aborted) {
        URL.revokeObjectURL(image.url);
        return;
      }
      urls.push(image.url);
      const img = new Image();
      img.style.page = "k2sheet" + index;
      if (index === 0) rules.push(`@page {size:${page.width}pt ${page.height}pt;margin:0}`);
      rules.push(`@page k2sheet${index}{size:${page.width}pt ${page.height}pt;margin:0}`);
      img.src = image.url;
      await img.decode();
      fragment.append(img);
    }
    layout.textContent = rules.join("\n") + css;
    output.replaceChildren(fragment);
  };
  let task: Promise<void> | undefined;
  const start = () =>
    (task ??= prepare().catch((error) => {
      task = undefined;
      clear();
      throw error;
    }));
  void start().catch(() => {
    /* A print request retries preparation and reports a failure. */
  });
  return async () => {
    await start();
    if (!signal.aborted) {
      container.focus({ preventScroll: true });
      window.print();
    }
  };
}
