import { downloadArchive } from "@k2b/filegate/utils";

/** The browser asks within milliseconds of the start; a start it never asked about is over after this. */
const START_WINDOW_MS = 1_000;

let starting = false;
let limit: ReturnType<typeof setTimeout> | undefined;

/**
 * Whether the question about leaving is about a download that Files has just started. Filegate answers from its own
 * address, so a download starts as a navigation: the browser asks `beforeunload` first, although the page stays with
 * all its work. Each start answers one question; the next way out asks again.
 */
export const leavesForDownload = () => {
  const own = starting;
  starting = false;
  return own;
};

const startDownload = (start: () => void) => {
  clearTimeout(limit);
  limit = setTimeout(leavesForDownload, START_WINDOW_MS);
  starting = true;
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
