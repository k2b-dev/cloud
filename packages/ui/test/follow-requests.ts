import type { Page } from "playwright";

/** How long a page must ask for nothing. Longer than the 200 ms after which `preloadWhenIdle` starts a download in WebKit. */
const quietMs = 250;
const loadDeadlineMs = 10_000;

/**
 * Follows the requests of a page. `ended` waits until the page asks for nothing more, and answers with what it still
 * asks for when the deadline passes. `held` names the requests that a test itself may keep open.
 *
 * A page may load its parts one after another, such as the PDF viewer its engine and then its worker. WebKit refuses a
 * worker that starts while the next page is on its way, and reports that as an error of the page (#6576). No request is
 * open between two parts, so the page must stay quiet for a moment too. The page counts that time itself: while it is busy
 * with one part, its timer waits as well.
 */
export const followRequests = (page: Page, held: (url: string) => boolean = () => false) => {
  const open = new Map<object, string>();
  let started = 0;
  let latest = "";
  page.on("request", (request) => {
    // The development server's reload stream stays open by design.
    if (request.resourceType() === "eventsource" || held(request.url())) return;
    started++;
    latest = request.url();
    open.set(request, latest);
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));
  return {
    ended: async (): Promise<string[]> => {
      const deadline = performance.now() + loadDeadlineMs;
      for (;;) {
        const before = started;
        await page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), quietMs);
        if (!open.size && started === before) return [];
        if (performance.now() < deadline) continue;
        const asked = open.size ? [...open.values()] : [latest];
        // The next page answers only for its own requests.
        open.clear();
        return [`still loads after ${loadDeadlineMs / 1000} s: ${asked.join(", ")}`];
      }
    },
  };
};
