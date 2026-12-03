import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";

/** The words of the trash on v2 (cloud-dev/files-v2-mockup v4, image 19). */
export const trashMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: (storage: string) => `Trash of ${storage}`,
      count: (count: number) => (count === 1 ? "1 entry" : `${count} entries`),
      countMore: (count: number) => `${count}+ entries`,
      kept: "kept until an administrator empties it",
      storage: "Storage",
      switchStorage: "Show the trash of another storage",
      name: "Name",
      formerly: "Formerly in",
      deleted: "Deleted",
      restore: "Restore",
      restoreName: (name: string) => `Restore ${name}`,
      restored: (name: string) => `${name} is back in its folder.`,
      restoreFailed: "The entry could not be restored.",
      unconfirmed: "Not confirmed yet",
      restoring: "Being restored",
      today: (time: string) => `today, ${time}`,
      yesterday: (time: string) => `yesterday, ${time}`,
      someone: "Someone",
      empty: "The trash of this storage is empty. Deleted files and folders wait here until an administrator empties it.",
      failed: "The trash of this storage could not be loaded.",
      loadMore: "Show more",
      retry: "Try again",
      cancel: "Cancel",
      restoreTo: (name: string) => `Restore ${name} to …`,
      restorePath: "Place in this storage",
      restoreHint: "The folder path and name it comes back under, such as Projects/Offer.pdf.",
      moreFailed: "More entries could not be loaded.",
      cloudUnavailable: "Your Cloud storage could not be reached; its trash is missing from the list.",
      freeipaUnavailable: "Your FreeIPA storage could not be reached; its trash is missing from the list.",
    },
    de: {
      title: (storage: string) => `Papierkorb von ${storage}`,
      count: (count: number) => (count === 1 ? "1 Eintrag" : `${count} Einträge`),
      countMore: (count: number) => `${count}+ Einträge`,
      kept: "bleiben, bis die Administration leert",
      storage: "Ablage",
      switchStorage: "Papierkorb einer anderen Ablage zeigen",
      name: "Name",
      formerly: "Früher in",
      deleted: "Gelöscht",
      restore: "Wiederherstellen",
      restoreName: (name: string) => `${name} wiederherstellen`,
      restored: (name: string) => `${name} ist wieder in seinem Ordner.`,
      restoreFailed: "Der Eintrag ließ sich nicht wiederherstellen.",
      unconfirmed: "Noch unbestätigt",
      restoring: "Wird wiederhergestellt",
      today: (time: string) => `heute, ${time}`,
      yesterday: (time: string) => `gestern, ${time}`,
      someone: "Jemand",
      empty: "Der Papierkorb dieser Ablage ist leer. Gelöschte Dateien und Ordner warten hier, bis die Administration leert.",
      failed: "Der Papierkorb dieser Ablage ließ sich nicht laden.",
      loadMore: "Mehr anzeigen",
      retry: "Erneut versuchen",
      cancel: "Abbrechen",
      restoreTo: (name: string) => `${name} wiederherstellen nach …`,
      restorePath: "Ort in dieser Ablage",
      restoreHint: "Ordnerpfad und Name, unter dem der Eintrag zurückkommt, etwa Projekte/Angebot.pdf.",
      moreFailed: "Weitere Einträge ließen sich nicht laden.",
      cloudUnavailable: "Deine Cloud-Ablagen sind gerade nicht erreichbar; ihr Papierkorb fehlt in der Auswahl.",
      freeipaUnavailable: "Deine FreeIPA-Ablagen sind gerade nicht erreichbar; ihr Papierkorb fehlt in der Auswahl.",
    },
  },
});

export type TrashMessages = ReturnType<typeof trashMessages.resolve>["t"];

export const useTrashMessages = () => {
  const locale = useLocale();
  return () => trashMessages.resolve([locale()]).t;
};
