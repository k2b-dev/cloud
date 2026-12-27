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
/**
 * A page that needs longer is given up. Only seconds in which the page is seen count, one by one: pdf.js waits for a frame
 * before it paints on, and a page behind another tab or on a locked phone gets none. A clock that jumps on is one second.
 */
const DRAW_SECONDS = 20;
/** After so many hidden seconds a drawing ends with its workers, and starts again when the page is seen. */
const AWAY_SECONDS = 20;
/**
 * How often a file loses its document before nothing is drawn by itself any more: by a page that took too long, or because
 * pdf.js could not open or paint it. So a file made to cause harm does not go on page by page.
 */
const MOST_LOSSES = 2;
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

/** This document gives no pictures at all, whatever the page. */
class LostDocument extends Error {}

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
    close,
    draw: async (number: number, width: number) => {
      const document = await task.promise.catch(() => {
        throw new LostDocument();
      });
      const page = await document.getPage(number);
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
        await render.promise.catch((error) => {
          throw render.isWorkerRendering ? error : new LostDocument();
        });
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
  const pictures = new Map<string, string>();
  /** Pages without a picture that only `again` tries once more. */
  const failed = new Set<string>();
  /** Pages that took too long: the others come first when they are tried again. */
  const slow = new Set<string>();
  /** The seconds a page has taken so far, also over several times that the page was hidden. */
  const spent = new Map<string, number>();
  let losses = 0;
  let wanted: readonly Wanted[] = [];
  let drawing = false;
  let disposed = false;
  const changed = () =>
    options.onChange(
      new Map<string, Picture>([
        ...[...pictures].map(([key, url]) => [key, { url }] as const),
        ...[...failed].map((key) => [key, { failed: true }] as const),
      ]),
    );

  /** Opened with the first page to draw, and again after it was closed. The next one waits until the last has ended. */
  let document: ReturnType<typeof open> | undefined;
  let closing = Promise.resolve();
  const close = () => {
    if (document) closing = document.close();
    document = undefined;
    return closing;
  };

  const evict = () => {
    const shown = new Set(wanted.map((page) => page.key));
    for (const [key, url] of pictures) {
      if (pictures.size <= KEPT + shown.size) break;
      if (shown.has(key)) continue;
      pictures.delete(key);
      URL.revokeObjectURL(url);
    }
  };

  let stop: ((why: "late" | "away" | "disposed") => void) | undefined;
  const draw = async ({ key, page }: Wanted) => {
    await closing;
    if (disposed) return "disposed";
    const stopped = new Promise<"late" | "away" | "disposed">((resolve) => {
      stop = resolve;
    });
    let away = 0;
    const timer = setInterval(() => {
      if (globalThis.document.hidden) {
        if (++away === AWAY_SECONDS) stop?.("away");
        return;
      }
      away = 0;
      const seconds = (spent.get(key) ?? 0) + 1;
      spent.set(key, seconds);
      if (seconds === DRAW_SECONDS) stop?.("late");
    }, 1_000);
    try {
      document ??= open(options.bytes);
      return await Promise.race([document.draw(page, options.width()), stopped]);
    } catch (error) {
      return error instanceof LostDocument ? "lost" : "failed";
    } finally {
      clearInterval(timer);
      stop = undefined;
    }
  };

  const pump = async () => {
    if (drawing) return;
    drawing = true;
    for (;;) {
      const missing = wanted.filter(({ key }) => !pictures.has(key) && !failed.has(key));
      const next = missing.find(({ key }) => !slow.has(key)) ?? missing[0];
      if (!next) break;
      if (losses >= MOST_LOSSES) {
        for (const { key } of missing) failed.add(key);
        changed();
        break;
      }
      const drawn = await draw(next);
      if (disposed) break;
      if (drawn instanceof Blob) {
        pictures.set(next.key, URL.createObjectURL(drawn));
        spent.delete(next.key);
        evict();
      } else if (drawn === "failed") {
        failed.add(next.key);
      } else {
        void close();
        if (drawn === "away") {
          if (globalThis.document.hidden) break;
          continue;
        }
        losses++;
        if (drawn === "late") {
          failed.add(next.key);
          slow.add(next.key);
        }
      }
      changed();
    }
    drawing = false;
  };
  const seen = () => {
    if (!globalThis.document.hidden) void pump();
  };
  globalThis.document.addEventListener("visibilitychange", seen);

  return {
    /** The pages in view, the most wanted first. */
    show: (pages: readonly Wanted[]) => {
      if (disposed) return;
      wanted = pages;
      // a picture that is looked at again counts as used
      for (const { key } of pages) {
        const url = pictures.get(key);
        if (url) {
          pictures.delete(key);
          pictures.set(key, url);
        }
      }
      void pump();
    },
    /** Tries the pages without a picture once more, each with its full time. Only a person starts this. */
    again: () => {
      for (const key of failed) spent.delete(key);
      failed.clear();
      losses = 0;
      changed();
      void pump();
    },
    /** Drops the pictures at once. The promise ends when the workers have ended. */
    dispose: () => {
      disposed = true;
      globalThis.document.removeEventListener("visibilitychange", seen);
      stop?.("disposed");
      for (const url of pictures.values()) URL.revokeObjectURL(url);
      pictures.clear();
      failed.clear();
      changed();
      return close();
    },
  };
};

export type Previews = ReturnType<typeof createPreviews>;
