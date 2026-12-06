import { i18n } from "@k2b/stdlib";

type Name = { name: string };
type Version = { version: number };
/** When the refused run started: today's time, or its day and time; null when the page did not load that run. */
type RunWhen = { today: boolean; day: string; time: string } | null;
type Target = { target: string; when: RunWhen };

const ranEn = (when: RunWhen) =>
  when ? `The run ${when.today ? "today" : `on ${when.day}`} at ${when.time} failed because of it.` : "The last run failed because of it.";
const ranDe = (when: RunWhen) =>
  when
    ? `Der Lauf ${when.today ? "heute" : `am ${when.day}`} um ${when.time} ist deshalb fehlgeschlagen.`
    : "Der letzte Lauf ist deshalb fehlgeschlagen.";

/**
 * The words of the Rights tab of the v2 Code page (mockup cloud-dev/code-ueberall v4, `rights()`): what the Code runs
 * as and may do, a version that waits for approval, who sees it and its secrets, plus the head's "access missing"
 * note. Kept apart from `messages.ts` so the tab's words travel with the tab.
 */
export const codeRightsMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      approvalTitle: "Approval",
      withApproval: "With approval",
      approvalLead: ({ version, when }: Version & { when: string }) => `Version ${version} · ${when}`,
      readyYou: "It runs only once you switch it on.",
      readyPlace: ({ name }: Name) => `It runs only once someone who manages ${name} switches it on.`,
      seeChanges: "See changes",
      runsAsTitle: "Runs as",
      runsAsYouLead: "Personal Code runs as the person it belongs to. It can never do more than you.",
      runsAsOtherLead: "Personal Code runs as the person it belongs to. It can never do more than that person.",
      runsAsAccountLead: "This Code runs as its own service account. It may do only what others give it in Access, by its handle.",
      runsAs: "Runs as",
      mayTitle: "What the Code may do",
      mayNone: "Nothing. This Code calls no app.",
      mayInactive: "No version is active yet.",
      mayUnknown: "The rights of the active version cannot be read right now.",
      groupRead: "Read",
      groupChange: "Change",
      groupUnknown: "Other rights",
      groupForbidden: "Not allowed",
      groupRemoved: "No longer requested",
      none: "None.",
      introduced: ({ version }: Version) => `First declared in version ${version}`,
      historyUnknown: "Version history unavailable",
      approvalUnknown: "Approval requirement unavailable",
      granted: ({ when, name, version }: Version & { when: string; name: string | null }) =>
        `Version ${version} approved ${when}${name ? ` by ${name}` : ""}`,
      revoked: ({ when, name, version }: Version & { when: string; name: string | null }) =>
        `Approval for version ${version} revoked ${when}${name ? ` by ${name}` : ""}`,
      removed: ({ version }: Version) => `No longer requested in version ${version}`,
      accessMissing: "Access missing",
      grantAccess: "Give access",
      copyHandle: "Copy handle",
      whoManages: "Who manages it",
      seeRun: "See run",
      grantFailed: "Access cannot be opened right now.",
      whoTitle: "Who sees the Code",
      whoYoursLead: "Personal Code belongs to you alone.",
      whoOtherLead: ({ name }: Name) => `Personal Code of ${name}, shared with you.`,
      whoOtherSomeLead: "Personal Code of someone else, shared with you.",
      whoPlaceLead: ({ name }: Name) => `Whoever manages ${name} decides this; shown here to read.`,
      whoEdit: "See and edit the Code",
      whoEditYou: "only you",
      whoEditPlace: ({ name }: Name) => `whoever manages ${name}`,
      whoPages: "Open pages",
      whoPagesNone: "no pages",
      whoPublic: "Public routes",
      whoPublicNone: "none",
      secretsTitle: "Secrets",
      secretsLead: "Nobody sees the values, not even you. They are blacked out in the log.",
      secretsNone: "None.",
      secretsAdd: "Add secret",
      secretsReplace: "Replace",
      // The head's note and its link to this tab
      missingAccount: ({ name }: Name) => `Access missing: a run failed because “${name}” may not do something it needs.`,
      missingYou: "Access missing: a run failed because you may not do something your Code needs.",
      missingOther: "Access missing: a run failed because the Code may not do something it needs.",
      missingYouAt: ({ target, when }: Target) => `You have no access to ${target}. ${ranEn(when)}`,
      missingOtherAt: ({ name, target, when }: Target & { name: string | null }) =>
        `${name ?? "The person this Code runs as"} has no access to ${target}. ${ranEn(when)}`,
      missingAccountAt: ({ name, target, when }: Target & Name) => `“${name}” has no access to ${target}. ${ranEn(when)}`,
      missingGive: "Give access",
      missingSee: "See rights",
      reviewApproval: "Review",
    },
    de: {
      approvalTitle: "Freigabe",
      withApproval: "Mit Freigabe",
      approvalLead: ({ version, when }: Version & { when: string }) => `Version ${version} · ${when}`,
      readyYou: "Sie läuft erst, wenn du sie einschaltest.",
      readyPlace: ({ name }: Name) => `Sie läuft erst, wenn jemand, der ${name} verwaltet, sie einschaltet.`,
      seeChanges: "Änderungen ansehen",
      runsAsTitle: "Läuft als",
      runsAsYouLead: "Persönlicher Code läuft als die Person, der er gehört. Er kann nie mehr als du.",
      runsAsOtherLead: "Persönlicher Code läuft als die Person, der er gehört. Er kann nie mehr als diese Person.",
      runsAsAccountLead: "Der Code läuft als eigenes Dienstkonto. Es darf nur, was man ihm im Zugriff mit seiner Kennung gibt.",
      runsAs: "Läuft als",
      mayTitle: "Was der Code darf",
      mayNone: "Nichts. Dieser Code ruft keine App auf.",
      mayInactive: "Es ist noch keine Version aktiv.",
      mayUnknown: "Die Rechte der aktiven Version lassen sich gerade nicht lesen.",
      groupRead: "Lesen",
      groupChange: "Ändern",
      groupUnknown: "Weitere Rechte",
      groupForbidden: "Nicht erlaubt",
      groupRemoved: "Nicht mehr angefordert",
      none: "Keine.",
      introduced: ({ version }: Version) => `Erstmals in Version ${version}`,
      historyUnknown: "Versionsherkunft nicht verfügbar",
      approvalUnknown: "Freigabeanforderung nicht verfügbar",
      granted: ({ when, name, version }: Version & { when: string; name: string | null }) =>
        `Version ${version} freigegeben ${when}${name ? ` von ${name}` : ""}`,
      revoked: ({ when, name, version }: Version & { when: string; name: string | null }) =>
        `Freigabe für Version ${version} widerrufen ${when}${name ? ` von ${name}` : ""}`,
      removed: ({ version }: Version) => `Ab Version ${version} nicht mehr angefordert`,
      accessMissing: "Zugriff fehlt",
      grantAccess: "Zugriff geben",
      copyHandle: "Kennung kopieren",
      whoManages: "Wer es verwaltet",
      seeRun: "Lauf ansehen",
      grantFailed: "Der Zugriff lässt sich gerade nicht öffnen.",
      whoTitle: "Wer den Code sieht",
      whoYoursLead: "Persönlicher Code gehört nur dir.",
      whoOtherLead: ({ name }: Name) => `Persönlicher Code von ${name}, mit dir geteilt.`,
      whoOtherSomeLead: "Persönlicher Code einer anderen Person, mit dir geteilt.",
      whoPlaceLead: ({ name }: Name) => `Legt fest, wer ${name} verwaltet; hier nur zum Nachlesen.`,
      whoEdit: "Code ansehen und bearbeiten",
      whoEditYou: "nur du",
      whoEditPlace: ({ name }: Name) => `wer ${name} verwaltet`,
      whoPages: "Seiten öffnen",
      whoPagesNone: "keine Seiten",
      whoPublic: "Öffentliche Routen",
      whoPublicNone: "keine",
      secretsTitle: "Secrets",
      secretsLead: "Die Werte sieht niemand, auch du nicht. Im Log sind sie geschwärzt.",
      secretsNone: "Keine.",
      secretsAdd: "Secret hinzufügen",
      secretsReplace: "Ersetzen",
      missingAccount: ({ name }: Name) => `Zugriff fehlt: Ein Lauf ist fehlgeschlagen, weil „${name}“ etwas nicht darf, das er braucht.`,
      missingYou: "Zugriff fehlt: Ein Lauf ist fehlgeschlagen, weil du etwas nicht darfst, das dein Code braucht.",
      missingOther: "Zugriff fehlt: Ein Lauf ist fehlgeschlagen, weil der Code etwas nicht darf, das er braucht.",
      missingYouAt: ({ target, when }: Target) => `Du hast keinen Zugriff auf ${target}. ${ranDe(when)}`,
      missingOtherAt: ({ name, target, when }: Target & { name: string | null }) =>
        `${name ?? "Die Person, als die der Code läuft,"} hat keinen Zugriff auf ${target}. ${ranDe(when)}`,
      missingAccountAt: ({ name, target, when }: Target & Name) => `„${name}“ hat keinen Zugriff auf ${target}. ${ranDe(when)}`,
      missingGive: "Zugriff geben",
      missingSee: "Rechte ansehen",
      reviewApproval: "Ansehen",
    },
  },
});

export type CodeRightsMessages = ReturnType<(typeof codeRightsMessages)["resolve"]>["t"];
