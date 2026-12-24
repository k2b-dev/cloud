import { i18n } from "@k2b/stdlib";

/** Copy of the reading view of a web page in a tab. */
export const webReaderMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      back: "Back",
      forward: "Forward",
      reload: "Fetch again",
      openOwn: "Open in your own browser",
      readingView: "Reading view",
      fetching: "Fetching",
      notFetched: "Not fetched yet",
      today: "today",
      stand: ({ stand }: { stand: string }) => `Reading view · as of ${stand} · without sign-in, scripts, or pictures`,
      missing: "Not included: forms, sign-in, calculators. For those, open the page in your own browser.",
      truncated: "The page is longer; the reading view shows its beginning.",
      approval: "Approval",
      askTitle: "Fetch this page?",
      askWhy:
        "The address is neither in your message nor in a search result nor on a page that was already read. Whoever runs the page sees the whole address.",
      askAddress: "This address is fetched",
      askQuery: ({ query }: { query: string }) => `In it: ${query}`,
      askRemember: "Remembering this website is done in the approval.",
      fetch: "Fetch page",
      dontFetch: "Don’t fetch",
      redirectBlocked: ({ address }: { address: string }) => `The page leads on to an address this chat has not allowed: ${address}`,
      unreadable: "The reading view cannot show this page.",
      unavailable: "Reading views are not set up in this Cloud.",
    },
    de: {
      back: "Zurück",
      forward: "Vor",
      reload: "Neu holen",
      openOwn: "Im eigenen Browser öffnen",
      readingView: "Leseansicht",
      fetching: "Wird geholt",
      notFetched: "Noch nicht geholt",
      today: "heute",
      stand: ({ stand }: { stand: string }) => `Leseansicht · Stand von ${stand} · ohne Anmeldung, ohne Skripte, ohne Bilder`,
      missing: "Nicht dabei: Formulare, Anmeldung, Rechner. Dafür die Seite im eigenen Browser öffnen.",
      truncated: "Die Seite ist länger; die Leseansicht zeigt ihren Anfang.",
      approval: "Freigabe",
      askTitle: "Diese Seite holen?",
      askWhy:
        "Die Adresse steht weder in deiner Nachricht noch in einem Suchergebnis noch auf einer Seite, die schon gelesen wurde. Wer die Seite betreibt, sieht die ganze Adresse.",
      askAddress: "Diese Adresse wird aufgerufen",
      askQuery: ({ query }: { query: string }) => `Darin: ${query}`,
      askRemember: "Für diese Website merken geht in der Freigabe.",
      fetch: "Seite holen",
      dontFetch: "Nicht holen",
      redirectBlocked: ({ address }: { address: string }) =>
        `Die Seite leitet auf eine Adresse weiter, die dieser Chat nicht erlaubt hat: ${address}`,
      unreadable: "Die Leseansicht kann diese Seite nicht zeigen.",
      unavailable: "Leseansichten sind in dieser Cloud nicht eingerichtet.",
    },
  },
});
