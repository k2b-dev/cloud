import { openPdfDocument } from "../content/pdf-document";
import type { PdfDocumentHandle } from "../content/pdf-limits";

/** A tab that was just opened may still read the document's address after the document has left the viewer. */
const TAB_GRACE_MS = 60_000;

/** One page as a loaded picture, so it shows in the same frame as everything that changes with it. */
export type Drawn = { width: number; picture: HTMLImageElement };
/** One document with all that is made from it; `stop` ends it as a whole. */
export type Opened = {
  data: Blob;
  handle: PdfDocumentHandle;
  stop: AbortController;
  /** The original in the browser's own viewer. */
  address: string;
  /** A person opened `address` in a tab. */
  tab: boolean;
  /** Text layers and small pages made before the document showed. */
  texts: Map<number, HTMLDivElement>;
  small: Map<number, HTMLImageElement>;
  /** Draws after the first visible page, one print page or small page at a time; `start` opens this queue. */
  later: PdfDocumentHandle["draw"];
  start: () => void;
  print?: () => Promise<void>;
};

export const release = (picture: HTMLImageElement) => URL.revokeObjectURL(picture.src);
/** Draws a page; its address stays until `release`, or at the latest until the document ends (`until`). */
export const sheetOf = async (
  draw: PdfDocumentHandle["draw"],
  index: number,
  width: number,
  signal: AbortSignal,
  until = signal,
): Promise<Drawn | null> => {
  const image = await draw(index, width, signal);
  if (!image) return null;
  const picture = new Image(image.width, image.height);
  picture.draggable = false;
  picture.decoding = "sync";
  await new Promise((resolve) => {
    picture.onload = picture.onerror = resolve;
    picture.src = image.url;
  });
  if (signal.aborted || until.aborted) {
    release(picture);
    return null;
  }
  // only the address: the picture itself can go long before its document
  const { url } = image;
  until.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return { width: image.width, picture };
};
export const openPages = async (data: Blob, stop: AbortController): Promise<Opened | null> => {
  const { signal } = stop;
  const handle = await openPdfDocument(data, signal);
  if (!handle || signal.aborted) return null;
  let start!: () => void;
  // A small page can decode the same 600 dpi scan as a full page, so both wait for the first visible page.
  let queue: Promise<unknown> = new Promise<void>((resolve) => {
    start = resolve;
  });
  const later: PdfDocumentHandle["draw"] = (index, width, abort, intent) => {
    const image = queue.then(() => (signal.aborted || abort.aborted ? null : handle.draw(index, width, abort, intent)));
    // The caller handles this page's failure. Other pages can still run.
    queue = image.catch(() => null);
    return image;
  };
  const address = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
  const opened: Opened = { data, handle, stop, address, tab: false, texts: new Map(), small: new Map(), later, start };
  const end = () => {
    start();
    if (opened.tab) setTimeout(() => URL.revokeObjectURL(address), TAB_GRACE_MS);
    else URL.revokeObjectURL(address);
  };
  signal.addEventListener("abort", end, { once: true });
  return opened;
};
