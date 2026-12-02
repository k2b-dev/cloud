import { i18n } from "@k2b/stdlib";

/** Words Cloud adds around a Code page, outside its frame. The Code's own texts are never translated. */
export const codePageMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      newDataTitle: "New data available",
      refreshFailedTitle: "Refresh failed",
      actionFailedTitle: "Action not completed",
      outcomeUnknownTitle: "Outcome unknown",
      sending: "Sending…",
      newData: "This page has new data.",
      refresh: "Refresh",
      retry: "Try again",
      refreshFailed: "Could not load the page again.",
      actionFailed: "The action did not complete.",
      signInRequired: "Your session ended. Sign in again and repeat the step.",
      csrfRequired: "This page is out of date. Reload it and repeat the step.",
      rateLimited: "Too many requests. Wait a minute and try again.",
      timeout: "The Code did not answer in time. Check the result before you try again.",
      busy: "The Code is busy. Try again in a moment.",
      unavailable: "The Code could not answer. Try again later.",
      tooLarge: "The input is too large.",
      answerLost: "The answer was lost. Check whether the step took effect before you send it again.",
      accessDenied: "This page now shows data you may not read. Ask the person who owns the page for access.",
      codePage: "Code page",
      from: ({ title, owner }: { title: string; owner: string }) => `From the Code page “${title}” · ${owner}`,
      openExternalTitle: "Open another website?",
      openExternal: ({ host }: { host: string }) => `This page wants to open ${host} in a new tab. Open it only if you trust the site.`,
      open: "Open",
      pageAsksTitle: "The Code page asks",
      unconfirmed: "The page changed what it would send after you answered, so nothing was sent.",
      ok: "OK",
      linkRefused: "This link does not lead anywhere Cloud can open.",
    },
    de: {
      newDataTitle: "Neue Daten verfügbar",
      refreshFailedTitle: "Aktualisieren fehlgeschlagen",
      actionFailedTitle: "Aktion nicht abgeschlossen",
      outcomeUnknownTitle: "Ergebnis unklar",
      sending: "Wird gesendet…",
      newData: "Diese Seite hat neue Daten.",
      refresh: "Aktualisieren",
      retry: "Erneut versuchen",
      refreshFailed: "Die Seite konnte nicht neu geladen werden.",
      actionFailed: "Die Aktion wurde nicht abgeschlossen.",
      signInRequired: "Deine Sitzung ist abgelaufen. Melde dich neu an und wiederhole den Schritt.",
      csrfRequired: "Diese Seite ist veraltet. Lade sie neu und wiederhole den Schritt.",
      rateLimited: "Zu viele Anfragen. Warte eine Minute und versuche es erneut.",
      timeout: "Der Code hat nicht rechtzeitig geantwortet. Prüfe das Ergebnis, bevor du es erneut versuchst.",
      busy: "Der Code ist ausgelastet. Versuche es gleich noch einmal.",
      unavailable: "Der Code konnte nicht antworten. Versuche es später erneut.",
      tooLarge: "Die Eingabe ist zu groß.",
      answerLost: "Die Antwort ging verloren. Prüfe, ob der Schritt gewirkt hat, bevor du ihn erneut sendest.",
      accessDenied: "Diese Seite zeigt jetzt Daten, die du nicht lesen darfst. Bitte die Person, der die Seite gehört, um Zugriff.",
      codePage: "Code-Seite",
      from: ({ title, owner }) => `Von der Code-Seite „${title}“ · ${owner}`,
      openExternalTitle: "Andere Website öffnen?",
      openExternal: ({ host }) => `Diese Seite möchte ${host} in einem neuen Tab öffnen. Öffne sie nur, wenn du der Website vertraust.`,
      open: "Öffnen",
      pageAsksTitle: "Die Code-Seite fragt",
      unconfirmed: "Die Seite hat nach deiner Antwort geändert, was sie senden würde. Deshalb wurde nichts gesendet.",
      ok: "OK",
      linkRefused: "Dieser Link führt nirgendwohin, wo Cloud ihn öffnen kann.",
    },
  },
});
export type CodePageMessages = ReturnType<typeof codePageMessages.resolve>["t"];

/** Hosting answers with stable codes; the page names them in the reader's language. */
export function codePageFailure(t: CodePageMessages, code: string | undefined, fallback: string): string {
  switch (code) {
    case "code_sign_in_required":
      return t.signInRequired;
    case "code_csrf_required":
      return t.csrfRequired;
    case "code_request_rate_limit":
      return t.rateLimited;
    case "code_request_timeout":
      return t.timeout;
    case "code_request_busy":
      return t.busy;
    case "code_request_size_limit":
      return t.tooLarge;
    case "code_answer_lost":
      return t.answerLost;
    case "code_page_access_denied":
      return t.accessDenied;
    case "code_request_failed":
    case "code_route_changed":
      return t.unavailable;
    default:
      return fallback;
  }
}
