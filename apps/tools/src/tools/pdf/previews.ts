import { GlobalWorkerOptions, getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfRendererSource from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs" with { type: "text" };
import pdfWorkerSource from "pdfjs-dist/legacy/build/pdf.worker.min.mjs" with { type: "text" };
import { decoders } from "./bundle" with { type: "macro" };

/**
 * The pictures of the pages of one file, drawn by pdf.js. Only the pages the grid asks for are drawn, one after another,
 * and only a limited number of pictures is kept, so the memory does not grow with the length of a document or with
 * scrolling.
 *
 * pdf.js reads the file in one worker and paints its pages in a second one. The page's own thread never paints: a drawing
 * made to cause harm cannot freeze it, and ending the two workers ends the drawing.
 */

const wasm: Record<string, string> = decoders();
/** Pictures kept besides those the grid shows. */
const KEPT = 60;
/** A page that needs longer is given up, and its file gets no more pictures. */
const DRAW_TIMEOUT_MS = 20_000;
const MAX_CANVAS_PIXELS = 4_000_000;
/** How long pdf.js may take to tidy up before its workers are ended anyway. */
const CLOSE_TIMEOUT_MS = 1_000;

export type Wanted = { key: string; page: number };

/** A worker from a `blob:` address, which keeps the content security policy of the page. */
const startWorker = (source: string) => {
  const address = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const port = new Worker(address, { type: "module" });
  return {
    port,
    stop: () => {
      port.terminate();
      URL.revokeObjectURL(address);
    },
  };
};

/** The two workers that a file needs. */
const startWorkers = () => {
  const reader = startWorker(pdfWorkerSource);
  const painter = startWorker(pdfRendererSource);
  const worker = PDFWorker.create({ port: reader.port });
  return {
    worker,
    painter: painter.port,
    stop: () => {
      worker.destroy();
      reader.stop();
      painter.stop();
    },
  };
};

const open = (bytes: Uint8Array<ArrayBuffer>) => {
  const workers = startWorkers();
  // taken by the call of `getDocument` below, before another document can be opened
  GlobalWorkerOptions.rendererPorts = [workers.painter];
  const task = getDocument({
    data: bytes.slice(),
    worker: workers.worker,
    verbosity: 0,
    enableXfa: false,
    useWorkerFetch: false,
    BinaryDataFactory: class {
      async fetch({ filename }: { filename: string }) {
        const data = wasm[filename];
        if (!data) throw new Error("Unavailable PDF resource");
        return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      }
    },
  });
  const close = async () => {
    // a worker that hangs never answers
    await Promise.race([task.destroy().catch(() => {}), new Promise((done) => setTimeout(done, CLOSE_TIMEOUT_MS))]);
    workers.stop();
  };
  return {
    ready: task.promise,
    close,
    draw: async (number: number, width: number) => {
      const page = await (await task.promise).getPage(number);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(
        width / Math.max(natural.width, natural.height),
        Math.sqrt(MAX_CANVAS_PIXELS / (natural.width * natural.height)),
      );
      const viewport = page.getViewport({ scale });
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      try {
        const render = page.render({ canvas, viewport });
        // never on the page's own thread: where the painting worker cannot be used, pdf.js would paint here
        render.onContinue = (next: () => void) => (render.isWorkerRendering ? next() : render.cancel());
        await render.promise;
        return await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("not drawn"))), "image/jpeg", 0.88),
        );
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    },
  };
};

export type Picture = { url: string } | { failed: true };

export const createPreviews = (options: {
  bytes: Uint8Array<ArrayBuffer>;
  /** The longest side of a picture in pixels. */
  width: () => number;
  onChange: (pictures: ReadonlyMap<string, Picture>) => void;
}) => {
  const document = open(options.bytes);
  const pictures = new Map<string, Picture>();
  let wanted: readonly Wanted[] = [];
  let drawing = false;
  let disposed = false;
  const changed = () => options.onChange(new Map(pictures));

  /** Set once the file gives no more pictures: it was closed, pdf.js cannot open it, or a page took too long. */
  let closing: Promise<void> | undefined;
  let giveUp!: (reason: Error) => void;
  const closed = new Promise<never>((_, reject) => {
    giveUp = reject;
  });
  closed.catch(() => {});
  const close = () => {
    closing ??= document.close();
    giveUp(new Error("closed"));
    return closing;
  };
  document.ready.catch(() => void close());

  const evict = () => {
    const shown = new Set(wanted.map((page) => page.key));
    for (const [key, picture] of pictures) {
      if (pictures.size <= KEPT + shown.size) break;
      if (shown.has(key)) continue;
      pictures.delete(key);
      if ("url" in picture) URL.revokeObjectURL(picture.url);
    }
  };

  const draw = async (page: number): Promise<Picture> => {
    if (closing) return { failed: true };
    const timer = setTimeout(() => void close(), DRAW_TIMEOUT_MS);
    try {
      const blob = await Promise.race([document.draw(page, options.width()), closed]);
      return disposed ? { failed: true } : { url: URL.createObjectURL(blob) };
    } catch {
      return { failed: true };
    } finally {
      clearTimeout(timer);
    }
  };

  const pump = async () => {
    if (drawing) return;
    drawing = true;
    for (;;) {
      const next = wanted.find((page) => !pictures.has(page.key));
      if (!next) break;
      const picture = await draw(next.page);
      if (disposed) break;
      pictures.set(next.key, picture);
      evict();
      changed();
    }
    drawing = false;
  };

  return {
    /** The pages in view, the most wanted first. */
    show: (pages: readonly Wanted[]) => {
      if (disposed) return;
      wanted = pages;
      // a picture that is looked at again counts as used
      for (const page of pages) {
        const picture = pictures.get(page.key);
        if (picture) {
          pictures.delete(page.key);
          pictures.set(page.key, picture);
        }
      }
      void pump();
    },
    /** Drops the pictures at once. The promise ends when the workers have ended. */
    dispose: () => {
      disposed = true;
      for (const picture of pictures.values()) if ("url" in picture) URL.revokeObjectURL(picture.url);
      pictures.clear();
      changed();
      return close();
    },
  };
};

export type Previews = ReturnType<typeof createPreviews>;
