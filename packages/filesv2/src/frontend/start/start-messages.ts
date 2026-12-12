import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The words of "Recent", the start page of Files (cloud-dev/files-v2-mockup v4, image 14). */
export const startMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      files: "Files",
      searchFiles: "Search files",
      recent: "Recent",
      activity: "Activity",
      shares: "Shares",
      trash: "Trash",
      create: "New",
      storage: "Storage",
      personal: "Personal",
      folders: "Folders",
      favorites: "Favorites",
      showAllFavorites: (count: number) => `Show all ${count}`,
      showAllFavoritesPlain: "Show all",
      showFewerFavorites: "Show fewer",
      removeFavorite: (name: string) => `Remove ${name} from favorites`,
      favoriteRemoved: "Removed from favorites.",
      favoriteFailed: "The favorite could not be removed.",
      noFavorites: "No favorites yet. Mark files or folders with the star in their details.",
      recentTitle: "Opened lately",
      noRecent: "Files you open or download appear here.",
      favoritesFailed: "Favorites could not be loaded.",
      empty: "No files opened yet",
      recentFailed: "The files opened lately could not be loaded.",
      cloudUnavailable: "Your Cloud storage could not be reached; it is missing below.",
      freeipaUnavailable: "Your FreeIPA storage could not be reached; it is missing below.",
      today: "Today",
      yesterday: "Yesterday",
      newFromOthers: "New from others",
      sinceYesterday: "since yesterday",
      allActivity: "Activity",
      noNews: "Nobody else changed anything in your storage since yesterday.",
      newsFailed: "What others changed could not be loaded.",
      someone: "Someone",
      visitor: "A link visitor",
      system: "Files",
      /** The words before the thing's name, such as "overwrote". */
      did: (action: string) =>
        (
          ({
            "file.create": "created",
            "folder.create": "created",
            "file.upload": "uploaded",
            "file.overwrite": "overwrote",
            "file.edit": "edited",
            "item.rename": "renamed",
            "item.move": "moved",
            "item.copy": "copied",
            "item.trash": "moved",
            "item.restore": "restored",
            "share.create": "shared",
            "share.revoke": "revoked the link to",
            "version.restore": "restored a version of",
          }) as Record<string, string>
        )[action] ?? "changed",
      /** The words after the thing, where the language puts some there. */
      didAfter: (action: string): string => (action === "item.trash" ? "to the trash" : ""),
      /** Several uploads into one folder, before the folder's name. */
      uploadedMany: (upload: { count: number; photos: boolean }) => `uploaded ${upload.count} ${upload.photos ? "photos" : "files"} to`,
      uploadedManyAfter: "",
      morePictures: (count: number) => `and ${count} more`,
      /** What this person did with a thing of their list, in its row. */
      what: (action: string) =>
        (
          ({
            opened: "opened",
            downloaded: "downloaded",
            "file.create": "created",
            "folder.create": "created",
            "file.upload": "uploaded",
            "file.overwrite": "overwritten",
            "file.edit": "edited",
            "item.rename": "renamed",
            "item.move": "moved",
            "item.copy": "copied",
            "item.restore": "restored",
            "version.restore": "restored",
            "share.create": "shared",
          }) as Record<string, string>
        )[action] ?? "changed",
    },
    de: {
      files: "Dateien",
      searchFiles: "Dateien suchen",
      recent: "Zuletzt",
      activity: "Aktivität",
      shares: "Freigaben",
      trash: "Papierkorb",
      create: "Neu",
      storage: "Ablagen",
      personal: "Persönlich",
      folders: "Ordner",
      favorites: "Favoriten",
      showAllFavorites: (count: number) => `Alle ${count} anzeigen`,
      showAllFavoritesPlain: "Alle anzeigen",
      showFewerFavorites: "Weniger anzeigen",
      removeFavorite: (name: string) => `${name} aus den Favoriten entfernen`,
      favoriteRemoved: "Aus den Favoriten entfernt.",
      favoriteFailed: "Der Favorit ließ sich nicht entfernen.",
      noFavorites: "Noch keine Favoriten. Markiere Dateien oder Ordner in ihren Details mit dem Stern.",
      recentTitle: "Zuletzt geöffnet",
      noRecent: "Dateien, die du öffnest oder herunterlädst, erscheinen hier.",
      favoritesFailed: "Favoriten ließen sich nicht laden.",
      empty: "Noch keine Dateien geöffnet",
      recentFailed: "Die zuletzt geöffneten Dateien ließen sich nicht laden.",
      cloudUnavailable: "Deine Cloud-Ablagen sind gerade nicht erreichbar und fehlen unten.",
      freeipaUnavailable: "Deine FreeIPA-Ablagen sind gerade nicht erreichbar und fehlen unten.",
      today: "Heute",
      yesterday: "Gestern",
      newFromOthers: "Neu von anderen",
      sinceYesterday: "seit gestern",
      allActivity: "Aktivität",
      noNews: "Seit gestern hat niemand sonst etwas in deinen Ablagen geändert.",
      newsFailed: "Was andere geändert haben, ließ sich nicht laden.",
      someone: "Jemand",
      visitor: "Ein Besucher eines Links",
      system: "Dateien",
      did: (action: string) =>
        (
          ({
            "file.create": "hat",
            "folder.create": "hat",
            "file.upload": "hat",
            "file.overwrite": "hat",
            "file.edit": "hat",
            "item.rename": "hat",
            "item.move": "hat",
            "item.copy": "hat",
            "item.trash": "hat",
            "item.restore": "hat",
            "share.create": "hat",
            "share.revoke": "hat den Link zu",
            "version.restore": "hat eine Version von",
          }) as Record<string, string>
        )[action] ?? "hat",
      /** The words after the thing, where the language puts some there. */
      didAfter: (action: string) =>
        (
          ({
            "file.create": "angelegt",
            "folder.create": "angelegt",
            "file.upload": "hochgeladen",
            "file.overwrite": "überschrieben",
            "file.edit": "bearbeitet",
            "item.rename": "umbenannt",
            "item.move": "verschoben",
            "item.copy": "kopiert",
            "item.trash": "in den Papierkorb gelegt",
            "item.restore": "wiederhergestellt",
            "share.create": "geteilt",
            "share.revoke": "widerrufen",
            "version.restore": "wiederhergestellt",
          }) as Record<string, string>
        )[action] ?? "geändert",
      uploadedMany: (upload: { count: number; photos: boolean }) => `hat ${upload.count} ${upload.photos ? "Fotos" : "Dateien"} in`,
      uploadedManyAfter: "hochgeladen",
      morePictures: (count: number) => `und ${count} weitere`,
      what: (action: string) =>
        (
          ({
            opened: "geöffnet",
            downloaded: "heruntergeladen",
            "file.create": "angelegt",
            "folder.create": "angelegt",
            "file.upload": "hochgeladen",
            "file.overwrite": "überschrieben",
            "file.edit": "bearbeitet",
            "item.rename": "umbenannt",
            "item.move": "verschoben",
            "item.copy": "kopiert",
            "item.restore": "wiederhergestellt",
            "version.restore": "wiederhergestellt",
            "share.create": "geteilt",
          }) as Record<string, string>
        )[action] ?? "geändert",
    },
  },
});

export type StartMessages = ReturnType<typeof startMessages.resolve>["t"];

export const useStartMessages = () => {
  const locale = useLocale();
  return () => startMessages.resolve([locale()]).t;
};
