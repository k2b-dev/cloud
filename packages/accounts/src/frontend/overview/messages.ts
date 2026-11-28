import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createMemo } from "solid-js";

/** The words of the Accounts overview on v2 that the shared catalog does not have. */
export const overviewMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      views: "Views",
      activity: "Activity",
      yourAccount: "Your account",
      yourGroups: "Your groups",
      noGroups: "You are not in any group yet.",
      youManage: "you manage",
      expiresOn: ({ when }: { when: string }) => `expires ${when}`,
      expiredOn: ({ when }: { when: string }) => `Expired ${when}`,
      noExpiry: "does not expire",
      logs: "Logs",
      accounts: ({ count, text }: { count: number; text: string }) =>
        i18n.plural(count, "en", { one: "1 account", other: `${text} accounts` }),
      sourceCounts: ({ freeIpa, local }: { freeIpa: string; local: string }) => `${freeIpa} from FreeIPA, ${local} local`,
      lastSync: ({ when }: { when: string }) => `synced ${when}`,
      requestsWaiting: ({ count, text }: { count: number; text: string }) =>
        i18n.plural(count, "en", { one: "1 request waiting", other: `${text} requests waiting` }),
      expiringSoon: ({ count, text }: { count: number; text: string }) =>
        i18n.plural(count, "en", { one: "1 expires within 30 days", other: `${text} expire within 30 days` }),
      syncErrors: ({ count }: { count: number }) =>
        i18n.plural(count, "en", { one: "FreeIPA: 1 error", other: `FreeIPA: ${count} errors` }),
      failedRuns: ({ count }: { count: number }) => i18n.plural(count, "en", { one: "1 run failed", other: `${count} runs failed` }),
      runsOk: ({ ok, runs }: { ok: number; runs: number }) => `${ok} of ${runs} runs without errors`,
      cleanRuns: ({ names, runs }: { names: string; runs: string }) => `${names}: ${runs} of ${runs} runs without errors`,
      noRunsYet: ({ names }: { names: string }) => `${names}: no run yet`,
      allActivity: "All activity",
      activityFailed: "The latest changes could not be read.",
    },
    de: {
      views: "Ansichten",
      activity: "Aktivität",
      yourAccount: "Dein Konto",
      yourGroups: "Deine Gruppen",
      noGroups: "Du bist noch in keiner Gruppe.",
      youManage: "verwaltest du",
      expiresOn: ({ when }) => `läuft ab ${when}`,
      expiredOn: ({ when }) => `Abgelaufen am ${when}`,
      noExpiry: "läuft nicht ab",
      logs: "Protokolle",
      accounts: ({ count, text }) => i18n.plural(count, "de", { one: "1 Konto", other: `${text} Konten` }),
      sourceCounts: ({ freeIpa, local }) => `${freeIpa} aus FreeIPA, ${local} lokal`,
      lastSync: ({ when }) => `abgeglichen ${when}`,
      requestsWaiting: ({ count, text }) => i18n.plural(count, "de", { one: "1 Anfrage wartet", other: `${text} Anfragen warten` }),
      expiringSoon: ({ count, text }) =>
        i18n.plural(count, "de", { one: "1 läuft in 30 Tagen ab", other: `${text} laufen in 30 Tagen ab` }),
      syncErrors: ({ count }) => `FreeIPA: ${count} Fehler`,
      failedRuns: ({ count }) => i18n.plural(count, "de", { one: "1 Lauf mit Fehler", other: `${count} Läufe mit Fehler` }),
      runsOk: ({ ok, runs }) => `${ok} von ${runs} Läufen ohne Fehler`,
      cleanRuns: ({ names, runs }) => `${names}: ${runs} von ${runs} Läufen ohne Fehler`,
      noRunsYet: ({ names }) => `${names}: noch kein Lauf`,
      allActivity: "Alle Aktivitäten",
      activityFailed: "Die letzten Änderungen konnten nicht gelesen werden.",
    },
  },
});

export type OverviewMessages = ReturnType<typeof overviewMessages.resolve>["t"];

export const useOverviewMessages = () => {
  const locale = useLocale();
  return createMemo(() => overviewMessages.resolve([locale()]).t);
};
