import { downloadArchive } from "@k2b/filegate/utils";

/** The browser asks within milliseconds of the start; a start it never asked about is over after this. */
const START_WINDOW_MS = 1_000;

let starting = false;
let asking = false;
let limit: ReturnType<typeof setTimeout> | undefined;

/**
 * Whether the question about leaving is about a download that Files has just started. Filegate answers from its own
 * address, so a download starts as a navigation: the browser asks `beforeunload` first, although the page stays with
 * all its work. Each start answers that one question; a way out inside the app and the next one of the browser ask.
 */
export const leavesForDownload = () => asking;

/**
 * Hears the browser ask, so `leavesForDownload` is true for that question only. Call it before the listener that
 * decides: the browser calls every listener of this event in the order they were added, a capturing one no earlier.
 */
export const hearDownloadStarts = () => {
  if (typeof window === "undefined") return () => {};
  const heard = () => {
    asking ||= starting;
    starting = false;
    setTimeout(() => {
      asking = false;
    });
  };
  window.addEventListener("beforeunload", heard);
  return () => window.removeEventListener("beforeunload", heard);
};

const startDownload = (start: () => void) => {
  clearTimeout(limit);
  starting = true;
  limit = setTimeout(() => {
    starting = false;
  }, START_WINDOW_MS);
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
