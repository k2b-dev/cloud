export type AnnouncePoliteness = "polite" | "assertive";

const hidden =
  "position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;";

/** A visible workspace supplies the regions before hydration. Without one, both entries
 * share an empty pair outside any closing overlay or moving toast rail. */
export const ensureLiveRegions = (page: Document): HTMLElement => {
  for (const host of page.querySelectorAll<HTMLElement>('[data-k2-part="Announcer"]')) {
    if (!host.closest("[hidden], [inert]") && host.getClientRects().length) return host;
  }
  const existing = page.querySelector<HTMLElement>("body > [data-k2b-live]:not([data-k2-part])");
  if (existing) return existing;
  const host = page.createElement("div");
  host.dataset.k2bLive = "";
  host.style.cssText = hidden;
  for (const priority of ["polite", "assertive"] as const) {
    const region = page.createElement("div");
    region.setAttribute("role", priority === "assertive" ? "alert" : "status");
    region.setAttribute("aria-live", priority);
    // Each line is new information. Reading the entire region would repeat every previous outcome.
    region.setAttribute("aria-atomic", "false");
    region.dataset.politeness = priority;
    region.setAttribute("data-k2-news", priority);
    host.append(region);
  }
  page.body.append(host);
  return host;
};

/** Look up the host again at delivery. An island may have closed or hidden the previous one. */
export const speak = (page: Document, priority: AnnouncePoliteness, text: string, mode: "outcome" | "update") => {
  const region = ensureLiveRegions(page).querySelector(`[aria-live="${priority}"]`);
  if (!region) return;
  const line = page.createElement("div");
  line.textContent = text;
  if (mode === "update") {
    // Replace the previous progress update without erasing independently confirmed outcomes.
    region.querySelector("[data-k2-update]")?.remove();
    line.setAttribute("data-k2-update", "");
  }
  region.append(line);
  page.defaultView?.setTimeout(() => line.remove(), mode === "update" ? 5_000 : 7_000);
};
