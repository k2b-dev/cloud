import { type FolderViewQuery, FolderViewQuerySchema } from "../contracts";

export const FILES_PATH = "/app/files";

type Order = Pick<FolderViewQuery, "sort" | "direction">;
/** What an address names: a storage, a folder or a file by its ID, and how its folder is shown. */
export type Place = Order & { id: string; tiles: boolean };

/** Reads how a folder is shown. A value this version does not know falls back to the usual one instead of an error page. */
const readLook = (query: URLSearchParams): Omit<Place, "id"> => ({
  sort: FolderViewQuerySchema.shape.sort.catch("name").parse(query.get("sort") ?? undefined),
  direction: FolderViewQuerySchema.shape.direction.catch("asc").parse(query.get("direction") ?? undefined),
  tiles: query.get("view") === "tiles",
});

/** My files, as long as nobody knows its ID: the storages are unread, or the account has no files of its own. */
export const NOWHERE = "none";

/** The place an address names; `null` for an address of another page, and for My files without its ID. */
export const readPlace = (url: URL, home: string | null): Place | null => {
  const [, id] = url.pathname.match(/^\/app\/files(?:\/([^/]+))?\/?$/) ?? [];
  if (!id && url.pathname.replace(/\/$/, "") !== FILES_PATH) return null;
  const named = id ?? home;
  return named ? { id: named.toLowerCase(), ...readLook(url.searchParams) } : null;
};

/** The address of a place. My files needs no ID, so everybody can be sent to theirs with the same address. */
export const placeHref = (place: Place, home: string | null): string => {
  const query = new URLSearchParams();
  if (place.sort !== "name") query.set("sort", place.sort);
  if (place.direction !== "asc") query.set("direction", place.direction);
  if (place.tiles) query.set("view", "tiles");
  const text = query.toString();
  return `${FILES_PATH}${place.id === home || place.id === NOWHERE ? "" : `/${encodeURIComponent(place.id)}`}${text ? `?${text}` : ""}`;
};

/** Names one list of rows: another look at the same rows (`tiles`) is no other list. */
export const listKey = (place: Place): string => `${place.id}|${place.sort}|${place.direction}`;

/** Choosing the order a list already has turns it around. */
export const chooseSort = (place: Place, sort: Order["sort"]): Place => ({
  ...place,
  sort,
  direction: place.sort === sort && place.direction === "asc" ? "desc" : "asc",
});

export const contentHref = (id: string) => `/api/files/entries/${encodeURIComponent(id)}/content`;
