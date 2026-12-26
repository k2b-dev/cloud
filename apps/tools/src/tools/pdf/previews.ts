import { GlobalWorkerOptions, getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfRendererSource from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs" with { type: "text" };
import pdfWorkerSource from "pdfjs-dist/legacy/build/pdf.worker.min.mjs" with { type: "text" };
import { decoders } from "./bundle" with { type: "macro" };

/**
 * The pictures of the pages, drawn by pdf.js. Only the pages the grid asks for are drawn, one after another, and only a
 * limited number of pictures is kept, so the memory does not grow with the length of a document or with scrolling.
 *
 * pdf.js reads a file in one worker and paints its pages in a second one, both per file. The page's own thread never
 * paints: a drawing made to cause harm cannot freeze it, and ending the two workers ends the drawing.
 */

const wasm: Record<string, string> = decoders();
/** Pictures kept besides those the grid shows. */
const KEPT = 60;
/** A page that needs longer is given up, and its document gets no more pictures. */
const DRAW_TIMEOUT_MS = 20_000;
const MAX_CANVAS_PIXELS = 4_000_000;

export type Wanted = { key: string; source: string; page: number };

type Opened = { close: () => Promise<void>; draw: (page: number, width: number) => Promise<Blob> };

/** How long pdf.js may take to tidy up before its workers are ended anyway. */
const CLOSE_TIMEOUT_MS = 1_000;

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

const open = (bytes: Uint8Array<ArrayBuffer>): Opened => {
  const reader = startWorker(pdfWorkerSource);
  const painter = startWorker(pdfRendererSource);
  const worker = PDFWorker.create({ port: reader.port });
  // taken by the call of `getDocument` below, before another document can be opened
  GlobalWorkerOptions.rendererPorts = [painter.port];
  const task = getDocument({
    data: bytes.slice(),
    worker,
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
  // a worker that hangs never answers, so it is ended without its answer
  const close = async () => {
    await Promise.race([task.destroy().catch(() => {}), new Promise((done) => setTimeout(done, CLOSE_TIMEOUT_MS))]);
    worker.destroy();
    reader.stop();
    painter.stop();
  };
  // a file pdf.js cannot open holds no workers
  task.promise.catch(close);
  return {
    close,
    draw: async (number, width) => {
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
  bytes: (source: string) => Uint8Array<ArrayBuffer> | undefined;
  /** The longest side of a picture in pixels. */
  width: () => number;
  onChange: (pictures: ReadonlyMap<string, Picture>) => void;
}) => {
  const documents = new Map<string, Opened>();
  const broken = new Set<string>();
  const pictures = new Map<string, Picture>();
  let wanted: readonly Wanted[] = [];
  let drawing = false;
  let disposed = false;
  const changed = () => options.onChange(new Map(pictures));

  const forget = (source: string) => {
    broken.add(source);
    void documents.get(source)?.close();
    documents.delete(source);
  };

  const evict = () => {
    const shown = new Set(wanted.map((page) => page.key));
    for (const [key, picture] of pictures) {
      if (pictures.size <= KEPT + shown.size) break;
      if (shown.has(key)) continue;
      pictures.delete(key);
      if ("url" in picture) URL.revokeObjectURL(picture.url);
    }
  };

  const draw = async (next: Wanted): Promise<Picture> => {
    const bytes = options.bytes(next.source);
    if (!bytes || broken.has(next.source)) return { failed: true };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let document = documents.get(next.source);
      if (!document) {
        document = open(bytes);
        documents.set(next.source, document);
      }
      const slow = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          forget(next.source);
          reject(new Error("too slow"));
        }, DRAW_TIMEOUT_MS);
      });
      const blob = await Promise.race([document.draw(next.page, options.width()), slow]);
      return { url: URL.createObjectURL(blob) };
    } catch {
      return { failed: true };
    } finally {
      clearTimeout(timer);
    }
  };

  const pump = async () => {
    if (drawing) return;
    drawing = true;
    try {
      while (!disposed) {
        const next = wanted.find((page) => !pictures.has(page.key));
        if (!next) break;
        const picture = await draw(next);
        if (disposed) {
          if ("url" in picture) URL.revokeObjectURL(picture.url);
          break;
        }
        pictures.set(next.key, picture);
        evict();
        changed();
      }
    } finally {
      drawing = false;
    }
  };

  return {
    /** The pages in view, the most wanted first. */
    show: (pages: readonly Wanted[]) => {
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
    dispose: () => {
      disposed = true;
      for (const picture of pictures.values()) if ("url" in picture) URL.revokeObjectURL(picture.url);
      pictures.clear();
      for (const document of documents.values()) void document.close();
      documents.clear();
      changed();
    },
  };
};

export type Previews = ReturnType<typeof createPreviews>;
