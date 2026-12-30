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
    },
    de: {
      browserSignInRequired: "API Keys und Passkeys lassen sich nur im Browser anlegen.",
      sshKeysInBrowser: "SSH-Schlüssel lassen sich nur im Browser ändern.",
      reauthenticate: "Zur Bestätigung der Identität erneut anmelden.",
      forbidden: "Dieses Konto kann keinen neuen Zugang anlegen.",
      methodUnavailable: "Dieser Anmeldeweg ist für dieses Konto nicht verfügbar.",
      emergencyServiceAccount: "Das Notfallkonto kann keine Dienstkonten anlegen. Melde dich mit deinem eigenen Konto an.",
      serviceAccountsForPerson:
        "Ein API-Schlüssel oder ein Dienstkonto kann die Dienstkonten einer Person weder sehen noch ändern. Melde dich als diese Person an.",
    },
  },
});
