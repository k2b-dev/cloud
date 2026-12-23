import { type AnnouncePoliteness, ensureLiveRegions, speak } from "../internal/live-region";

export type { AnnouncePoliteness };

export type AnnounceOptions = {
  /** `polite` waits until the screen reader is idle; `assertive` interrupts it. Defaults to `polite`. */
  politeness?: AnnouncePoliteness;
};

/** A live region needs a moment between being found and being written to. */
const ANNOUNCE_DELAY_MS = 100;

/**
 * Tells screen readers about an outcome without showing anything: a change the screen shows but the focused control
 * does not say, because a shortcut acted, the control was busy, or it was replaced. Each message is its own line, so
 * a burst of messages or the same message twice is still read. Calls without `document`, including during SSR, do
 * nothing.
 */
export const announce = (message: string, options?: AnnounceOptions): void => {
  if (typeof document === "undefined" || !document.body || !message) return;
  const page = document;
  const priority = options?.politeness ?? "polite";
  ensureLiveRegions(page);
  page.defaultView?.setTimeout(() => speak(page, priority, message, "outcome"), ANNOUNCE_DELAY_MS);
};
