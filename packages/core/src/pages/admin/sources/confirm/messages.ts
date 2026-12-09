import { i18n } from "@k2b/stdlib";

export const sourceSwitchMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: ({ source }: { source: string }) => `Let ${source} manage the accounts`,
      lede: ({ source }: { source: string }) =>
        `${source} takes over every account and group it holds in Cloud. Access stays as it is; Core no longer writes them.`,
      fingerprint: "Preview fingerprint",
      fingerprintHint: "Compare it with the preview in the CLI. Confirm only when both match.",
      confirm: "Confirm takeover",
      confirmIdentity: "Confirm identity",
      confirmIdentityHint: "A takeover needs a sign-in from the last ten minutes.",
      ticket: "Ticket",
      ticketHint: ({ until }: { until: string }) =>
        `Paste it when the CLI asks for it. It is shown only once and works until ${until} UTC.`,
      switchedTitle: ({ source }: { source: string }) => `${source} manages the accounts`,
      switched: "To let Core manage them again, give them back. Core's directory sync then writes them again.",
      giveBack: "Give back to Core",
      returnedTitle: "Core manages the accounts again",
      returned: "Requests that wait in the application stay there until the next takeover.",
      busyTitle: "Nothing was changed",
      busy: "Another write of these accounts is still running. Try again in a moment.",
      invalidTitle: "This link has no preview",
      invalid: "Open the link the CLI printed with the preview.",
      unavailableTitle: "No ticket was issued",
      unavailable: "Try again in a moment.",
      back: "Back to the administration",
    },
    de: {
      title: ({ source }: { source: string }) => `${source} die Konten verwalten lassen`,
      lede: ({ source }: { source: string }) =>
        `${source} übernimmt alle Konten und Gruppen, die es in der Cloud hat. Zugriffe bleiben, wie sie sind; der Core schreibt sie nicht mehr.`,
      fingerprint: "Fingerabdruck der Vorschau",
      fingerprintHint: "Vergleiche ihn mit der Vorschau in der CLI. Bestätige nur, wenn beide gleich sind.",
      confirm: "Übernahme bestätigen",
      confirmIdentity: "Identität bestätigen",
      confirmIdentityHint: "Für die Übernahme brauchst du eine Anmeldung aus den letzten zehn Minuten.",
      ticket: "Ticket",
      ticketHint: ({ until }: { until: string }) =>
        `Füge es ein, wenn die CLI danach fragt. Es wird nur einmal gezeigt und gilt bis ${until} UTC.`,
      switchedTitle: ({ source }: { source: string }) => `${source} verwaltet die Konten`,
      switched: "Damit der Core sie wieder verwaltet, gib sie zurück. Der Verzeichnis-Abgleich des Core schreibt sie dann wieder.",
      giveBack: "An den Core zurückgeben",
      returnedTitle: "Der Core verwaltet die Konten wieder",
      returned: "Anträge, die in der Anwendung warten, bleiben dort bis zur nächsten Übernahme.",
      busyTitle: "Nichts wurde geändert",
      busy: "Ein anderer Schreibvorgang dieser Konten läuft noch. Versuch es gleich noch einmal.",
      invalidTitle: "Dieser Link hat keine Vorschau",
      invalid: "Öffne den Link, den die CLI mit der Vorschau ausgegeben hat.",
      unavailableTitle: "Es wurde kein Ticket ausgestellt",
      unavailable: "Versuch es gleich noch einmal.",
      back: "Zurück zur Verwaltung",
    },
  },
});
