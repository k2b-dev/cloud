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
      quickAccess: "Quick access",
      activityOfStorage: "Activity of this storage",
      removeQuickAccess: "Remove from favorites",
      favorites: "Favorites",
      showAllFavorites: (count: number) => `Show all ${count}`,
      showAllFavoritesPlain: "Show all",
      showFewerFavorites: "Show fewer",
      removeFavorite: (name: string) => `Remove ${name} from favorites`,
      favoriteRemoved: "Removed from favorites.",
      favoriteFailed: "The favorite could not be removed.",
      noFavorites: "Mark files or folders with the star in their details.",
      recentTitle: "Opened lately",
      noRecent: "Files you open or download appear here.",
      marksFailed: "Your favorites and recent files could not be loaded.",
      recentFailed: "The files opened lately could not be loaded.",
      changesFailed: "Your own latest changes could not be loaded.",
      changesNotLoaded: "Your latest changes could not be loaded.",
      retry: "Try again",
      cloudUnavailable: "Your Cloud storage could not be reached; it is missing below.",
      freeipaUnavailable: "Your FreeIPA storage could not be reached; it is missing below.",
      today: "Today",
      yesterday: "Yesterday",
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
      quickAccess: "Schnellzugriff",
      activityOfStorage: "Aktivität dieser Ablage",
      removeQuickAccess: "Aus Favoriten entfernen",
      favorites: "Favoriten",
      showAllFavorites: (count: number) => `Alle ${count} anzeigen`,
      showAllFavoritesPlain: "Alle anzeigen",
      showFewerFavorites: "Weniger anzeigen",
      removeFavorite: (name: string) => `${name} aus den Favoriten entfernen`,
      favoriteRemoved: "Aus den Favoriten entfernt.",
      favoriteFailed: "Der Favorit ließ sich nicht entfernen.",
      noFavorites: "Markiere Dateien oder Ordner in ihren Details mit dem Stern.",
      recentTitle: "Zuletzt geöffnet",
      noRecent: "Dateien, die du öffnest oder herunterlädst, erscheinen hier.",
      marksFailed: "Deine Favoriten und letzten Dateien konnten nicht geladen werden.",
      recentFailed: "Die zuletzt geöffneten Dateien ließen sich nicht laden.",
      changesFailed: "Deine letzten Änderungen ließen sich nicht laden.",
      changesNotLoaded: "Deine letzten Änderungen konnten nicht geladen werden.",
      retry: "Erneut versuchen",
      cloudUnavailable: "Deine Cloud-Ablagen sind gerade nicht erreichbar und fehlen unten.",
      freeipaUnavailable: "Deine FreeIPA-Ablagen sind gerade nicht erreichbar und fehlen unten.",
      today: "Heute",
      yesterday: "Gestern",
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

/** What the start page is: "Zuletzt" with the first favorites above it, or every favorite (`?favorites=all`). */
export const startName = (t: StartMessages, allFavorites: boolean) => (allFavorites ? t.favorites : t.recent);

export const useStartMessages = () => {
  const locale = useLocale();
  return () => startMessages.resolve([locale()]).t;
};
