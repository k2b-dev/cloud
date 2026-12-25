import { i18n } from "@k2b/stdlib";

/** What the site says around the measurement; the measurement itself brings the words of `@k2b/speedtest`. */
export const speedtestPageMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      contacts: "Unlike the other tools, this one contacts a server. It measures your connection to that measurement server.",
      limits: "Up to 2 tests per minute per internet connection. A test can transfer a lot of data; check your data allowance.",
      limitReached: "The measurement server allows 2 tests per minute per internet connection.",
      noServer:
        "Unlike the other tools, the speed test needs a measurement server, and none is configured for this website. Nothing can be measured here.",
    },
    de: {
      contacts:
        "Anders als die anderen Werkzeuge nimmt dieses Verbindung zu einem Server auf. Es misst deine Verbindung zu diesem Messserver.",
      limits: "Höchstens 2 Tests pro Minute je Internetzugang. Eine Messung kann viele Daten übertragen; beachte deinen Datentarif.",
      limitReached: "Der Messserver erlaubt 2 Tests pro Minute je Internetzugang.",
      noServer:
        "Anders als die anderen Werkzeuge braucht der Speedtest einen Messserver, und für diese Website ist keiner eingerichtet. Hier kann nichts gemessen werden.",
    },
  },
});
