import type { AiOpenQuestion } from "@k2b/cloud/ai";
import { CODE_OVERVIEW_MAX_PAGES } from "@k2b/cloud/contracts";
import type { ApprovalPage, PendingApproval } from "@k2b/cloud/contracts/approvals";
import type { CodeActivityReadModel } from "@k2b/cloud/contracts/code-read-model";
import type { WaitingAutomation } from "../waiting-automations";
import type { CodeListDay, CodeListStatsMap, ManagedCodePage } from "./code-list-v4";
import type { CodeCardRun, CodeOverviewItem, CodeOverviewPage } from "./code-overview";

/**
 * Fictional data for "My apps & automations" and "Waiting for you", one export per state of concept gustav-ui-neu v12
 * (picture 27, scene `#meine-apps` and `#wartet`). Render tests and screenshots use the same data; freeze the clock at
 * `FIXTURE_NOW` and use `FIXTURE_TIME_ZONE`.
 */
export const FIXTURE_NOW = "2026-11-14T13:10:00.000Z";
export const FIXTURE_TIME_ZONE = "Europe/Berlin";
/** The person's day in Berlin: 14.11.2026, 00:00 to 24:00 local time. */
const DAY = { from: "2026-11-13T23:00:00.000Z", to: "2026-11-14T23:00:00.000Z" };

/** `chat` and `chat-fehlt`: concept "Automationen als Code" v5, scene `a-apps`; `automation`: scene `a-wartet`. */
export type AppsState = "normal" | "leer" | "laedt" | "fehler" | "lang" | "chat" | "chat-fehlt" | "schlimm" | "ohne-orte" | "orte-fehlen";
export type WaitingState = "normal" | "leer" | "laedt" | "fehler" | "lang" | "automation";

