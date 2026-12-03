import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { folderMessages } from "./folder-messages";

/** What the folder's list and a search below it share: the kind filter, the search field, the page's own parameters. */
const shared = (locale: string) => {
  const t = folderMessages.resolve([locale]).t;
  return {
    t,
    declaration: {
      key: "filesv2.folder",
      fields: {
        type: field.choice({
          label: t.kind,
          common: true,
          multiple: false,
          options: [
            { value: "directories", label: t.folders },
            { value: "files", label: t.files },
          ],
        }),
      },
      search: { label: t.search },
      pageParams: ["base", "path", "layout"],
    },
    sorts: {
      name: { label: t.byName, directions: ["asc", "desc"] },
      modified: { label: t.byModified, directions: ["desc", "asc"] },
      size: { label: t.bySize, directions: ["desc", "asc"] },
    },
  } as const;
};

/**
 * The folder's list in the address, as the server and the browser read it alike: what it shows ("Ordner" or
 * "Dateien"), a search below it (`q`), and its order. The storage, the path and the layout are the page's own.
 */
export const folderQuery = (locale: string) => {
  const { declaration, sorts } = shared(locale);
  return defineListQuery({ ...declaration, sort: { options: sorts, default: { field: "name", direction: "asc" } } });
};

/** The same address while it searches below the folder: its hits come in their best order first (image 10). */
export const folderSearchQuery = (locale: string) => {
  const { t, declaration, sorts } = shared(locale);
  return defineListQuery({
    ...declaration,
    sort: {
      options: { relevance: { label: t.byRelevance, directions: ["desc"] }, ...sorts },
      default: { field: "relevance", direction: "desc" },
    },
  });
};

export type FolderListQuery = ReturnType<typeof folderQuery>;
/** The folder's own state, in one of its own orders. */
export type FolderState = ListQueryStateOf<FolderListQuery>;
/** What the address asked of the list; with a search its order may be relevance. */
export type FolderListState = ListQueryStateOf<ReturnType<typeof folderSearchQuery>>;
/** The folder's own state: a search's order (relevance) is no folder's, so it falls back to the folder's default. */
export const folderState = (state: FolderListState): FolderState => ({
  ...state,
  sort:
    state.sort.field === "relevance" ? { field: "name", direction: "asc" } : { field: state.sort.field, direction: state.sort.direction },
});
/** A folder's state as the address holds it, beside a search's. */
export const listState = (state: FolderState): FolderListState => ({
  ...state,
  sort: { field: state.sort.field, direction: state.sort.direction },
});
/** Whether an address searches below its folder: it is read with `folderSearchQuery` then. */
export const searchesFolder = (params: URLSearchParams) => Boolean(params.get("q")?.trim());
