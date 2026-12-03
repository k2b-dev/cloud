import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The words of a folder on v2 (cloud-dev/files-v2-mockup v4, images 01, 10–13, 23). */
export const folderMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      kind: "Kind",
      folders: "Folders",
      files: "Files",
      search: "Search in this folder",
      byName: "Name",
      byModified: "Changed",
      bySize: "Size",
      name: "Name",
      changed: "Changed",
      shared: "Shared",
      size: "Size",
      layout: "Layout",
      list: "List",
      grid: "Grid",
      tree: "Tree",
      entries: (count: string) => `${count} entries`,
      entriesSize: (input: { count: string; size: string }) => `${input.count} entries · ${input.size}`,
      link: "Link",
      links: (count: number) => `${count} links`,
      inbox: "Inbox",
      today: (time: string) => `today, ${time}`,
      yesterday: (time: string) => `yesterday, ${time}`,
      hits: "Hits",
      inFolder: (name: string) => `in ${name}`,
      failed: "This folder could not be loaded.",
      empty: "This folder is empty.",
      retry: "Try again",
      more: "More entries could not be loaded.",
    },
    de: {
      kind: "Art",
      folders: "Ordner",
      files: "Dateien",
      search: "In diesem Ordner suchen",
      byName: "Name",
      byModified: "Geändert",
      bySize: "Größe",
      name: "Name",
      changed: "Geändert",
      shared: "Freigabe",
      size: "Größe",
      layout: "Darstellung",
      list: "Liste",
      grid: "Raster",
      tree: "Baum",
      entries: (count: string) => `${count} Einträge`,
      entriesSize: (input: { count: string; size: string }) => `${input.count} Einträge · ${input.size}`,
      link: "Link",
      links: (count: number) => `${count} Links`,
      inbox: "Eingang",
      today: (time: string) => `heute, ${time}`,
      yesterday: (time: string) => `gestern, ${time}`,
      hits: "Treffer",
      inFolder: (name: string) => `in ${name}`,
      failed: "Dieser Ordner ließ sich nicht laden.",
      empty: "Dieser Ordner ist leer.",
      retry: "Erneut versuchen",
      more: "Weitere Einträge ließen sich nicht laden.",
    },
  },
});

export type FolderMessages = ReturnType<typeof folderMessages.resolve>["t"];

export const useFolderMessages = () => {
  const locale = useLocale();
  return () => folderMessages.resolve([locale()]).t;
};
