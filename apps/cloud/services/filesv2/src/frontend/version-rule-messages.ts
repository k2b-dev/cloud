import { i18n } from "@k2b/stdlib";
import type { VersionRetention, VersionRule } from "../contracts";

const list = (parts: readonly string[], word: string) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${word} ${parts.at(-1)}`;
/** One phrase per number above zero; a number of zero says nothing. */
const phrases = (parts: readonly [number, string, string][]) =>
  parts.filter(([number]) => number > 0).map(([number, one, many]) => (number === 1 ? one : many));

/** Which versions of a file stay: one short line at a file, and the full sentences where an administrator sets it. */
const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      line: ({ last, days, weeks, months }: VersionRetention) => {
        const also = phrases([
          [days, "1 day", `${days} days`],
          [weeks, "1 week", `${weeks} weeks`],
          [months, "1 month", `${months} months`],
        ]);
        const newest = last === 1 ? "The last version stays" : `The last ${last} versions stay`;
        return `${newest}${also.length > 0 ? `, plus one each from ${list(also, "and")}` : ""}.`;
      },
      paused: "At the moment, no version is removed.",
      server: "The file server decides which versions stay.",
      sentences: ({ last, days, weeks, months }: VersionRetention) => {
        const also = phrases([
          [days, "of the last day", `of each of the last ${days} days`],
          [weeks, "of the last week", `of each of the last ${weeks} weeks`],
          [months, "of the last month", `of each of the last ${months} months`],
        ]);
        return [
          `Besides the current content, each file keeps its last ${last === 1 ? "version" : `${last} versions`}.`,
          ...(also.length > 0
            ? [
                `It also keeps the newest version ${list(also, "and")}.`,
                "Days, weeks and months without a version do not count. A day begins at midnight UTC, a week on Monday.",
              ]
            : []),
          "All other versions are removed. Pinned versions always stay and are not counted.",
        ].join(" ");
      },
    },
    de: {
      line: ({ last, days, weeks, months }) => {
        const also = phrases([
          [days, "1 Tag", `${days} Tagen`],
          [weeks, "1 Woche", `${weeks} Wochen`],
          [months, "1 Monat", `${months} Monaten`],
        ]);
        const newest = last === 1 ? "Es bleibt die letzte Version" : `Es bleiben die letzten ${last} Versionen`;
        return `${newest}${also.length > 0 ? `, dazu je eine aus ${list(also, "und")}` : ""}.`;
      },
      paused: "Zurzeit wird keine Version entfernt.",
      server: "Welche Versionen bleiben, bestimmt der Dateiserver.",
      sentences: ({ last, days, weeks, months }) => {
        const also = phrases([
          [days, "aus dem letzten Tag", `aus jedem der letzten ${days} Tage`],
          [weeks, "aus der letzten Woche", `aus jeder der letzten ${weeks} Wochen`],
          [months, "aus dem letzten Monat", `aus jedem der letzten ${months} Monate`],
        ]);
        return [
          last === 1
            ? "Neben dem aktuellen Inhalt bleibt von jeder Datei die letzte Version."
            : `Neben dem aktuellen Inhalt bleiben von jeder Datei die letzten ${last} Versionen.`,
          ...(also.length > 0
            ? [
                `Dazu bleibt die neueste Version ${list(also, "und")}.`,
                "Tage, Wochen und Monate ohne Version zählen nicht. Ein Tag beginnt um Mitternacht UTC, eine Woche am Montag.",
              ]
            : []),
          "Alle anderen Versionen werden entfernt. Angeheftete Versionen bleiben immer und zählen nicht mit.",
        ].join(" ");
      },
    },
  },
});

export const versionRuleLine = (locale: string, rule: VersionRule): string => {
  const { t } = catalog.resolve([locale]);
  return rule === "paused" ? t.paused : rule === "server" ? t.server : t.line(rule);
};
export const versionRuleSentences = (locale: string, rule: VersionRetention): string => catalog.resolve([locale]).t.sentences(rule);
