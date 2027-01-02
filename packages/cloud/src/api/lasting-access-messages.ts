import { i18n } from "@k2b/stdlib";

export const lastingAccessApiMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      browserSignInRequired: "Create API keys and passkeys in the browser.",
      sshKeysInBrowser: "Change SSH keys in the browser.",
      reauthenticate: "Sign in again to confirm it is you.",
      forbidden: "This account cannot create new access.",
      methodUnavailable: "This sign-in method is unavailable for this account.",
      emergencyServiceAccount: "The emergency account cannot create service accounts. Sign in with your own account.",
      serviceAccountsForPerson:
        "An API key or a service account cannot see or change the service accounts of a person. Sign in as this person.",
      serviceAccountMissing: "You have no such service account. Check the ID in the list of your service accounts.",
      serviceAccountKeyMissing: "This service account has no such API key. It may have been removed or replaced already.",
      serviceAccountDisabled:
        "An administrator disabled this service account, so it cannot get an API key. Ask an administrator to enable it, or delete it.",
      serviceAccountHasKey: "This service account already has a valid API key. Replace that key instead.",
      serviceAccountKeyChanged: "This API key was already replaced or removed. Load the list again.",
      serviceAccountBusy: "Somebody is changing access at the same moment, so nothing was changed. Try again.",
      apiKeyEndInPast: "The end of the API key must be in the future.",
      apiKeysMoved: ({ page }: { page: string }) =>
        `Every API key now belongs to a service account. Look after your keys on this page: ${page} To do it in the terminal, run “cld plugins update account” and then “cld account service-accounts list”. If you choose a profile with --profile, add it to both commands.`,
    },
    de: {
      browserSignInRequired: "API-Schlüssel und Passkeys lassen sich nur im Browser anlegen.",
      sshKeysInBrowser: "SSH-Schlüssel lassen sich nur im Browser ändern.",
      reauthenticate: "Zur Bestätigung der Identität erneut anmelden.",
      forbidden: "Dieses Konto kann keinen neuen Zugang anlegen.",
      methodUnavailable: "Dieser Anmeldeweg ist für dieses Konto nicht verfügbar.",
      emergencyServiceAccount: "Das Notfallkonto kann keine Dienstkonten anlegen. Melde dich mit deinem eigenen Konto an.",
      serviceAccountsForPerson:
        "Ein API-Schlüssel oder ein Dienstkonto kann die Dienstkonten einer Person weder sehen noch ändern. Melde dich als diese Person an.",
      serviceAccountMissing: "Du hast kein solches Dienstkonto. Prüfe die ID in der Liste deiner Dienstkonten.",
      serviceAccountKeyMissing: "Dieses Dienstkonto hat keinen solchen API-Schlüssel. Vielleicht wurde er schon entfernt oder ersetzt.",
      serviceAccountDisabled:
        "Ein Administrator hat dieses Dienstkonto deaktiviert, deshalb bekommt es keinen API-Schlüssel. Bitte einen Administrator, es zu aktivieren, oder lösche es.",
      serviceAccountHasKey: "Dieses Dienstkonto hat schon einen gültigen API-Schlüssel. Ersetze stattdessen diesen Schlüssel.",
      serviceAccountKeyChanged: "Dieser API-Schlüssel wurde schon ersetzt oder entfernt. Lade die Liste neu.",
      serviceAccountBusy: "Im selben Moment ändert jemand Zugriffe, deshalb wurde nichts geändert. Versuche es noch einmal.",
      apiKeyEndInPast: "Der API-Schlüssel muss in der Zukunft enden.",
      apiKeysMoved: ({ page }: { page: string }) =>
        `Jeder API-Schlüssel gehört jetzt zu einem Dienstkonto. Um deine Schlüssel kümmerst du dich auf dieser Seite: ${page} Im Terminal geht es mit „cld plugins update account“ und danach „cld account service-accounts list“. Wenn du mit --profile ein Profil wählst, gib es bei beiden Befehlen an.`,
    },
  },
});
