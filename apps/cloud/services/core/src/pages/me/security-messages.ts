import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui/v2";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      passkeyIntro: "Use a fingerprint, your face or your device PIN to sign in with a passkey.",
      secondPasskey: "Add a second passkey so you can still sign in without this device.",
      devices: "Devices for sign-in approvals",
      noDevice: "No device connected",
      appSignIn: "App sign-in",
      noSignIns: "No sign-ins in recent account activity.",
      disabled: "App sign-in is turned off here. You can still use passkeys.",
      learnMore: "Learn more",
      connectApp: "Connect the Cloud app",
      disabledHelp: "The app lets you approve a computer sign-in on your phone. Contact your administrator if you need this option.",
      passwordHint: "For signing in to FreeIPA.",
      manage: "Manage",
      tools: "Access for tools",
      scripts: "For scripts and the command line",
      accountCount: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: `${count} service account`, other: `${count} service accounts` }),
      keyExpiresSoon: "A key expires soon",
      session: "Current session",
      browser: ({ name, os }: { name: string; os: string }) => `${name} on ${os}`,
      macOrIpad: "Mac or iPad",
      active: "Active",
      signOutHere: "Sign out here",
      signOutTitle: "Sign out of this browser?",
      signOutHint: "You’ll stay signed in on your other devices.",
      recent: "Recent sign-ins",
      all: "All",
      unknown: "Unfamiliar sign-in?",
      reviewHint: "Check which device was used. Remove any passkeys you don’t recognize and notify your administrator.",
      review: "Review sign-ins",
    },
    de: {
      passkeyIntro: "Mit einem Passkey meldest du dich per Fingerabdruck, Gesicht oder Geräte-PIN an.",
      secondPasskey: "Hinterlege einen zweiten Passkey, damit du auch ohne dieses Gerät in dein Konto kommst.",
      devices: "Geräte für Anmeldebestätigungen",
      noDevice: "Kein Gerät verbunden",
      appSignIn: "Anmeldung per App",
      noSignIns: "Keine Anmeldungen unter den letzten Kontoaktivitäten.",
      disabled: "Die Anmeldung per Cloud-App ist hier deaktiviert. Deine Passkeys funktionieren weiterhin.",
      learnMore: "Mehr erfahren",
      connectApp: "Cloud-App verbinden",
      disabledHelp:
        "Mit der App kannst du Anmeldungen am Computer auf deinem Telefon bestätigen. Wenn du das brauchst, wende dich an deine Administration.",
      passwordHint: "Für die Anmeldung bei FreeIPA.",
      manage: "Verwalten",
      tools: "Zugriff für Werkzeuge",
      scripts: "Für Skripte und die Kommandozeile",
      accountCount: ({ count }) => i18n.plural(count, "de", { one: `${count} Dienstkonto`, other: `${count} Dienstkonten` }),
      keyExpiresSoon: "Ein Schlüssel läuft bald ab",
      session: "Aktuelle Sitzung",
      browser: ({ name, os }) => `${name} auf ${os}`,
      macOrIpad: "Mac oder iPad",
      active: "Aktiv",
      signOutHere: "Hier abmelden",
      signOutTitle: "Diesen Browser abmelden?",
      signOutHint: "Andere Geräte bleiben angemeldet.",
      recent: "Letzte Anmeldungen",
      all: "Alle",
      unknown: "Unbekannte Anmeldung?",
      reviewHint: "Prüfe zuerst, welches Gerät verwendet wurde. Entferne unbekannte Passkeys und informiere deine Administration.",
      review: "Anmeldungen prüfen",
    },
  },
});

export const useSecurityMessages = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
};
