import { GlobalWorkerOptions, getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfRendererSource from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs" with { type: "text" };
import pdfWorkerSource from "pdfjs-dist/legacy/build/pdf.worker.min.mjs" with { type: "text" };
import { decoders } from "./bundle" with { type: "macro" };

/**
 * The pictures of the pages, drawn by pdf.js. Only the pages the grid asks for are drawn, one after another, and only a
 * limited number of pictures is kept, so the memory does not grow with the length of a document or with scrolling.
 *
 * pdf.js reads a file in one worker and paints its pages in a second one. Only a few files are open at a time, each with
 * such a pair, and the pair of a closed file takes the next one, so workers and memory do not grow with the number of
 * files. The page's own thread never paints: a drawing made to cause harm cannot freeze it, and ending the two workers
 * ends the drawing.
 */

const wasm: Record<string, string> = decoders();
/** Pictures kept besides those the grid shows. */
const KEPT = 60;
/** A page that needs longer is given up, and its document gets no more pictures. */
const DRAW_TIMEOUT_MS = 20_000;
const MAX_CANVAS_PIXELS = 4_000_000;
/** Files that are open for pictures at the same time. */
const OPEN_FILES = 3;

export type Wanted = { key: string; source: string; page: number };

/** `close` says whether the workers of the file can take the next one; if not, they are ended. */
type Opened = { ready: Promise<unknown>; close: () => Promise<boolean>; draw: (page: number, width: number) => Promise<Blob> };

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

/** The two workers that one open file needs. */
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
type Workers = ReturnType<typeof startWorkers>;

const open = (workers: Workers, bytes: Uint8Array<ArrayBuffer>): Opened => {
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
  // a worker that hangs never answers
  const close = () =>
    Promise.race([
      task.destroy().then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((done) => setTimeout(() => done(false), CLOSE_TIMEOUT_MS)),
    ]);
  return {
    ready: task.promise,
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
  /** The open files, the one drawn longest ago first. */
  const documents = new Map<string, { document: Opened; workers: Workers }>();
  /** Workers of closed files, for the next one. */
  const spare: Workers[] = [];
  const broken = new Set<string>();
  const pictures = new Map<string, Picture>();
  let wanted: readonly Wanted[] = [];
  let drawing = false;
  let disposed = false;
  const changed = () => options.onChange(new Map(pictures));

  const close = async (source: string, reuse: boolean) => {
    const open = documents.get(source);
    if (!open) return;
    documents.delete(source);
    const closed = await open.document.close();
    if (closed && reuse && !disposed) spare.push(open.workers);
    else open.workers.stop();
  };

  const openFile = async (source: string, bytes: Uint8Array<ArrayBuffer>) => {
    let file = documents.get(source);
    if (file) documents.delete(source);
    else {
      if (documents.size >= OPEN_FILES) await close(documents.keys().next().value!, true);
      // the file or the whole page may have gone meanwhile
      if (disposed || !options.bytes(source)) return;
      const workers = spare.pop() ?? startWorkers();
      const document = open(workers, bytes);
      file = { workers, document };
      // a file pdf.js cannot open holds no workers
      document.ready.catch(() => {
        broken.add(source);
        void close(source, false);
      });
    }
    documents.set(source, file);
    return file.document;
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
      const document = await openFile(next.source, bytes);
      if (!document) return { failed: true };
      const slow = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // the workers may hang, so they are ended and not used again
          broken.add(next.source);
          void close(next.source, false);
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
        // nobody can ask for a picture of a file that has left
        if (disposed || !options.bytes(next.source)) {
          if ("url" in picture) URL.revokeObjectURL(picture.url);
          if (disposed) break;
          wanted = wanted.filter((page) => page.source !== next.source);
          continue;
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
    /** These files are all there are: the others are closed and their pictures dropped. */
    keep: (sources: readonly string[]) => {
      for (const source of [...documents.keys()]) if (!sources.includes(source)) void close(source, false);
      for (const [key, picture] of pictures) {
        if (sources.some((source) => key.startsWith(`${source}:`))) continue;
        pictures.delete(key);
        if ("url" in picture) URL.revokeObjectURL(picture.url);
      }
      // the pairs that wait for a next file are ended when no file is left
      if (sources.length === 0) for (const workers of spare.splice(0)) workers.stop();
      changed();
    },
    dispose: () => {
      disposed = true;
      for (const picture of pictures.values()) if ("url" in picture) URL.revokeObjectURL(picture.url);
      pictures.clear();
      for (const source of documents.keys()) void close(source, false);
      for (const workers of spare.splice(0)) workers.stop();
      changed();
    },
  };
};

export type Previews = ReturnType<typeof createPreviews>;
