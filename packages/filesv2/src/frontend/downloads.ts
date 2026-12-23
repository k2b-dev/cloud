import { downloadArchive } from "@k2b/filegate/utils";

/** A form is submitted a moment after the call; a download the browser refused leaves nothing behind after this. */
const START_WINDOW_MS = 1_000;

/**
 * Filegate answers from its own address, so a download starts as a navigation: the browser asks `beforeunload` first,
 * although the page stays. A running upload would then ask whether to leave. The one question that belongs to this
 * download passes; every later way out asks again.
 */
const withoutLeaving = (start: () => void) => {
  const page = window;
  const pass = (event: Event) => event.stopImmediatePropagation();
  page.addEventListener("beforeunload", pass, { capture: true, once: true });
  setTimeout(() => page.removeEventListener("beforeunload", pass, { capture: true }), START_WINDOW_MS);
  start();
};

/** Saves the file behind a short-lived address under its name. */
export const startFileDownload = (url: string, name: string) =>
  withoutLeaving(() => {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noreferrer";
    document.body.append(link);
    link.click();
    link.remove();
  });

/** Saves several entries as one signed archive. */
export const startArchiveDownload = (archive: Parameters<typeof downloadArchive>[0]) => withoutLeaving(() => downloadArchive(archive));
