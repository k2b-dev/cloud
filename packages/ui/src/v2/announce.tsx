import { type AnnouncePoliteness, ensureLiveRegions, speak } from "../internal/live-region";

/** Read only the last update of a burst. Even a continuous stream of updates should be heard once a second. */
const BURST_MS = 250;
const MAX_WAIT_MS = 1_000;

/** The live regions exist before the first news arrives, also on the server-rendered page. */
export const Announcer = () => (
  <div class="k2-hidden-text" data-k2-part="Announcer" data-k2b-live="">
    <div role="status" aria-live="polite" aria-atomic="false" data-k2-news="polite" data-politeness="polite" />
    <div role="alert" aria-live="assertive" aria-atomic="false" data-k2-news="assertive" data-politeness="assertive" />
  </div>
);

// Each island can load a separate copy of the library. One document owns its timers and the latest update per priority.
const bursts = Symbol.for("k2b.ui.announcementBursts");
type Bursts = Partial<Record<AnnouncePoliteness, { since: number; timer: number }>>;

/**
 * Reads `text` politely, or interrupts with `assertive`. Within one burst the last update wins.
 * Separate bursts can repeat the same text. A continuous stream produces an update at least once a second.
 */
export const announce = (text: string, options: { assertive?: boolean } = {}): void => {
  if (typeof document === "undefined" || !document.body || !text.trim()) return;
  const page: Document & { [bursts]?: Bursts } = document;
  const view = page.defaultView;
  if (!view) return;
  page[bursts] ??= {};
  const waiting = page[bursts];
  const kind = options.assertive ? "assertive" : "polite";
  const now = Date.now();
  const before = waiting[kind];
  if (before) view.clearTimeout(before.timer);
  else ensureLiveRegions(page);
  const since = before?.since ?? now;
  const timer = view.setTimeout(
    () => {
      delete waiting[kind];
      speak(page, kind, text, "update");
    },
    Math.max(0, Math.min(BURST_MS, since + MAX_WAIT_MS - now)),
  );
  waiting[kind] = { since, timer };
};
