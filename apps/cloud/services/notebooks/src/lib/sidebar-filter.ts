import { normalizeTag } from "@k2b/editor/markdown/lib/tags";
import { searchParams } from "@k2b/stdlib";

/**
 * The sidebar's list filter in the address: `?view=favorites`, `?view=recents`, or `?view=tag&tag=…`. Without one the
 * sidebar shows the note tree. The address keeps the filter across reloads and note changes.
 */
export type SidebarFilter =
  | { view?: undefined; tag?: undefined }
  | { view: "favorites" | "recents"; tag?: undefined }
  | { view: "tag"; tag: string };

/** `folder` belonged to the removed Navigator; an old link with it opens the tree. */
const FILTER_KEYS = new Set(["view", "tag", "folder"]);

// All notes has its own view and tag. Its sidebar must never overwrite them.
export const parseSidebarFilter = (params: URLSearchParams, notesList = false): SidebarFilter => {
  const view = params.get(notesList ? "sidebarView" : "view");
  if (view === "favorites" || view === "recents") return { view };
  if (view === "tag") {
    const tag = normalizeTag(params.get(notesList ? "sidebarTag" : "tag") ?? "");
    if (tag) return { view, tag };
  }
  return {};
};

export const hasOnlySidebarFilterQuery = (params: URLSearchParams): boolean => [...params.keys()].every((key) => FILTER_KEYS.has(key));

export const withSidebarFilter = (href: string, filter: SidebarFilter): string => {
  const [pathname, rawSearch = ""] = href.split("?", 2);
  const params = new URLSearchParams(rawSearch);
  const search = pathname?.endsWith("/notes")
    ? searchParams.serialize({ sidebarView: filter.view, sidebarTag: filter.tag }, params)
    : searchParams.serialize({ view: filter.view, tag: filter.tag, folder: undefined }, params);
  return `${pathname}${search ? `?${search}` : ""}`;
};
