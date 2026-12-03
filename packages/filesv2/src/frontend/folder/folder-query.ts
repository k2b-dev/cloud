import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { folderMessages } from "./folder-messages";

/**
 * The folder's list in the address, as the server and the browser read it alike: what it shows ("Ordner" or
 * "Dateien"), a search below it (`q`), and its order. The storage, the path and the layout are the page's own.
 */
export const folderQuery = (locale: string) => {
  const t = folderMessages.resolve([locale]).t;
  return defineListQuery({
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
    sort: {
      options: {
        name: { label: t.byName, directions: ["asc", "desc"] },
        modified: { label: t.byModified, directions: ["desc", "asc"] },
        size: { label: t.bySize, directions: ["desc", "asc"] },
      },
      default: { field: "name", direction: "asc" },
    },
    pageParams: ["base", "path", "layout"],
  });
};
export type FolderListQuery = ReturnType<typeof folderQuery>;
export type FolderListState = ListQueryStateOf<FolderListQuery>;
