import { GlobalWorkerOptions, getDocument, PDFWorker, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_LIMITS, type PdfAssets, type PdfDocumentHandle, type PdfPageImage, type PdfPageSize, pdfTooLarge } from "./pdf-limits";

// pdf.js 6.5 can finish a render successfully after the worker drops a scan. The operator stream's error arrives
// after StartRenderPage, or the worker supplies a null image. Inspect only those messages on this document's port.
type PdfMessage = { reason?: { message?: string }; action?: string; data?: unknown };
function imageFailure({ reason, action, data }: PdfMessage): Error | undefined {
  if (reason?.message === "Image exceeded maximum allowed size and was removed.") return pdfTooLarge(reason.message);
  if ((action === "obj" || action === "commonobj") && Array.isArray(data) && data.at(-2) === "Image" && data.at(-1) === null)
    return new Error("A PDF image could not be decoded");
}

/**
 * The PDF engine: pdf.js and the glue `PdfViewer` needs. The @k2b/ui build bundles this module on its own into
 * `pdf-viewer-engine.js`; `openPdfDocument` loads it by address, so a host's bundle never contains pdf.js. The legacy
 * build also runs on older Safari on iPad. Parsing never runs code from the document: there is no scripting, XFA stays
 * off, and only the host's bundled image decoders can be requested by the worker.
 */
export async function openPdf(data: ArrayBuffer, signal: AbortSignal, assets: PdfAssets): Promise<PdfDocumentHandle | null> {
  if (signal.aborted) return null;
  GlobalWorkerOptions.workerSrc = new URL(assets.worker, import.meta.url).href;
  const worker = new PDFWorker({ verbosity: 0 });
  let failure: Error | undefined;
  const checkImages = (event: MessageEvent<PdfMessage>) => {
    failure ??= imageFailure(event.data);
  };
  const task = getDocument({
    data: new Uint8Array(data),
    worker,
    verbosity: 0,
    stopAtErrors: true,
    enableXfa: false,
    useWorkerFetch: false,
    BinaryDataFactory: class {
      async fetch({ kind, filename }: { kind: string; filename: string }) {
        const path = filename === "openjpeg.wasm" ? assets.openjpeg : filename === "jbig2.wasm" ? assets.jbig2 : null;
        if (kind !== "wasmUrl" || !path) throw new Error("Unavailable PDF resource");
        const codec: unknown = await import(/* @vite-ignore */ new URL(path, import.meta.url).href);
        if (!codec || typeof codec !== "object" || !("default" in codec) || !(codec.default instanceof Uint8Array))
          throw new Error("Invalid PDF decoder");
        return codec.default;
      }
    },
    maxImageSize: PDF_LIMITS.maxSourcePixels,
    canvasMaxAreaInBytes: PDF_LIMITS.maxCanvasPixels * 4,
  });
  let closing: Promise<void> | undefined;
  const close = () => {
    if (closing) return closing;
    signal.removeEventListener("abort", stop);
    worker.port?.removeEventListener("message", checkImages, true);
    // pdf.js leaves a worker passed to getDocument for the caller to release.
    closing = task.destroy().finally(() => worker.destroy());
    return closing;
  };
  const stop = () => void close();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pdf = await task.promise;
    if (signal.aborted) return null;
    worker.port.addEventListener("message", checkImages, true);
    if (pdf.numPages > PDF_LIMITS.maxPages) throw pdfTooLarge(`PDF has more than ${PDF_LIMITS.maxPages} pages`);
    const pages: PdfPageSize[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const { width, height } = (await pdf.getPage(number)).getViewport({ scale: 1 });
      if (signal.aborted) {
        await close();
        return null;
      }
      pages.push({ width, height });
    }

    const draw = async (
      index: number,
      widthPx: number,
      abort: AbortSignal,
      intent: "display" | "print" = "display",
    ): Promise<PdfPageImage | null> => {
      const page = await pdf.getPage(index + 1);
      if (abort.aborted) return null;
      if (failure) throw failure;
      const viewport = page.getViewport({ scale: Math.min(widthPx, PDF_LIMITS.maxImageWidth) / page.getViewport({ scale: 1 }).width });
      const width = Math.max(1, Math.round(viewport.width));
      const height = Math.max(1, Math.round(viewport.height));
      if (!(width * height <= PDF_LIMITS.maxCanvasPixels)) throw pdfTooLarge("PDF page exceeds the canvas limit");
      const canvas = document.createElement("canvas");
      try {
        canvas.width = width;
        canvas.height = height;
        const rendering = page.render({ canvas, viewport, intent });
        const cancel = () => rendering.cancel();
        abort.addEventListener("abort", cancel, { once: true });
        try {
          await rendering.promise;
          if (failure) throw failure;
        } finally {
          abort.removeEventListener("abort", cancel);
        }
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("The page could not be drawn"))), "image/png"),
        );
        if (abort.aborted) return null;
        return { url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
      } finally {
        // Release the canvas right away, so a long document on an iPad keeps only the packed images.
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    };

    const textLayer = async (index: number, container: HTMLElement, abort: AbortSignal): Promise<void> => {
      const page = await pdf.getPage(index + 1);
      if (abort.aborted) return;
      const viewport = page.getViewport({ scale: 1 });
      // pdf.js measures each text item on a canvas in the document right after adding the previous one. In the page,
      // every measurement then recalculates the styles and layout of the whole page, which blocks a large app for
      // seconds. Outside the document the same work costs milliseconds, so the layer is built on a detached copy and
      // moves into the container in one step.
      const detached = container.cloneNode(false);
      if (!(detached instanceof HTMLElement)) return;
      const layer = new TextLayer({ textContentSource: page.streamTextContent(), container: detached, viewport });
      const cancel = () => layer.cancel();
      abort.addEventListener("abort", cancel, { once: true });
      try {
        await layer.render();
      } finally {
        abort.removeEventListener("abort", cancel);
      }
      if (abort.aborted) return;
      // The variables and rotation pdf.js set on its container, then the spans.
      for (const name of detached.getAttributeNames()) container.setAttribute(name, detached.getAttribute(name) ?? "");
      // pdf.js sizes the layer through its own rounded variables; zoom works through `--total-scale-factor` instead.
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = viewport.viewBox;
      container.style.width = `calc(var(--total-scale-factor) * ${x2 - x1}px)`;
      container.style.height = `calc(var(--total-scale-factor) * ${y2 - y1}px)`;
      container.replaceChildren(...detached.childNodes);
    };

    return { pages, draw, textLayer, close };
  } catch (error) {
    await close();
    if (signal.aborted) return null;
    throw error;
  }
}
