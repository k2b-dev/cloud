import { downloadArchive } from "@k2b/filegate/utils";

/** The browser asks within milliseconds of the start; a start it never asked about is over after this. */
const START_WINDOW_MS = 1_000;

let stop: (() => void) | undefined;
let asking = false;

/**
 * Whether the question about leaving is about a download that Files has just started. Filegate answers from its own
 * address, so a download starts as a navigation: the browser asks `beforeunload` first, although the page stays with
 * all its work. Each start answers that one question; a way out inside the app and the next one of the browser ask.
 */
export const leavesForDownload = () => asking;

const startDownload = (start: () => void) => {
  stop?.();
  // Heard before the listeners of the page, so they see the answer while the browser asks, and only then.
  const heard = () => {
    asking = true;
    stop?.();
    setTimeout(() => {
      asking = false;
    });
  };
  const limit = setTimeout(() => stop?.(), START_WINDOW_MS);
  stop = () => {
    stop = undefined;
    clearTimeout(limit);
    window.removeEventListener("beforeunload", heard, true);
  };
  window.addEventListener("beforeunload", heard, true);
  start();
};

/** Saves the file behind a short-lived address under its name. */
export const startFileDownload = (url: string, name: string) =>
  startDownload(() => {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noreferrer";
    document.body.append(link);
    link.click();
    link.remove();
  });

/** Saves several entries as one signed archive. */
export const startArchiveDownload = (archive: Parameters<typeof downloadArchive>[0]) => startDownload(() => downloadArchive(archive));
