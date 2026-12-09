import { i18n } from "@k2b/stdlib";

export const takeoverMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: ({ name, source }: { name: string; source: string }) => `Move ${name} to ${source}`,
      lede: ({ uid, source }: { uid: string; source: string }) =>
        `${uid} is signed out everywhere and then signs in with ${source}. Username, groups and access stay.`,
      move: ({ source }: { source: string }) => `Move to ${source}`,
      confirmIdentity: "Confirm identity",
      confirmIdentityHint: "Moving an account needs a sign-in from the last ten minutes.",
      cancel: "Cancel",
      administratorTitle: "Administrators stay in Core",
      administrator: ({ name }: { name: string }) => `Remove administrator authority from ${name} first, then move the account.`,
      notCoreTitle: "This account cannot move",
      notCore: ({ source }: { source: string }) => `Only an account that Core manages can move to ${source}.`,
      linuxIdentityTitle: "The Linux identity stays in Core",
      linuxIdentity: ({ name, source }: { name: string; source: string }) =>
        `${name} has a Linux identity from Core, so the account cannot move to ${source} yet. Their files keep their owner.`,
      notOwnerTitle: ({ source }: { source: string }) => `${source} does not manage accounts yet`,
      notOwner: ({ source }: { source: string }) => `Accounts can move once ${source} manages the accounts of this Cloud.`,
      unavailableTitle: "The account was not moved",
      unavailable: "Try again in a moment.",
    },
    de: {
      title: ({ name, source }: { name: string; source: string }) => `${name} zu ${source} verschieben`,
      lede: ({ uid, source }: { uid: string; source: string }) =>
        `${uid} wird überall abgemeldet und meldet sich danach über ${source} an. Benutzername, Gruppen und Zugriffe bleiben.`,
      move: ({ source }: { source: string }) => `Zu ${source} verschieben`,
      confirmIdentity: "Identität bestätigen",
      confirmIdentityHint: "Für den Wechsel brauchst du eine Anmeldung aus den letzten zehn Minuten.",
      cancel: "Abbrechen",
      administratorTitle: "Admins bleiben im Core",
      administrator: ({ name }: { name: string }) => `Entziehe ${name} zuerst die Adminrechte, dann verschiebe das Konto.`,
      notCoreTitle: "Dieses Konto kann nicht wechseln",
      notCore: ({ source }: { source: string }) => `Nur ein Konto, das der Core verwaltet, kann zu ${source} wechseln.`,
      linuxIdentityTitle: "Die Linux-Identität bleibt im Core",
      linuxIdentity: ({ name, source }: { name: string; source: string }) =>
        `${name} hat eine Linux-Identität aus dem Core, darum kann das Konto noch nicht zu ${source} wechseln. Die Dateien behalten ihren Besitzer.`,
      notOwnerTitle: ({ source }: { source: string }) => `${source} verwaltet noch keine Konten`,
      notOwner: ({ source }: { source: string }) => `Konten können wechseln, sobald ${source} die Konten dieser Cloud verwaltet.`,
      unavailableTitle: "Das Konto wurde nicht verschoben",
      unavailable: "Versuch es gleich noch einmal.",
    },
  },
});
