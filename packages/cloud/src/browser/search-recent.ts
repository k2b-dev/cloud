import { type SearchRecentItem, SearchRecentResponseSchema } from "../api/search/recent-schemas";
import type { CloudResourceRef } from "../contracts";

/**
 * Tells Core that the person opened this hit from the search. It never holds up the navigation: `keepalive` lets the
 * request finish while the page changes, and a failure only means the hit is not listed as recently opened.
 */
export const rememberSearchOpen = (ref: CloudResourceRef): void => {
  void fetch("/api/search/recent", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ref: { type: ref.type, id: ref.id } }),
  }).catch(() => {});
};

/** What the person opened from the search, newest first, as Core read it for them just now. */
export const loadRecentSearchItems = async (signal?: AbortSignal): Promise<SearchRecentItem[]> => {
  const response = await fetch("/api/search/recent", { credentials: "same-origin", signal });
  if (!response.ok) throw new Error(`Recent search items failed with ${response.status}`);
  return SearchRecentResponseSchema.parse(await response.json()).items;
};

/** Forgets everything the person opened from the search. */
export const clearRecentSearchItems = async (): Promise<void> => {
  const response = await fetch("/api/search/recent", { method: "DELETE", credentials: "same-origin" });
  if (!response.ok) throw new Error(`Clearing recent search items failed with ${response.status}`);
};