const now = Date.parse(FIXTURE_NOW);
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
/** A local Berlin time of the fixture day, as an instant. */
const local = (time: string) => new Date(Date.parse(`2026-11-14T${time}:00+01:00`)).toISOString();
const uuid = (code: number, index: number) => `${String(code).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** Runs from oldest to newest as letters: o succeeded, f failed, s skipped, r running; returned newest first. */
const runs = (code: number, pattern: string, newestAt: string, hours = 24): CodeCardRun[] =>
  [...pattern]
    .map((letter, index) => {
      const at = new Date(Date.parse(newestAt) - (pattern.length - 1 - index) * hours * 3_600_000).toISOString();
      return {
        id: uuid(code, index + 1),
        state: ({ o: "succeeded", f: "failed", s: "skipped", r: "running" } as const)[letter as "o" | "f" | "s" | "r"],
        createdAt: at,
        startedAt: at,
        endedAt: letter === "r" ? null : new Date(Date.parse(at) + 40_000).toISOString(),
      };
    })
    .reverse();

const activity = (recent: string | null, marks: CodeActivityReadModel["timeline"]["marks"]): CodeActivityReadModel => ({
  week: "2026-11-09T00:00:00.000Z",
  counters: { items: [], more: 0, moreText: null },
  recent: recent ? [{ text: recent, at: ago(30), runId: uuid(9, 1) }] : [],
  timeline: { ...DAY, marks, total: marks.length },
});
const mark = (time: string, state: CodeActivityReadModel["timeline"]["marks"][number]["state"], runId?: string) => ({
  at: local(time),
  state,
  count: 1,
  ...(runId ? { runId } : {}),
});

const automation = (kind: "schedule" | "event", cron: string | null, nextRunAt: string | null) => ({
  entrypoint: "run",
  kind,
  cron,
  nextRunAt,
  lastRun: null,
  missingTargets: [],
});

/** The four cards of picture 27: on, running, last run failed, paused. */
const CARDS = (): CodeOverviewItem[] => {
  const woche = runs(1, "oooooooo", "2026-11-09T06:00:40.000Z", 24 * 7);
  const rueck = runs(2, "ooooosor", new Date(now - 3_000).toISOString(), 5);
  const stoff = runs(3, "ooooooof", local("06:30"), 24);
  const angeb = runs(4, "oooo", "2026-10-23T14:00:40.000Z", 24 * 7);
  return [
    {
      id: "c_woche1",
      title: "Wochenbericht Vertrieb",
      state: "active",
      lastRun: woche[0]!,
      automations: [automation("schedule", "0 7 * * 1", "2026-11-16T06:00:00.000Z")],
      removedTargets: [],
      extras: { runs: woche, activity: activity("1 Notiz „Wochenbericht KW 45“ angelegt", []), failure: null },
    },
    {
      id: "c_rueck1",
      title: "Rückfragen sammeln",
      state: "active",
      lastRun: rueck[0]!,
      automations: [automation("event", null, null)],
      removedTargets: [],
      extras: {
        runs: rueck,
        activity: activity(
          "2 Rückfragen in deiner Liste gesammelt",
          [
            ["07:00", "succeeded"],
            ["08:00", "succeeded"],
            ["09:10", "succeeded"],
            ["10:05", "succeeded"],
            ["11:00", "succeeded"],
            ["12:00", "succeeded"],
            ["12:58", "succeeded"],
            ["13:40", "succeeded"],
            ["14:00", "succeeded"],
            ["14:10", "running"],
          ].map(([time, state], index) => mark(time!, state as "succeeded" | "running", uuid(2, 20 + index))),
        ),
        failure: null,
      },
    },
    {
      id: "c_stoff1",
      title: "Stoffpreise prüfen",
      state: "active",
      lastRun: stoff[0]!,
      automations: [automation("schedule", "30 6 * * *", "2026-11-15T05:30:00.000Z")],
      removedTargets: [],
      extras: {
        runs: stoff,
        activity: activity(null, [
          mark("06:30", "failed", stoff[0]!.id),
          mark("15:10", "planned"),
          mark("16:50", "planned"),
          mark("19:00", "planned"),
          mark("21:10", "planned"),
        ]),
        failure: "Preisliste von stoffe-nord.example nicht erreichbar",
      },
    },
    {
      id: "c_angeb1",
      title: "Angebote nachfassen",
      state: "paused",
      pausedAt: "2026-10-29T14:00:00.000Z",
      lastRun: angeb[0]!,
      automations: [automation("schedule", "0 15 * * 5", null)],
      removedTargets: [],
      extras: { runs: angeb, activity: activity("3 Angebote nachgefasst", []), failure: null },
    },
  ];
};

/** Fourteen cards, two that need the person and three paused, so the filter chips show. */
const MANY = (): CodeOverviewItem[] => {
  const [on, running, failed, paused] = CARDS() as [CodeOverviewItem, CodeOverviewItem, CodeOverviewItem, CodeOverviewItem];
  const kinds = [on, running, failed, paused, on, on, paused, on, failed, on, paused, on, on, on];
  return kinds.map((item, index) => ({ ...item, id: `c_lang${String(index).padStart(2, "0")}`, title: `${item.title} ${index + 1}` }));
};

/**
 * The worst realistic list (break-ui): a long name with its schedule, emoji, non-Latin and one-letter names, a draft
 * without any version yet, a Code whose last run is unknown, a chat that is gone, and more pages after this one.
 */
const WORST = (): CodeOverviewItem[] => {
  const [on, running, failed, paused] = CARDS() as [CodeOverviewItem, CodeOverviewItem, CodeOverviewItem, CodeOverviewItem];
  return [
    {
      ...on,
      id: "c_worst1",
      title: "Wochenabschluss Wareneingang (freitags 14 Uhr) mit Rückfragen an die Lieferanten und Versand der Mahnungen",
    },
    { ...running, id: "c_worst2", title: "🧾 Belege sammeln 📎" },
    { ...failed, id: "c_worst3", title: "仕入先への週次レポート" },
    { ...paused, id: "c_worst4", title: "Ä" },
    {
      ...on,
      id: "c_worst5",
      title: "Entwurf ohne Zeitplan",
      state: "draft",
      proposedTiming: [],
      lastRun: null,
      automations: [],
      extras: { ...on.extras!, runs: [] },
    },
    { ...on, id: "c_worst6", title: "Lauf unbekannt", lastRun: undefined, extras: { ...on.extras!, runs: [] } },
    BRIEFING(true),
  ];
};

/** The morning briefing writes to its own chat every weekday at 07:00; `missing` archived that chat this morning. */
const BRIEFING = (missing: boolean): CodeOverviewItem => {
  const brief = runs(9, missing ? "ooooooof" : "oooooooo", local("07:00"));
  return {
    id: "c_brief1",
    title: "Morgenbriefing",
    state: "active",
    lastRun: brief[0]!,
    automations: [automation("schedule", "0 7 * * 1-5", "2026-11-15T06:00:00.000Z")],
    removedTargets: [],
    extras: {
      runs: brief,
      activity: activity(missing ? null : "Briefing mit 2 Terminen, 2 Angeboten und 2 Kundenmails", [
        mark("07:00", missing ? "failed" : "succeeded", brief[0]!.id),
      ]),
      failure: missing ? "Der Chat ist nicht verfügbar" : null,
      chat: missing ? { state: "missing", archivedTitle: "Morgenbriefing" } : { state: "bound", title: "Morgenbriefing" },
    },
  };
};

/** The 30 local days up to the fixture day, oldest first, as v4's `bars()` draws them: a rhythm, some failed days. */
const days = (seed: number, rate: number, failed: number[] = [], stopAfter = 30, weekly = false): CodeListDay[] =>
  Array.from({ length: 30 }, (_, index) => {
    const day = new Date(Date.parse("2026-11-14T12:00:00.000Z") - (29 - index) * 86_400_000).toISOString().slice(0, 10);
    if (index >= stopAfter) return { day, succeeded: 0, failed: 0 };
    if (weekly) return { day, succeeded: (index + seed) % 7 === 0 ? 1 : 0, failed: 0 };
    const runs = Math.max(1, Math.round(rate + Math.sin(index * 1.7 + seed) * rate * 0.45));
    return failed.includes(index) ? { day, succeeded: runs - 1, failed: 1 } : { day, succeeded: runs, failed: 0 };
  });

/** Runs and failures for listed own Code: a failed last run is the newest failure of seven days, with Core's reason. */
const statsFor = (items: readonly CodeOverviewItem[]): CodeListStatsMap =>
  Object.fromEntries(
    items.map((item, index) => {
      const last = item.extras?.runs?.[0] ?? item.lastRun;
      const failed = last && (last.state === "failed" || last.state === "cancelled") ? last : null;
      return [
        item.id,
        {
          days:
            item.state === "draft"
              ? days(0, 0, [], 0)
              : days(index + 1, 2 + (index % 3), failed ? [18, 29] : [], item.state === "paused" ? 7 : 30),
          failures: {
            failed: failed ? 2 : 0,
            latest: failed
              ? { runId: uuid(33, index + 1), at: failed.createdAt, reason: item.extras?.failure ?? "Kein Zugriff auf Postfach Vertrieb" }
              : null,
          },
        },
      ];
    }),
  );

/** Code of places the person manages (v4 `places`): two failed at the fixture day, one fine. */
const PLACES: ManagedCodePage = {
  items: [
    {
      id: "c_werk01",
      title: "Code von Werkstatt",
      place: "Grids · Base Werkstatt",
      mark: { icon: "table", color: "#008f4c" },
      href: "/app/grids/b_werk01/code",
      state: "active",
      pauseReason: null,
      waitingVersion: 4,
      pages: [
        { title: "Bestellungen", href: "/code/c_werk01/orders" },
        { title: "Archiv", href: "/code/c_werk01/archive" },
      ],
      pageCount: 2,
      lastRunAt: local("10:24"),
    },
    {
      id: "c_kont01",
      title: "Code von Kontakt",
      place: "Mail · Postfach Kontakt",
      mark: { icon: "mail", color: "#0f766e" },
      href: "/app/mail/mb_kont1/code",
      state: "active",
      pauseReason: null,
      waitingVersion: null,
      pages: [],
      pageCount: 0,
      lastRunAt: local("09:41"),
    },
    {
      id: "c_mess01",
      title: "Code von Messe Frühjahr",
      place: "Spaces · Messe Frühjahr",
      mark: { icon: "layout-kanban", color: "#c2410c" },
      href: null,
      state: "active",
      pauseReason: null,
      waitingVersion: null,
      pages: [],
      pageCount: 0,
      lastRunAt: "2026-11-13T17:00:00.000Z",
    },
  ],
  nextCursor: null,
  partial: false,
  stats: {
    c_werk01: {
      days: days(6, 9, [15, 26, 29]),
      failures: { failed: 3, latest: { runId: uuid(31, 1), at: local("10:24"), reason: "Mail hat das Senden abgelehnt" } },
    },
    c_kont01: {
      days: days(7, 12, [29]),
      failures: { failed: 1, latest: { runId: uuid(32, 1), at: local("09:41"), reason: "Ordner „Reklamationen“ fehlt" } },
    },
    c_mess01: { days: days(8, 2), failures: { failed: 0, latest: null } },
  },
};

type AppsFixture = { initial: CodeOverviewPage | null | undefined; managed?: ManagedCodePage | null; stats?: CodeListStatsMap };
const withPlaces = (page: CodeOverviewPage, managed: ManagedCodePage | null = PLACES): AppsFixture => ({
  initial: page,
  managed,
  stats: statsFor(page.items),
});

/**
 * Props for the Code list (`v2/AssistantAppsV2.port`) in one state; `initial` undefined renders "loading" until the browser
 * read answers. `ohne-orte`: the person manages no place; `orte-fehlen`: some places did not answer.
 */
export const myAppsFixture = (state: AppsState): AppsFixture => {
  if (state === "laedt") return { initial: undefined };
  if (state === "fehler") return { initial: null, managed: null };
  if (state === "leer") return withPlaces({ items: [], nextCursor: null }, { items: [], nextCursor: null, partial: false, stats: {} });
  if (state === "chat" || state === "chat-fehlt")
    return withPlaces({ items: [BRIEFING(state === "chat-fehlt"), ...CARDS()], nextCursor: null });
  if (state === "schlimm")
    return withPlaces(
      { items: WORST(), nextCursor: "c_worst7" },
      {
        ...PLACES,
        items: PLACES.items.map((row, index) =>
          index
            ? row
            : {
                ...row,
                waitingVersion: 2147483647,
                pageCount: 50,
                pages: Array.from({ length: CODE_OVERVIEW_MAX_PAGES }, (_, i) => ({
                  title:
                    i === 0 ? "Benachrichtigungseinstellungen für internationale Bestellungen" : i === 1 ? "配送状況 📦" : `Archiv ${i}`,
                  href: `/code/c_werk01/page-${i}`,
                })),
              },
        ),
      },
    );
  if (state === "ohne-orte")
    return withPlaces({ items: CARDS(), nextCursor: null }, { items: [], nextCursor: null, partial: false, stats: {} });
  if (state === "orte-fehlen")
    return withPlaces({ items: CARDS(), nextCursor: null }, { ...PLACES, items: PLACES.items.slice(2), partial: true });
  return withPlaces({ items: state === "lang" ? MANY() : CARDS(), nextCursor: null });
};

const approval = (who: string, number: number, minutesAgo: number): PendingApproval => ({
  id: uuid(7, number),
  app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
  action: "draft.send",
  assurance: "confirm",
  sentence: `Mail: Angebot 2026-11${7 + number} an ${who} senden`,
  review: null,
  requester: { kind: "chat", appId: "assistant", title: `Angebot an ${who}`, href: `/app/assistant?conversation=Chat${number}` },
  remember: { chat: false, always: false, website: false },
  createdAt: ago(minutesAgo),
  expiresAt: new Date(now + 23 * 3_600_000).toISOString(),
});

/** A version of the person's own Code that waits for them, as the row above the field lists it. */
export const WAITING_VERSIONS: AiOpenQuestion[] = [
  {
    id: "code:v_info02",
    kind: "code_activate",
    conversationId: "Chat07",
    conversationTitle: "Lieferungen eintragen",
    anchor: "code-version-v_info02",
    short: "Version 2 einschalten",
    app: { name: "Code", icon: "ti ti-player-play" },
    createdAt: ago(20),
  },
];

/** Gustav drafted a reminder for the morning briefing; sending it waits for the person. */
const BRIEFING_APPROVAL: PendingApproval = {
  ...approval("Polsterei Weber", 4, 0),
  sentence: "Mail: Erinnerung an Polsterei Weber senden",
  requester: {
    kind: "chat",
    appId: "assistant",
    title: "Morgenbriefing",
    href: "/app/assistant?conversation=Brief1",
    automation: { title: "Morgenbriefing", href: "/app/assistant/code/c_brief1" },
  },
  createdAt: local("07:01"),
};
/** What Core answers for the briefing whose chat is archived, and for the other reasons Code waits for its owner. */
export const WAITING_AUTOMATIONS: WaitingAutomation[] = [
  {
    id: "code-attention:c_brief1",
    kind: "code_attention",
    short: "Morgenbriefing braucht einen Chat",
    reason: "chat_missing",
    href: "/app/assistant/code/c_brief1",
  },
  {
    id: "code-attention:c_konto1",
    kind: "code_attention",
    short: "Kontostand braucht ein Secret",
    reason: "secret",
    href: "/app/assistant/code/c_konto1?tab=secrets",
  },
  {
    id: "code-attention:c_rueck1",
    kind: "code_attention",
    short: "Rückfragen sammeln braucht deine Bestätigung",
    reason: "mandate",
    href: "/app/assistant/code/c_rueck1",
  },
  {
    id: "code-attention:c_stoff1",
    kind: "code_attention",
    short: "Stoffpreise prüfen braucht Zugriff",
    reason: "access",
    href: "/app/assistant/code/c_stoff1",
  },
];

/** Props for `AssistantApprovalsView` in one state; `initial` null is a list Core could not read. */
export const waitingFixture = (
  state: WaitingState,
): {
  initial: ApprovalPage | null | undefined;
  questions: () => AiOpenQuestion[];
  onJump: (question: AiOpenQuestion) => void;
  initialAutomations: WaitingAutomation[] | null | undefined;
  timeZone: string;
} => {
  const parts = waitingParts(state);
  return {
    timeZone: FIXTURE_TIME_ZONE,
    initialAutomations: state === "laedt" ? undefined : [],
    onJump: () => {},
    ...parts,
    questions: () => parts.questions,
  };
};

const waitingParts = (
  state: WaitingState,
): {
  initial: ApprovalPage | null | undefined;
  questions: AiOpenQuestion[];
  initialAutomations?: WaitingAutomation[] | null;
} => {
  if (state === "automation")
    return {
      initial: { items: [BRIEFING_APPROVAL], nextCursor: null, count: 1, elsewhere: 0 },
      questions: [],
      initialAutomations: WAITING_AUTOMATIONS.slice(0, 1),
    };
  if (state === "laedt") return { initial: undefined, questions: WAITING_VERSIONS };
  if (state === "fehler") return { initial: null, questions: WAITING_VERSIONS };
  if (state === "leer") return { initial: { items: [], nextCursor: null, count: 0, elsewhere: 0 }, questions: [] };
  if (state === "lang")
    return {
      initial: {
        items: [approval("Jana Probe", 1, 60), approval("Tom Beispiel", 2, 70), approval("Ben Schulz", 3, 90)],
        nextCursor: "page-2",
        count: 9,
        elsewhere: 0,
      },
      questions: WAITING_VERSIONS,
    };
  return {
    initial: { items: [approval("Jana Probe", 1, 60), approval("Lea Muster", 2, 3)], nextCursor: null, count: 2, elsewhere: 0 },
    questions: WAITING_VERSIONS,
  };
};
