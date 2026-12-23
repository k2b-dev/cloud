import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AiInvalidation } from "@k2b/cloud/ai/live-events";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { type CodePageFixtureState, codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import { sourceTabFixture } from "@k2b/cloud/ssr/code-page/source-tab.fixture";
import { codeRunsFixture, codeRunsPage, RUNS_NOW, type RunsFixtureVariant } from "@k2b/cloud/ssr/code-page/v2/runs.fixture";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { checkSmallViewer } from "../../../../../scripts/fixtures/small-viewer";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../../../ui/test/browser";
import { pdfFixture } from "../../../../ui/test/pdf-fixture";
import { FIXTURE_NOW as APPS_NOW, myAppsFixture } from "../code-overview.fixture";
import { installTestMicrophone } from "../recording.browser-fixture";
import {
  type AssistantV2FixtureState,
  FIXTURE_APPROVAL,
  FIXTURE_AUTOMATIONS,
  FIXTURE_MESSAGES,
  FIXTURE_NOW,
  FIXTURE_OPEN_ID,
  FIXTURE_PLACE_CHATS,
  FIXTURE_QUESTIONS,
  FIXTURE_WORST_MESSAGES,
  fixtureConversations,
  fixtureProjects,
} from "./assistant-v2.fixture";

// The Assistant's page on v2, inside Cloud's shell: the sidebar, the head, a chat with its answers and the composer.
// The test stands in for the server: the page gets the props the server renders, the API answers from the same
// invented data. Set ASSISTANT_V2_SHOTS=<dir> to keep the pictures for the design review.

const ui = resolve(import.meta.dir, "../../../../ui");
const cloud = resolve(import.meta.dir, "../../../../cloud");
const entry = resolve(import.meta.dir, "AssistantV2.browser-harness.tsx");
const fakeLive = resolve(import.meta.dir, "AssistantV2.browser-live.ts");
declare global {
  interface Window {
    assistantV2Invalidate: (event: AiInvalidation) => Promise<void>;
  }
}
// Feed the real live handlers without opening a socket.
const fakeLiveSource = `
  export const liveConnection = (path) => ({
    subscribe(topic, _filter, handler) {
      if (topic === "code") (window.__codeLive ??= []).push(handler);
      if (path === "/api/ai/live" && topic === "user")
        window.assistantV2Invalidate = event => handler.apply([{ data: handler.parse(event) }]);
      return { close() {} };
    }
  });
`;
const shots = process.env.ASSISTANT_V2_SHOTS?.trim();
const ORIGIN = "https://cloud.example.test";
const plum = "#8e1b6f";

type View = { name: string; width: number; height: number; touch: boolean };
const wide: View = { name: "1440", width: 1440, height: 900, touch: false };
const narrow: View = { name: "1024", width: 1024, height: 768, touch: false };
const phone: View = { name: "390", width: 390, height: 844, touch: true };
const large: View = { name: "1920", width: 1920, height: 1080, touch: false };
/** The side panel beside an app: its page is a document of the panel's own width. */
const panelViews: View[] = [
  { name: "panel-352", width: 352, height: 844, touch: false },
  { name: "panel-390", width: 390, height: 844, touch: false },
];

const pinPageClock = (instant: number) => {
  const RealDate = Date;
  const offset = instant - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const MODELS = [
  {
    id: "standard",
    label: "Standard",
    description: "Für den Alltag",
    icon: { kind: "mark", text: "AI", color: "0" },
    classes: ["balanced"],
  },
];
/** The person's settings and the models a Project can default to, as the server reads them (and its API answers). */
const PREFS = {
  userId: "user-mira",
  memoryEnabled: true,
  memoryLearningEnabled: true,
  suggestNextMessage: true,
  selection: { class: "balanced" as const },
  about: { name: "Mira", role: "Ich leite die Werkstatt Solberg, Küchen und Treppen nach Maß, 6 Leute.", answerStyle: "short" as const },
  updatedAt: FIXTURE_NOW,
};
const PEOPLE_MODELS = {
  status: "ok" as const,
  selection: null,
  effectiveDefault: { class: "balanced" as const },
  classes: [{ class: "balanced" as const, variantId: "standard" }],
  options: MODELS,
};
/**
 * The chat of the side panel mockup's "Normal" state: the draft's turn (`turn4`) reads the invoice and stores the
 * draft, so its work line, and the head of its result under Now, say what it did.
 */
const draftTurn = FIXTURE_MESSAGES[3]!;
const stepMessage = (seq: number, message: unknown): (typeof FIXTURE_MESSAGES)[number] => ({
  ...draftTurn,
  id: `m${seq}`,
  shortId: `m${seq}`,
  seq,
  message: message as (typeof FIXTURE_MESSAGES)[number]["message"],
  stopReason: null,
  loopDoneReason: null,
});
const RESULT_MESSAGES = [
  ...FIXTURE_MESSAGES.slice(0, 3),
  stepMessage(4, {
    role: "assistant",
    content: [
      { type: "tool_call", id: "read-1", name: "read_file", args: { path: "/Rechnung-2026-118.pdf" } },
      { type: "tool_call", id: "write-1", name: "write_file", args: { path: "/Rueckfrage-Berger-Kuechen.eml" } },
    ],
  }),
  stepMessage(5, { role: "tool_result", callId: "read-1", name: "read_file", result: "Rechnung 2026-118 …" }),
  stepMessage(6, {
    role: "tool_result",
    callId: "write-1",
    name: "write_file",
    result: { path: "/Rueckfrage-Berger-Kuechen.eml", mediaType: "message/rfc822" },
  }),
  { ...draftTurn, id: "m7", shortId: "m7", seq: 7 },
];
/** The alarm of the side panel mockup's "Normal" state: Monday 09:00, once. */
const ALARM_NEXT = {
  id: "0b5d6c7e-0000-4000-8000-000000000001",
  at: "2026-11-30T08:00:00.000Z",
  cron: null,
  timezone: "Europe/Berlin",
  endsAt: null,
  note: "Antwort von Berger prüfen",
  noteSource: { kind: "person" as const, userId: "user-mira" },
  snoozes: 0,
  status: "active" as const,
  missedReason: null,
  revision: 1,
  rhythm: "einmalig",
};
const ALARM_MISSED = {
  ...ALARM_NEXT,
  id: "0b5d6c7e-0000-4000-8000-000000000002",
  at: "2026-11-21T11:00:00.000Z",
  note: "Skontofrist Berger nachhaken",
  status: "missed" as const,
  missedReason: "delivery" as const,
};
/** The three sources of the mockup's "Normal" state: a mail, a contact and a folder of the person's Cloud. */
const SOURCES = [
  ["Angebot 2026-031 · Berger Küchen", "Mail · 03.11.", "mail"],
  ["Berger Küchen GmbH", "Kontakt", "address-book"],
  ["Buchhaltung 2026 / Belege November", "Ordner in Dateien", "folder"],
].map(([title, context, icon], index) => ({
  kind: "resource" as const,
  key: `source-${index}`,
  title: title!,
  context: context!,
  preview: null,
  icon: icon!,
  href: `/app/open/item/~src${index}`,
  path: null,
  mediaType: null,
  size: null,
  ref: null,
  occurrences: 1,
  firstSeenAt: "2026-11-26T09:21:00.000Z",
  lastSeenAt: "2026-11-26T09:21:00.000Z",
  sourceTurnId: "turn-2",
  sourceCallId: "call-2",
  sourceMessageSeq: 2,
}));
/** Gustav's two working files of the mockup's "Normal" state, in the chat folder `temp/`. */
const WORKING = [
  ["/temp/vergleich-positionen.csv", 2_048, "text/csv"],
  ["/temp/rechnung-text.md", 6_144, "text/markdown"],
].map(([path, size, mediaType]) => ({
  path: path as string,
  size: size as number,
  mediaType: mediaType as string,
  origin: "assistant" as const,
  updatedAt: "2026-11-26T09:24:00.000Z",
  version: 1,
}));
/**
 * What a chat holds beside its timeline. `results` is the side panel mockup's "Normal" state (cloud-dev/v2-assistant-
 * panel-tabs v24): the mail draft, the two PDFs, Gustav's two working files, Monday's alarm and three sources.
 * `alarms` gives a chat that holds only alarms, one of them missed.
 */
/** The mail draft Gustav delivered in the fixture's chat, as its file reads. */
const FIXTURE_DRAFT_TEXT = [
  "To: einkauf@berger-kuechen.example",
  "Subject: Rückfrage zu Rechnung 2026-118",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Guten Tag Frau Berger,",
  "",
  "vielen Dank für Ihre Rechnung 2026-118. Im Angebot vom 3. November waren 5 Montagestunden und keine Anfahrt vorgesehen. Können Sie uns die Abweichung von 123,00 € kurz erläutern?",
  "",
  "Viele Grüße",
  "Mira Solberg",
  "",
].join("\n");

const contextOf = (chatId: string, results = false, alarms = false) => ({
  ...(alarms || results ? { wakeups: { limit: 20, paused: false, items: alarms ? [ALARM_NEXT, ALARM_MISSED] : [ALARM_NEXT] } } : {}),
  chatId,
  viewerUserId: "user-mira",
  now: FIXTURE_NOW,
  timeZone: "Europe/Berlin",
  results: results
    ? [
        {
          key: "file:/Rueckfrage-Berger-Kuechen.eml",
          kind: "file" as const,
          title: "Rückfrage an Berger Küchen",
          description: "Mail-Entwurf, noch nicht gesendet",
          icon: "mail",
          deliveredAt: "2026-11-26T09:28:00.000Z",
          turnId: "turn4",
          callId: "call-4",
          messageSeq: 4,
          file: { path: "/Rueckfrage-Berger-Kuechen.eml", mediaType: "message/rfc822", size: 2_140 },
        },
      ]
    : [],
  resultsTruncated: false,
  files: results
    ? [
        {
          path: "/Rechnung-2026-118.pdf",
          size: 188_416,
          mediaType: "application/pdf",
          origin: "user" as const,
          updatedAt: "2026-11-26T09:20:00.000Z",
          version: 1,
        },
        {
          path: "/Angebot-2026-031.pdf",
          size: 98_304,
          mediaType: "application/pdf",
          origin: "user" as const,
          updatedAt: "2026-11-03T10:00:00.000Z",
          version: 1,
        },
      ]
    : [],
  fileCount: results ? 2 : 0,
  working: results
    ? { groups: [], groupCount: 0, looseFiles: WORKING, count: WORKING.length, bytes: 8_192 }
    : { groups: [], groupCount: 0, looseFiles: [], count: 0, bytes: 0 },
  storage: { usedBytes: results ? 1_363_149 : 0, maxBytes: 104_857_600 },
  sources: results ? SOURCES : [],
  sourceCount: results ? SOURCES.length : 0,
  sourceCursor: null,
  skills: [],
  memories: [
    { id: "mem-1", content: "Rechnungen von Steinwerk Nord immer gegen das Angebot prüfen." },
    {
      id: "mem-2",
      content:
        "Bei Abweichungen zwischen Rechnung und Angebot zuerst die Montagestunden, dann die Anfahrt und zuletzt Materialpreise vergleichen; Rückfragen an Lieferanten freundlich und kurz formulieren, mit Rechnungsnummer, Datum des Angebots, genauer Position und dem Betrag der Abweichung, und nie ohne Rücksprache mit Mira einen Abzug ankündigen, auch wenn die Abweichung eindeutig ist und der Lieferant schon öfter falsch abgerechnet hat.",
    },
  ],
  runCount: 0,
  runs: [],
});

/** A chat of `count` questions: every chapter, and the newest questions with their answers as the page opens with them. */
const chaptersOf = (count: number) => {
  const messages = Array.from({ length: count }, (_, index) =>
    FIXTURE_MESSAGES.slice(0, 2).map((entry) => {
      const seq = index * 2 + entry.seq;
      return { ...entry, id: `m${seq}`, shortId: `m${seq}`, seq, loopId: entry.loopId ? `turn${seq}` : null };
    }),
  ).flat();
  const timeline = messages
    .filter((row) => row.message.role === "user")
    .map((row) => ({
      id: row.id,
      seq: row.seq,
      loopId: row.loopId,
      userPreview: `Frage ${row.seq}`,
      assistantPreview: "Antwort zum Angebot",
      isSteer: false,
      inputFileCount: 0,
      outputFileCount: 0,
      toolCount: 0,
      createdAt: row.createdAt,
    }));
  return { messages: messages.slice(-24), hasMoreMessages: messages.length > 24, timeline };
};
type Scene = {
  recording?: boolean;
  /** How many questions the open chat has. */
  chapters?: number;
  state?: AssistantV2FixtureState;
  open?: boolean;
  waiting?: boolean;
  tabs?: true | "file";
  archived?: boolean;
  /** The chats at places could not be listed (null), until the test lets them come back. */
  placesFailed?: boolean;
  prefsFailed?: boolean;
  /** The page's clock, when the scene's data has its own day (My apps & automations). */
  now?: string;
  /** The open chat delivered a result and holds files, so its context stands beside the timeline. */
  results?: boolean;
  /** The open chat has an alarm set and one it missed. */
  alarms?: boolean;
  /** How the person left the side panel (its cookie, read on the server). */
  panel?: { width: number; collapsed: boolean };
  /** Gustav works on a plan of five tasks, and two messages wait in the queue (mockup v2-assistant-panel-tabs, busy). */
  busy?: boolean;
  /** The page's colour scheme; light by default. */
  theme?: "light" | "dark";
  /** The Code list's fixture state, such as a Code that writes to its own chat. */
  apps?: import("../code-overview.fixture").AppsState;
  /** The Code list's further page of own Code does not load. */
  codeMoreFails?: boolean;
};

/** The plan Gustav works on in the busy scene: two tasks done, one running, two open (mockup "Aufgaben 2 von 5"). */
const FIXTURE_TODO_PLAN = {
  seq: 999,
  todos: [
    { id: "t1", content: "Belege November finden", status: "completed" as const },
    { id: "t2", content: "Doppelte Belege aussortieren", status: "completed" as const },
    { id: "t3", content: "Belege zählen", status: "in_progress" as const },
    { id: "t4", content: "Summe je Kostenstelle", status: "pending" as const },
    { id: "t5", content: "Tabelle ablegen", status: "pending" as const },
  ],
};
/** Gustav's answer that runs in the busy scene: it works through the plan, so the current task turns and the bar fills. */
const FIXTURE_RUNNING_TURN = {
  turnId: "turn9",
  attempt: 1,
  seq: 99,
  status: "running" as const,
  blocks: [],
  modelId: null,
  createdAt: FIXTURE_NOW,
};
/** The two messages that wait while Gustav works: the person's own, and one an alarm sent. */
const FIXTURE_QUEUE = [
  {
    id: "5b0c1c52-4a0f-4f3e-9a51-6f1d2c3b4a01",
    text: "Und schick mir die Summe je Kostenstelle als Tabelle.",
    content: [{ type: "text", text: "Und schick mir die Summe je Kostenstelle als Tabelle." }],
    origin: { kind: "person" as const, id: "user-mira", name: "Mira Solberg" },
    state: "pending" as const,
    createdAt: "2026-11-26T09:29:00.000Z",
    authorIsViewer: true,
    error: null,
    retrying: false,
  },
  {
    id: "5b0c1c52-4a0f-4f3e-9a51-6f1d2c3b4a02",
    text: "Belege der Woche zählen",
    content: [{ type: "text", text: "Belege der Woche zählen" }],
    origin: { kind: "wakeup" as const, id: "w9", name: "Belege der Woche zählen", scheduledAt: "2026-11-26T09:30:00.000Z" },
    state: "pending" as const,
    createdAt: "2026-11-26T09:30:00.000Z",
    authorIsViewer: false,
    error: null,
    retrying: false,
  },
];
/** The person's Skills, as the settings list them. */
const FIXTURE_SKILLS = ["angebote-pruefen", "rechnung-ablegen", "wochenplan", "lieferanten-rueckfrage"].map((name, index) => ({
  source: null,
  id: `skill-${index}`,
  shortId: `sk${index}`,
  name,
  description: name,
  permission: "admin",
  enabled: true,
  manualOnly: false,
  revision: 1,
  referenceCount: 0,
  createdAt: FIXTURE_NOW,
  updatedAt: FIXTURE_NOW,
}));
/** What the person left open beside the chat, as the server stores the chat's tabs: a web page, or a file. */
const storedTabs = (chatId: string, tabs: true | "file") => ({
  chatId,
  snapshot: {
    revision: 1,
    state: {
      tabs: [
        tabs === "file"
          ? { id: "file-1", key: JSON.stringify(["file", chatId, "/notiz.txt"]), title: "notiz.txt" }
          : { id: "web-1", key: JSON.stringify(["web", chatId, "https://lieferant.example.org/katalog"]), title: "Lieferant" },
      ],
      layout: null,
      front: tabs === "file" ? "file-1" : "web-1",
    },
  },
});
/** A Project the person opened: its chats and what Gustav knows there, as the server reads them. */
const projectOf = (projectId: string, conversations: AiConversationLike[], state: AssistantV2FixtureState = "usual") => {
  const project = fixtureProjects(state === "empty" ? "usual" : state).find((entry) => entry.id === projectId);
  if (!project) return null;
  const items = conversations.filter((conversation) => conversation.projectId === projectId);
  const stamp = "2026-11-20T08:00:00.000Z";
  return {
    project,
    // The worst Project has the 500 chats a busy year brings; the empty one has none yet.
    chats:
      state === "worst"
        ? { items: conversations.slice(0, 20).map((chat) => ({ ...chat, projectId })), total: 500, page: 1, perPage: 20, hasNext: true }
        : state === "empty"
          ? { items: [], total: 0, page: 1, perPage: 20, hasNext: false }
          : { items, total: items.length, page: 1, perPage: 20, hasNext: false },
    context: {
      projectId,
      skills: { items: [], page: 1, hasNext: false },
      knowledge: [
        {
          id: "kn1",
          shortId: "kn1",
          projectId,
          title: "Mahnstufen und Fristen",
          content: "# Mahnstufen",
          createdAt: stamp,
          updatedAt: stamp,
        },
        { id: "kn2", shortId: "kn2", projectId, title: "Kontenrahmen SKR03", content: "# SKR03", createdAt: stamp, updatedAt: stamp },
      ],
      files: [
        { id: "fi1", shortId: "fi1", projectId, path: "Belege/Oktober.pdf", mediaType: "application/pdf", size: 48_000, updatedAt: stamp },
        {
          id: "fi2",
          shortId: "fi2",
          projectId,
          path: "Monatsabschluss.xlsx",
          mediaType: "application/vnd.ms-excel",
          size: 12_000,
          updatedAt: stamp,
        },
      ],
      references: [],
      ...(state === "worst"
        ? {
            knowledge: [
              {
                id: "kn9",
                shortId: "kn9",
                projectId,
                title: "Auflagen der unteren Denkmalschutzbehörde für Fenster, Dachgauben und Fassadenfarbe (Bescheid vom 3. März)",
                content: "# Auflagen",
                createdAt: stamp,
                updatedAt: stamp,
              },
              { id: "kn8", shortId: "kn8", projectId, title: "🏛️ Förderung KfW 261", content: "# KfW", createdAt: stamp, updatedAt: stamp },
              { id: "kn7", shortId: "kn7", projectId, title: "見積もり条件", content: "# 条件", createdAt: stamp, updatedAt: stamp },
              { id: "kn6", shortId: "kn6", projectId, title: "Ö", content: "# Ö", createdAt: stamp, updatedAt: stamp },
            ],
            files: [
              {
                id: "fi9",
                shortId: "fi9",
                projectId,
                path: "Pläne/Bestand/Grundriss_Erdgeschoss_Hauptstrasse_12_Stand_2026-11-03_final_v7_freigegeben.pdf",
                mediaType: "application/pdf",
                size: 48_000_000,
                updatedAt: stamp,
              },
            ],
          }
        : {}),
    },
  };
};
type AiConversationLike = ReturnType<typeof fixtureConversations>[number];

/**
 * One personal Code at /app/assistant/code/<id>, as the server's `loadCodePage` reads it: the shared Code page fixtures
 * of `@k2b/cloud`, each with the personal owner and this address. `?tab=` picks the view, `?state=` a fixture.
 */
const codeProjectOf = (url: URL) => {
  const tab = url.searchParams.get("tab");
  const chosen = url.searchParams.get("state") as CodePageFixtureState | null;
  // `?runs=` takes the runs tab's month of mockup v4 (`runs.fixture.ts`); `?pick=failed` opens today's failed run,
  // and `?filter=failed` lists only failures, as the loader reads the address.
  const month = url.searchParams.get("runs") as RunsFixtureVariant | null;
  const data = month
    ? codeRunsFixture(month, {
        ...(url.searchParams.get("pick") === "failed" ? { run: "failed" as const } : {}),
        ...(url.searchParams.get("filter") === "failed" ? { filter: "failed" as const } : {}),
      })
    : codePageFixture(
        chosen ??
          (tab === "runs"
            ? "run-failed"
            : tab === "code"
              ? "code"
              : tab === "versions"
                ? "versions"
                : tab === "routes"
                  ? "routes"
                  : "personal"),
      );
  const personal = codePageFixture("personal");
  // As the server says it: a run named in the address is the phone's second step.
  // The head's file count and failures of seven days, as the loader reads them (mockup code-ueberall v4).
  const failed = data.state.kind === "ready" ? data.state.runs?.items.filter((run) => run.state === "failed") : undefined;
  // `?versions=<n>` adds n older approved versions below the fixture's own: a long history.
  const older = Number(url.searchParams.get("versions") ?? 0);
  // `?history=<n>` puts n older versions behind the fixture's own, which Core's `code.version.list` gives page by page.
  const history = Number(url.searchParams.get("history") ?? 0);
  const versions = (list: Extract<typeof data.state, { kind: "ready" }>["versions"]) => {
    if (history > 0) return list.map((version) => ({ ...version, number: version.number + history }));
    const last = list.at(-1);
    if (!last || older < 1) return list;
    const shifted = list.map((version) => ({ ...version, number: version.number + older }));
    const extra = Array.from({ length: older }, (_, index) => ({
      ...last,
      id: `v-older-${index}`,
      number: older - index,
      status: "approved" as const,
      active: false,
      createdAt: new Date(Date.parse(last.createdAt) - (index + 1) * 86_400_000).toISOString(),
    }));
    return [...shifted, ...extra];
  };
  const state =
    data.state.kind === "ready"
      ? {
          ...data.state,
          versions: versions(data.state.versions),
          ...(history > 0 ? { moreVersions: true } : {}),
          code: { ...data.state.code, title: personal.owner.title },
          // personal Code: `cld code pull` writes it under me/
          folder: `me/${data.state.code.id}`,
          runSelected: url.searchParams.has("run"),
          versionSelected: tab === "versions" && url.searchParams.has("version"),
          fileCount: 4,
          failures: { count: failed?.length ?? 0, latest: failed?.[0] ? { id: failed[0].id, createdAt: failed[0].createdAt } : null },
          // Rights names what the Code may do with the registry's words, and lists its secrets (none here).
          ...(tab === "rights"
            ? {
                operationLabels: {
                  "mail.conversation.tag": { title: "Unterhaltungen markieren", app: "Mail", kind: "action" as const },
                  "mail.conversation.assign": { title: "Unterhaltungen zuweisen", app: "Mail", kind: "action" as const },
                  "spaces.task.create": { title: "Aufgabe erstellen", app: "Spaces", kind: "action" as const },
                },
                secrets: data.state.secrets ?? { items: [], more: false, selected: null, notice: null, latest: null },
              }
            : {}),
        }
      : data.state;
  return { ...data, ...(tab === "rights" ? { tab: "rights" as const } : {}), owner: personal.owner, href: url.pathname, state };
};

const propsOf = (scene: Scene, url: URL) => {
  const state = scene.state ?? "usual";
  const conversations = fixtureConversations(state);
  const openId =
    // As the server does: a view or a Project in the address has no chat beside it.
    scene.open === false || url.searchParams.has("approvals") || url.searchParams.has("project") || url.searchParams.has("code")
      ? null
      : (url.searchParams.get("conversation") ?? (state === "usual" ? FIXTURE_OPEN_ID : state === "worst" ? "Wst001" : null));
  const open = openId ? conversations.find((conversation) => conversation.id === openId) : undefined;
  return {
    embedded: false,
    userId: "user-mira",
    cloudUrl: ORIGIN,
    status: {
      ok: true,
      enabled: true,
      status: "ok",
      selection: null,
      effectiveDefault: { class: "balanced" },
      classes: [{ class: "balanced", variantId: "standard" }],
      visionModelConfigured: false,
      audioModelConfigured: scene.recording,
      error: null,
      options: MODELS,
    },
    models: MODELS,
    timeZone: "Europe/Berlin",
    renderedAt: FIXTURE_NOW,
    initialLiveCursor: "s6t.cloud-live-core.0",
    initialConversations: conversations,
    initialCounts: {
      unread: 0,
      needsAttention: 0,
      places: { total: state === "empty" ? 0 : FIXTURE_PLACE_CHATS.length, unread: 0, needsAttention: 0 },
      hasArchived: Boolean(scene.archived),
    },
    initialDoneCount: conversations.filter((conversation) => conversation.isDone).length,
    // The server lists at most 40 open chats and says when more exist (ASSISTANT_SIDEBAR_CHATS).
    initialMoreConversations: state === "huge",
    initialPlaceChats: scene.placesFailed
      ? null
      : state === "empty"
        ? { total: 0, items: [] }
        : { total: FIXTURE_PLACE_CHATS.length, items: FIXTURE_PLACE_CHATS },
    initialQuestions: scene.waiting ? FIXTURE_QUESTIONS : { items: [], count: 0 },
    initialConversationId: open?.id ?? null,
    initialArtifactPath: null,
    initialWorkspaceHref: `${url.pathname}${url.search}`,
    initialDetail: open
      ? {
          conversation: scene.busy ? { ...open, runStatus: "running", todoPlan: FIXTURE_TODO_PLAN } : open,
          messages: (scene.chapters
            ? chaptersOf(scene.chapters).messages
            : state === "worst"
              ? FIXTURE_WORST_MESSAGES
              : scene.results
                ? RESULT_MESSAGES
                : FIXTURE_MESSAGES
          ).map((entry) => ({
            ...entry,
            conversationId: open.id,
          })),
          hasMoreMessages: scene.chapters ? chaptersOf(scene.chapters).hasMoreMessages : false,
          activeTurn: scene.busy ? FIXTURE_RUNNING_TURN : null,
          timeline: scene.chapters ? chaptersOf(scene.chapters).timeline : [],
        }
      : null,
    initialContext: open ? contextOf(open.id, scene.results, scene.alarms) : null,
    ...(scene.panel ? { initialChatPanel: scene.panel } : {}),
    initialTabs: open && scene.tabs ? storedTabs(open.id, scene.tabs) : null,
    // As the server does: the opened Project stands in the list even where the sidebar has none yet.
    projects: ((opened) => [
      ...fixtureProjects(state),
      ...(opened && !fixtureProjects(state).some((entry) => entry.id === opened.id) ? [opened] : []),
    ])(url.searchParams.get("project") ? projectOf(url.searchParams.get("project")!, conversations, state)?.project : undefined),
    ...(() => {
      const opened = url.searchParams.get("project");
      const project = opened ? projectOf(opened, conversations, state) : null;
      return {
        initialProject: project?.project ?? null,
        initialProjectChats: project?.chats ?? null,
        initialProjectContext: project?.context ?? null,
      };
    })(),
    // The settings pages, as the server reads them from the address.
    initialPrefsTab: url.searchParams.get("prefs")
      ? (url.searchParams.get("prefs") as "personalization")
      : url.searchParams.get("skill")
        ? "skills"
        : null,
    initialPrefsSkill: url.searchParams.get("skill"),
    initialProjectSettings: url.searchParams.get("settings") === "1",
    // What the settings pages show first, read on the server (no OpenAI-compatible API here).
    initialPrefs:
      !scene.prefsFailed && (url.searchParams.get("prefs") || url.searchParams.get("skill"))
        ? { prefs: PREFS, access: { baseUrl: `${ORIGIN}/api/ai/openai/v1`, models: [] } }
        : null,
    initialProjectSettingsSeed: url.searchParams.get("settings") === "1" ? { models: PEOPLE_MODELS, access: [] } : null,
    approvals:
      url.searchParams.get("approvals") === "1"
        ? {
            page: { items: scene.waiting ? [FIXTURE_APPROVAL] : [], nextCursor: null, count: scene.waiting ? 1 : 0, elsewhere: 0 },
            open: true,
          }
        : { page: { items: [], nextCursor: null, count: 0, elsewhere: 0 }, open: false },
    ...(url.searchParams.get("approvals") === "1" ? { initialAutomations: scene.waiting ? FIXTURE_AUTOMATIONS : [] } : {}),
    code:
      url.pathname === "/app/assistant/code" || url.searchParams.get("code") === "1"
        ? {
            has: true,
            open: true,
            ...(({ initial, managed, stats }) => ({ page: initial, managed, stats }))(
              myAppsFixture(scene.apps ?? (state === "worst" ? "schlimm" : state === "empty" ? "leer" : "normal")),
            ),
          }
        : url.pathname.startsWith("/app/assistant/code/")
          ? { has: true, open: true, detail: codeProjectOf(url) }
          : { has: true, open: false },
    initialCodeBlock: null,
  };
};

let browser: Browser;
let css: string;
let script: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [entry],
    files: { [fakeLive]: fakeLiveSource },
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "assistant-v2",
        setup(builder) {
          // Cloud's own modules reach the live stream by a relative path, the app by the package's.
          builder.onResolve({ filter: /\/browser\/live$/ }, (args) =>
            args.path === "@k2b/cloud/browser/live" || resolve(dirname(args.importer), args.path) === resolve(cloud, "src/browser/live")
              ? { path: fakeLive }
              : undefined,
          );
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the Assistant v2 harness.");
  script = await build.outputs.find((output) => output.kind === "entry-point")!.text();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", cloud))).default;
  const stylesheets = [resolve(import.meta.dir, "../../styles/app.css"), resolve(import.meta.dir, "../../../../../styles.css")];
  const outputs = await Promise.all(
    stylesheets.map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
  const fonts = ["onest.css", "tabler.css"]
    .map((file) => readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, "url($1/ui/"))
    .join("\n");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = [fonts, "@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Query completion belongs to the result total and idle feed, not its virtualized DOM row count. */
const waitForHistoryResults = async (dialog: Locator, total: number) => {
  await dialog.getByText(total === 1 ? "1 Chat" : `${total.toLocaleString("de")} Chats`, { exact: true }).waitFor();
  await dialog.getByRole("feed", { name: "Alle Chats" }).and(dialog.locator('[aria-busy="false"]')).waitFor();
};

const open = async (view: View, address: string, scene: Scene = {}) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: scene.theme ?? "light",
    locale: "de",
    timezoneId: "Europe/Berlin",
  });
  if (scene.recording) await context.addInitScript(installTestMicrophone);
  await context.addInitScript(pinPageClock, Date.parse(scene.now ?? FIXTURE_NOW));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  const unanswered: string[] = [];
  const calls: string[] = [];
  const posted: { path: string; body: unknown }[] = [];
  let created = 0;
  const sent: string[] = [];
  let placesFail = Boolean(scene.placesFailed);
  // `&failolder` in the address: the first page of older versions fails once
  let olderFails = new URL(address, ORIGIN).searchParams.has("failolder") ? 1 : 0;
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (
      ["/app/assistant", "/app/assistant/panel", "/app/assistant/code"].includes(url.pathname) ||
      url.pathname.startsWith("/app/assistant/code/")
    ) {
      const harness = { locale: "de", props: propsOf(scene, url) };
      const colors = [appAccentStyle(plum), appV2InkStyle(plum)].filter(Boolean).join(";");
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="de" class="${scene.theme ?? "light"}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
          `<body class="k2b-ui app-accent-scope" data-k2b-primary="ai" style="margin:0;${colors}"><div id="root"></div>` +
          `<script>window.assistantV2Harness = ${JSON.stringify(harness).replace(/</g, "\\u003c")};</script>` +
          `<script type="module" src="/harness.js"></script></body></html>`,
      });
    }
    const pdfAsset = /^\/pdf-viewer-(engine|worker)(?:-[a-zA-Z0-9]+)?\.js$/.exec(url.pathname);
    if (pdfAsset) return route.fulfill({ path: resolve(ui, `dist/browser/content/pdf-viewer-${pdfAsset[1]}.js`) });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    calls.push(`${method} ${url.pathname}${url.search}`);
    const conversations = fixtureConversations(scene.state ?? "usual");
    if (method !== "GET") posted.push({ path: url.pathname, body: route.request().postDataJSON() });
    // Gustav's settings: the person's preferences and their personalization, as the server keeps them.
    if (url.pathname === "/api/ai/prefs" && method === "GET") return route.fulfill({ json: PREFS });
    if (url.pathname === "/api/ai/prefs" && method === "PUT") {
      const { about, ...rest } = route.request().postDataJSON() as { about?: Partial<typeof PREFS.about> };
      return route.fulfill({ json: { ...PREFS, ...rest, about: { ...PREFS.about, ...about } } });
    }
    if (url.pathname === "/api/ai/memories" && method === "GET")
      return route.fulfill({
        json:
          scene.state === "worst"
            ? [
                "Rechnungen von Steinwerk Nord immer gegen das Angebot prüfen, zuerst die Montagestunden, dann die Anfahrt und zuletzt die Materialpreise, und nie ohne Rücksprache einen Abzug ankündigen.",
                "🪚 Werkstatt schließt freitags um 14 Uhr",
                "日本の取引先には丁寧語で書く",
                "Ö",
              ].map((content, index) => ({
                id: `mem${index}`,
                shortId: `mem${index}`,
                userId: "user-mira",
                kind: index === 1 ? "fact" : "preference",
                content,
                priority: index === 0 ? "pinned" : "normal",
                source: "user",
                sourceConversationId: null,
                sourceMessageId: null,
                resourceRef: null,
                createdAt: FIXTURE_NOW,
                updatedAt: FIXTURE_NOW,
              }))
            : scene.state === "empty"
              ? []
              : [
                  ["Angebote immer mit 14 Tagen Gültigkeit", "agent", "normal"],
                  ["Lieferant für Granit ist Berger Küchen", "agent", "normal"],
                  ["Montags keine Außentermine", "user", "pinned"],
                ].map(([content, source, priority], index) => ({
                  id: `mem-usual-${index}`,
                  shortId: `memu${index}`,
                  userId: "user-mira",
                  kind: "preference",
                  content,
                  priority,
                  source,
                  sourceConversationId: null,
                  sourceMessageId: null,
                  resourceRef: null,
                  createdAt: FIXTURE_NOW,
                  updatedAt: FIXTURE_NOW,
                })),
      });
    if (url.pathname === "/api/ai/prefs/system-prompt" && method === "GET")
      return route.fulfill({
        json: {
          prompt: "Du bist Gustav, der Assistent von Mira.\n" + "Lies die Anweisungen.\n".repeat(90) + "Ende.",
          renderedAt: FIXTURE_NOW,
        },
      });
    if (url.pathname === "/api/ai/approval-preferences" && method === "GET") return route.fulfill({ json: { approvals: [] } });
    if (url.pathname === "/api/ai/skills" && method === "GET")
      return route.fulfill({ json: { skills: scene.state === "empty" ? [] : FIXTURE_SKILLS } });
    // One Skill, as its editor reads it.
    if (url.pathname === `/api/ai/skills/${FIXTURE_SKILLS[0]!.id}` && method === "GET")
      return route.fulfill({
        json: { skill: { ...FIXTURE_SKILLS[0], instructions: "Prüfe jedes Angebot.", extraFrontmatter: {}, references: [] } },
      });
    if (/^\/api\/ai\/skills\/[^/]+\/access$/.test(url.pathname) && method === "GET") return route.fulfill({ json: { access: [] } });
    if (/^\/api\/ai\/skills\/[^/]+\/projects$/.test(url.pathname) && method === "GET") return route.fulfill({ json: { projects: [] } });
    if (url.pathname.endsWith("/skills") && method === "GET") return route.fulfill({ json: { skills: [] } });
    // The embedded access editor asks how many people a signed-in grant would include.
    if (
      url.pathname === "/api/accounts/entities" &&
      method === "GET" &&
      url.searchParams.get("kinds") === "user" &&
      url.searchParams.get("per_page") === "1"
    )
      return route.fulfill({ json: { items: [], pagination: { total: 0 } } });
    // A Project's settings: the models to choose from, who has access, and the save.
    if (url.pathname === "/api/ai/models" && method === "GET") return route.fulfill({ json: PEOPLE_MODELS });
    if (/^\/api\/ai\/projects\/[^/]+\/access$/.test(url.pathname) && method === "GET") return route.fulfill({ json: { access: [] } });
    if (/^\/api\/ai\/projects\/[^/]+$/.test(url.pathname) && method === "PATCH") {
      const project = fixtureProjects("usual").find((entry) => url.pathname.endsWith(`/${entry.id}`));
      return route.fulfill({ json: { ...project, ...(route.request().postDataJSON() as object) } });
    }
    // Cloud's OpenAI-compatible access is on, so the settings show their tab "API-Zugang" (mockup screen 4).
    if (url.pathname === "/api/ai/status" && method === "GET")
      return route.fulfill({ json: { openaiApi: { enabled: true }, options: [] } });
    // All chats: one page of the person's history, searched and filtered as the server does it.
    if (url.pathname.endsWith("/conversations/page") && method === "GET") {
      // The worst Project's 500 chats, 20 to a page after the server's first one: each page its own chats.
      const projectId = url.searchParams.get("projectId");
      if (projectId && scene.state === "worst") {
        const page = Number(url.searchParams.get("page") ?? "1");
        const items = Array.from({ length: 20 }, (_, index) => ({
          ...conversations[index % conversations.length]!,
          id: `Pc${page}x${index}`,
          shortId: `Pc${page}x${index}`,
          title: `Projektchat ${(page - 1) * 20 + index + 1}`,
          projectId,
        }));
        return route.fulfill({ json: { items, total: 500, page, perPage: 20, hasNext: page < 25 } });
      }
      const q = url.searchParams.get("q")?.toLocaleLowerCase();
      const archivedView = url.searchParams.get("archived") === "true";
      const history =
        scene.state === "huge"
          ? Array.from({ length: 1000 }, (_, index) => ({
              ...conversations[index % conversations.length]!,
              id: `Big${index}`,
              shortId: `Big${index}`,
            }))
          : conversations;
      const items = (archivedView ? history.slice(0, 2).map((chat) => ({ ...chat, archivedAt: FIXTURE_NOW })) : history).filter(
        (chat) => !q || chat.title.toLocaleLowerCase().includes(q),
      );
      const total = scene.state === "worst" && !q ? 500 : items.length;
      const page = Number(url.searchParams.get("page") ?? "1");
      const slice = items.slice((page - 1) * 20, page * 20);
      return route.fulfill({ json: { items: slice, total, page, perPage: 20, hasNext: page * 20 < items.length } });
    }
    if (url.pathname.endsWith("/restore") && method === "POST") {
      const id = url.pathname.split("/").at(-2);
      return route.fulfill({ json: conversations.find((chat) => chat.id === id) ?? conversations[0] });
    }
    if (url.pathname === "/api/ai/conversations" && method === "POST") {
      created++;
      return route.fulfill({
        status: 201,
        json: {
          ...conversations[0],
          id: "New001",
          shortId: "New001",
          title: "Neuer Chat",
          titleSource: "default",
          pinnedAt: null,
          runStatus: "idle",
          unreadCompletion: false,
          projectId: null,
        },
      });
    }
    if (url.pathname.startsWith("/api/approvals/") && method === "POST")
      return route.fulfill({ json: { id: FIXTURE_APPROVAL.id, status: "approved", outcome: "approved" } });
    const done = /^\/api\/assistant\/workspace\/conversations\/([^/]+)\/done$/.exec(url.pathname);
    if (done && method !== "GET") {
      const found = conversations.find((conversation) => conversation.id === done[1]);
      return route.fulfill({ json: { ...found, isDone: true } });
    }
    const preview = /^\/api\/assistant\/workspace\/conversations\/([^/]+)\/preview$/.exec(url.pathname);
    if (preview) return route.fulfill({ json: { model: "Standard", files: [{ path: "/Rechnung 2026-118.pdf" }], hasMoreSources: false } });
    const chat = /^\/api\/ai\/conversations\/(\w+)(\/.*)?$/.exec(url.pathname);
    if (chat) {
      const [, , suffix = ""] = chat;
      if (suffix === "/stream") return; // stays open like a quiet stream
      if (suffix === "/viewed") return route.fulfill({ json: {} });
      if (suffix === "/dictations") return route.fulfill({ json: { items: [], nextCursor: null } });
      if (suffix === "/queue") return route.fulfill({ json: scene.busy ? FIXTURE_QUEUE : [] });
      if (suffix === "/timeline") return route.fulfill({ json: scene.chapters ? chaptersOf(scene.chapters).timeline : [] });
      const openChat = conversations.find((conversation) => conversation.id === chat[1]) ?? null;
      if (suffix === "/draft" && method === "PUT") {
        const body = route.request().postDataJSON() as { content: unknown; expectedRevision?: number };
        return route.fulfill({ json: { content: body.content, revision: (body.expectedRevision ?? 0) + 1, updatedAt: FIXTURE_NOW } });
      }
      if (suffix === "/turns" && method === "POST") {
        const body = route.request().postDataJSON() as { message?: string; content?: unknown };
        sent.push(JSON.stringify(body));
        return route.fulfill({ status: 201, json: { turn: { id: "turn9", status: "completed" }, message: FIXTURE_MESSAGES[0] } });
      }
      if (suffix === "/archive" && method === "POST") return route.fulfill({ status: 204 });
      if (suffix === "" && method === "GET" && openChat) {
        // After a message went out, the chat holds it and Gustav's finished answer: the stream has ended.
        const answered = sent.length > 0;
        return route.fulfill({
          json: {
            conversation: {
              ...openChat,
              ...(scene.busy ? { runStatus: "running", todoPlan: FIXTURE_TODO_PLAN } : {}),
              draft: { content: [], revision: answered ? 9 : 0, updatedAt: FIXTURE_NOW },
            },
            messages: [
              ...(scene.chapters ? chaptersOf(scene.chapters).messages : FIXTURE_MESSAGES).map((entry) => ({
                ...entry,
                conversationId: openChat.id,
              })),
              ...(answered
                ? [
                    {
                      ...FIXTURE_MESSAGES[2]!,
                      id: "m5",
                      shortId: "m5",
                      seq: 5,
                      conversationId: openChat.id,
                      message: { role: "user", content: [{ type: "text", text: "Und die Anfahrt?" }] },
                    },
                    {
                      ...FIXTURE_MESSAGES[3]!,
                      id: "m6",
                      shortId: "m6",
                      seq: 6,
                      conversationId: openChat.id,
                      message: { role: "assistant", content: [{ type: "text", text: "Die Anfahrt war nicht vereinbart." }] },
                    },
                  ]
                : []),
            ],
            hasMoreMessages: scene.chapters ? chaptersOf(scene.chapters).hasMoreMessages : false,
            activeTurn: scene.busy && !answered ? FIXTURE_RUNNING_TURN : null,
            timeline: scene.chapters ? chaptersOf(scene.chapters).timeline : [],
          },
        });
      }
    }
    const chatContext = /^\/api\/assistant\/workspace\/conversations\/(\w+)\/context$/.exec(url.pathname);
    if (chatContext) return route.fulfill({ json: contextOf(chatContext[1]!, scene.results, scene.alarms) });
    // A missed alarm caught up from the side panel.
    if (method === "POST" && /\/wakeups\/[\w-]+\/catch-up$/.test(url.pathname)) return route.fulfill({ json: { ok: true } });
    if (/^\/api\/assistant\/workspace\/projects\/\w+\/context$/.test(url.pathname))
      return route.fulfill({
        json: { projectId: url.pathname.split("/")[5], knowledge: [], files: [], references: [], skills: { items: [] } },
      });
    if (url.pathname === "/api/assistant/workspace/sidebar") {
      const state = scene.state ?? "usual";
      return route.fulfill({
        json: {
          conversations,
          counts: {
            unread: 0,
            needsAttention: 0,
            places: { total: FIXTURE_PLACE_CHATS.length, unread: 0, needsAttention: 0 },
            hasArchived: false,
          },
          placeChats: placesFail
            ? null
            : state === "empty"
              ? { total: 0, items: [] }
              : { total: FIXTURE_PLACE_CHATS.length, items: FIXTURE_PLACE_CHATS },
          projects: fixtureProjects(state),
          doneCount: conversations.filter((conversation) => conversation.isDone).length,
          moreConversations: state === "huge",
          questions: scene.waiting ? FIXTURE_QUESTIONS : { items: [], count: 0 },
        },
      });
    }
    const quiet: Record<string, unknown> = {
      "/api/ai/resources/recent": { resources: [] },
      "/api/ai/quotas": { enabled: false, balances: [] },
      "/api/approvals/counts": { total: 0, apps: {} },
      "/api/assistant/workspace/web-reader": { available: false },
      "/api/apps/badges": { total: 0, apps: {} },
    };
    if (url.pathname in quiet) return route.fulfill({ json: quiet[url.pathname] });
    // Gustav › Code opened in the browser: Code of places the person manages, and runs of the own Code it lists.
    if (url.pathname === "/api/assistant/code-list/managed") return route.fulfill({ json: myAppsFixture("normal").managed });
    // The worst list's further page of own Code: Core's last page, with nothing more; `codeMoreFails` fails it.
    if (method === "POST" && url.pathname === "/api/capabilities/v1/queries/core/code.list")
      return scene.codeMoreFails
        ? route.fulfill({ status: 503, json: { message: "Unavailable" } })
        : route.fulfill({ json: { data: { items: [], nextCursor: null } } });
    if (url.pathname === "/api/assistant/code-list/stats" && method === "POST")
      return route.fulfill({ json: myAppsFixture("normal").stats });
    // A chat file's content, for a row of the side panel unfolded under Now: the mail draft Gustav wrote.
    if (method === "GET" && /^\/api\/ai\/conversations\/\w+\/files\/content$/.test(url.pathname))
      return route.fulfill({ contentType: "text/plain; charset=utf-8", body: FIXTURE_DRAFT_TEXT });
    // A chat's stored tabs: a new chat (or one without a stored arrangement) has none; a change is taken.
    if (/^\/api\/assistant\/workspace\/conversations\/\w+\/tabs$/.test(url.pathname))
      return route.fulfill({
        json: method === "GET" ? { state: { tabs: [], layout: null, front: null }, revision: 0 } : { conflict: false, revision: 1 },
      });
    // The operator's logo as the mockup draws it (a dark square with "C"), so pictures of the shell show a logo, not a
    // blank square.
    if (url.pathname === "/branding/logo")
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#0b0b0c"/><text x="16" y="21" text-anchor="middle" font-family="Onest, system-ui, sans-serif" font-size="14" font-weight="600" fill="#ffffff">C</text></svg>',
      });
    // The runs tab's next page of Core's 50, from the long month of `runs.fixture.ts` its cursor names.
    if (method === "POST" && url.pathname === "/api/capabilities/v1/queries/core/code.run.list") {
      const { input } = route.request().postDataJSON() as { input: { cursor: string; limit: number } };
      return route.fulfill({ json: { data: codeRunsPage(input.cursor, input.limit) } });
    }
    // Core's older versions of `?history=<n>`: the numbers below `before`, newest first, `limit` a page.
    if (method === "POST" && url.pathname === "/api/capabilities/v1/queries/core/code.version.list") {
      if (olderFails > 0) {
        olderFails--;
        return route.fulfill({ status: 503, json: { message: "Unavailable" } });
      }
      const { input } = route.request().postDataJSON() as { input: { before: number; limit: number } };
      const numbers = Array.from({ length: Math.max(0, Math.min(input.limit, input.before - 1)) }, (_, index) => input.before - 1 - index);
      const items = numbers.map((number) => ({
        version: {
          id: `v-history-${number}`,
          number,
          createdBy: null,
          createdAt: new Date(Date.parse(FIXTURE_NOW) - (200 - number) * 86_400_000).toISOString(),
        },
        status: "superseded",
        decision: null,
      }));
      const lowest = numbers.at(-1);
      return route.fulfill({ json: { data: { items, nextBefore: lowest && lowest > 1 ? lowest : null } } });
    }
    // "Als ZIP": Core's version read of the version the switcher shows, its file whole in one chunk.
    if (method === "POST" && url.pathname === "/api/capabilities/v1/queries/core/code.version.read") {
      const { input } = route.request().postDataJSON() as { input: { versionId: string; content?: { path: string } } };
      const earlier = sourceTabFixture("earlier");
      if (earlier.state === "ready" && earlier.shown?.id === input.versionId) {
        const content = input.content ? { text: (earlier.lines ?? []).join("\n"), nextOffset: null } : null;
        return route.fulfill({ json: { data: { version: earlier.shown, content } } });
      }
    }
    unanswered.push(`${method} ${url.pathname}`);
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await page.goto(`${ORIGIN}${address}`);
  await page.waitForSelector('body[data-ready="true"]');
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return {
    context,
    page,
    errors,
    unanswered,
    calls,
    posted,
    sent,
    created: () => created,
    recoverPlaces: () => {
      placesFail = false;
    },
  };
};

/** A tab of the side panel's v2 `Tabs` by its name (its count follows the name). */
const openDetail = async (panel: Locator, name: string) => {
  await panel.getByRole("button", { name: "Inhalte dieses Chats", exact: true }).click();
  await panel.page().getByRole("menuitem", { name, exact: true }).click();
  await panel.locator('.k2-tab[aria-current="page"]', { hasText: name }).waitFor();
  expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat", name]);
};
const tab = (panel: Locator, name: string) => panel.locator(".k2-tab", { hasText: new RegExp(`^${name}\\d*$`) });

/** The rules of v2 on the resting page: no outline problem and no layout finding outside the chat's own drawing. */
const layoutProblems = async (page: Page): Promise<string[]> => {
  await page.mouse.move(0, 0);
  const outline = await describeV2Page(page, "[data-k2-workspace]");
  const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: "[data-k2-canvas]" });
  return [...(outline.includes("Problems (") ? [outline] : []), ...layout.problems];
};

/** Waits for something the test's routes saw; the test's own timeout bounds it. */
const until = async (seen: () => boolean) => {
  while (!seen()) await Bun.sleep(100);
};

/** Opens the open chat's "…" in the sidebar: its row's menu, which holds the chat's deeds now that no head does. */
const openChatMenu = async (page: Page) => {
  const label = await page.evaluate(() => {
    const current = document.querySelector('[data-k2-part="Nav"] [aria-current="page"]');
    let node = current?.parentElement ?? null;
    while (node && !node.querySelector('button[aria-label^="Aktionen für "]')) node = node.parentElement;
    return node?.querySelector('button[aria-label^="Aktionen für "]')?.getAttribute("aria-label") ?? null;
  });
  expect(label).not.toBeNull();
  await page.locator('[data-k2-part="Nav"]').getByRole("button", { name: label!, exact: true }).click();
  await settled(page);
};

/** The search controls a person can see: fields and buttons whose name says "search" (a folded field is 1 px). */
const visibleSearchControls = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("input, button, a")]
      .filter((element) => {
        const name = `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("placeholder") ?? ""} ${element.textContent ?? ""}`;
        const rect = element.getBoundingClientRect();
        return /such/i.test(name) && rect.width > 1 && rect.height > 1 && element.checkVisibility({ visibilityProperty: true });
      })
      .map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""),
  );

/** Resolve the AI colour inside the real app theme. Browsers serialize mixed colours differently. */
const expectGustavButton = async (target: Locator) => {
  const { actual, expected } = await target.evaluate((button) => {
    const colors = (node: Element) => {
      const style = getComputedStyle(node);
      return [style.color, style.backgroundColor, style.borderTopColor];
    };
    const probe = document.createElement("span");
    probe.style.color = "var(--k2-button-ai)";
    probe.style.backgroundColor = "color-mix(in srgb, var(--k2-button-ai) 8%, var(--k2-surface))";
    probe.style.borderColor = "color-mix(in srgb, var(--k2-button-ai) 23%, var(--k2-surface))";
    button.append(probe);
    const expected = colors(probe);
    probe.remove();
    return { actual: colors(button), expected };
  });
  expect(actual).toEqual(expected);
};

/** The computed face of the code field, one of its lines, a highlighted token in it and the file's name in its bar. */
const codeFonts = (pane: Locator) =>
  pane.locator('[data-code-source-region="code-tab"]').evaluate((pre) => {
    const face = (node: Element | null) => (node ? getComputedStyle(node).fontFamily : null);
    const probe = document.createElement("i");
    probe.style.fontFamily = "var(--font-mono)";
    document.body.append(probe);
    const mono = getComputedStyle(probe).fontFamily;
    probe.remove();
    return {
      mono,
      pre: face(pre),
      line: face(pre.querySelector(":scope > div")),
      token: face(pre.querySelector('[class^="hl-"]')),
      name: face(document.querySelector(".cp-fileview > .cp-fbar .cp-path b")),
    };
  });

/** Scrolls the nearest scroller of `row` that holds more than it shows (the page itself on the phone) to its end. */
const scrollListToEnd = (row: Element) => {
  let at = row.parentElement;
  while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
  const scroller = at ?? document.scrollingElement ?? document.documentElement;
  scroller.scrollTo({ top: scroller.scrollHeight });
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  // A font that a part uses first (Plex Mono in code) swaps in after the first paint; the picture waits for it.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};

describe("Assistant on v2", () => {
  for (const view of [wide, narrow, phone])
    for (const state of ["usual", "worst", "empty"] as const)
      test(`${view.name} ${state}: the page keeps the v2 rules and shows no loading on its first picture`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { state });
        try {
          await shoot(page, `${view.name}-${state}`);
          expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
          // At 1024 an open chat's path and the head's actions share the head, and v2's path does not give way
          // before a button yet, so "Neuer Chat" is cut; #4392 lets a bar's start give way. Its own case below.
          if (view !== narrow || state === "empty") expect(await layoutProblems(page)).toEqual([]);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  // Mockup v2-assistant v2: a chat that delivered something holds it beside the timeline, its result and its files.
  for (const view of [wide, phone])
    test(`${view.name}: a chat with a result and files keeps the v2 rules, and its result is named`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { results: true });
      try {
        await shoot(page, `${view.name}-chat-results`);
        expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
        if (view === wide) {
          await page.getByText("Rückfrage an Berger Küchen").first().waitFor();
          // The compact overview is permanent. A second tab replaces the last detail.
          const panel = page.getByRole("complementary", { name: "Seitenpanel" });
          expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          expect(await panel.locator(".gv-feedgrp").allTextContents()).toEqual(["Zuletzt hinzugefügt", "Verwendeter Kontext", "Wecker"]);
          const frame = await panel.evaluate((element) => {
            const place = element.getBoundingClientRect();
            const timeline = element.closest(".assistant-chat-layout")!.querySelector(".assistant-chat-messages")!.getBoundingClientRect();
            return {
              width: place.width,
              height: place.height,
              layout: element.closest(".assistant-chat-layout")!.getBoundingClientRect().height,
              timelineEnd: timeline.right,
              start: place.left,
            };
          });
          expect(frame.width).toBe(288);
          expect(await panel.locator(".k2-tab[data-overflow], .k2-tab[data-k2-more]:not([hidden])").count()).toBe(0);
          expect(frame.height).toBeLessThanOrEqual(frame.layout - 32);
          // The alarm stands once: under "Wecker" in the panel, not again in a row above the field (QA 29).
          await page.locator(".assistant-wakeups").waitFor({ state: "attached" });
          await page.locator(".assistant-wakeups").waitFor({ state: "hidden" });
          expect(frame.timelineEnd).toBeLessThanOrEqual(frame.start);
          // Files shows the chat's files as pages, its way to add more, and Gustav's working files with the room used.
          await panel.getByRole("button", { name: "Alle Dateien anzeigen" }).click();
          await panel.locator('.k2-tab[aria-current="page"]', { hasText: "Dateien" }).waitFor();
          expect(await panel.locator(".gv-tile .gv-nm").allTextContents()).toEqual(["Rechnung-2026-118.pdf", "Angebot-2026-031.pdf"]);
          await panel.getByRole("button", { name: "Dateien zur nächsten Nachricht hinzufügen" }).waitFor({ state: "visible" });
          expect(await panel.locator(".gv-working h3").textContent()).toBe("Arbeitsdateien2");
          await shoot(page, `${view.name}-chat-panel-files`);
          // Alarms and Sources, as in the mockup's "Normal" state.
          await openDetail(panel, "Wecker");
          await settled(page);
          expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual(["Antwort von Berger prüfen"]);
          // The alarm's lone date at the row's end ("Mo., 30.11. 09:00") sets proportional figures: tabular ones give
          // each "1" a full figure's width, which read as "30.1 1.".
          const date = panel.locator(".gv-pbody .gv-r__end").first();
          expect(await date.textContent()).toContain("30.11.");
          expect(await date.evaluate((end) => getComputedStyle(end).fontVariantNumeric)).toBe("normal");
          await shoot(page, `${view.name}-chat-panel-alarms-normal`);
          await openDetail(panel, "Quellen");
          expect(await panel.locator(".gv-feedgrp").allTextContents()).toEqual(["Aus deiner Cloud"]);
          expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual([
            "Angebot 2026-031 · Berger Küchen",
            "Berger Küchen GmbH",
            "Buchhaltung 2026 / Belege November",
          ]);
          await shoot(page, `${view.name}-chat-panel-sources`);
          // A click leaves no focus ring on the tab: v2's ring shows on keyboard focus only.
          await settled(page);
          expect(await tab(panel, "Quellen").evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
        } else {
          // The chat's way back leads to its Project and stands alone: the chat's own row names the chat, once.
          expect(await page.locator('[data-k2-part="Back"]').textContent()).toContain("Buchhaltung 2026");
          expect(await page.locator(".gv-phead__title").count()).toBe(0);
          // No room beside the chat: its row names it and opens the same tabs as a sheet.
          // On the phone no panel names the alarm, so its row above the field stays.
          await page.locator(".assistant-wakeups").waitFor({ state: "visible" });
          const open = page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" });
          expect(await open.textContent()).not.toMatch(/\d/);
          // One quiet symbol among the row's symbols: no frame of its own.
          expect(await open.getAttribute("data-variant")).toBe("ghost");
          await open.click();
          const sheet = page.locator(".gv-sheet");
          await sheet.locator('.k2-tab[aria-current="page"]', { hasText: "In diesem Chat" }).waitFor();
          expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
          expect(await sheet.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          expect(await sheet.locator(".k2-tab[data-overflow], .k2-tab[data-k2-more]:not([hidden])").count()).toBe(0);
          await openDetail(sheet, "Dateien");
          await sheet.getByRole("button", { name: "Tab schließen" }).click();
          expect(await sheet.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          await shoot(page, `${view.name}-chat-panel-sheet`);
          // In the sheet a result unfolds as in the column.
          const draft = sheet.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" });
          await draft.click();
          await sheet
            .getByRole("listitem", { name: "Vorschau von Rückfrage an Berger Küchen" })
            .getByText("Abweichung von 123,00 €", { exact: false })
            .waitFor();
          await shoot(page, `${view.name}-chat-panel-sheet-unfold`);
          await draft.click();
          expect(await draft.getAttribute("aria-expanded")).toBe("false");
          await sheet.getByRole("button", { name: "Schließen" }).click();
          await sheet.waitFor({ state: "detached" });
        }
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("a busy chat keeps both blocked actions inside its menu", async () => {
    const { page, context } = await open(wide, "/app/assistant", { busy: true });
    try {
      await openChatMenu(page);
      const menu = page.getByRole("menu").filter({ hasText: "Chatdetails" });
      await menu.waitFor();
      expect(await menu.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      expect(await menu.getByRole("menuitem", { name: /Archivieren/ }).count()).toBe(1);
      for (const name of [/Archivieren/, /Chat als fertig markieren/]) {
        expect(await menu.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
      }
    } finally {
      await context.close();
    }
  }, 60000);
  test("chat details link to the selected chat's files and disambiguate duplicate names", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      await page.route("**/preview", (route) =>
        route.fulfill({
          json: { model: null, files: ["/a/Plan.pdf", "/b/Plan.pdf", "/c/Liste.pdf", "/1", "/2", "/3"].map((path) => ({ path })) },
        }),
      );
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chatdetails" }).click();
      const dialog = page.getByRole("dialog");
      const first = dialog.getByRole("link", { name: "/a/Plan.pdf", exact: true });
      const href = new URL((await first.getAttribute("href"))!, page.url());
      expect(href.searchParams.get("conversation")).toBe(FIXTURE_OPEN_ID);
      expect(href.searchParams.get("artifact")).toBe("/a/Plan.pdf");
      expect(await dialog.getByText("/c/Liste.pdf").count()).toBe(0);
      const all = dialog.getByRole("link", { name: "Alle Dateien" });
      expect(new URL((await all.getAttribute("href"))!, page.url()).searchParams.get("artifact")).toBe("/");
    } finally {
      await context.close();
    }
  }, 60000);
  for (const view of [wide, narrow, phone, { ...phone, width: 320, name: "320" }])
    test(`${view.name}: chat chapter markers stay beside the text and jump back to an earlier turn`, async () => {
      const { page, context, errors } = await open(view, "/app/assistant", { chapters: 8, results: true });
      try {
        const rail = page.getByRole("navigation", { name: "Im Chat springen" });
        await rail.waitFor({ state: "visible" });
        const first = rail.getByRole("button", { name: "Nachricht: Frage 1", exact: true });
        const seen = await rail.evaluate((nav) => {
          const text = document.querySelector(".k2b-chat-timeline__content")!;
          const marks = [...nav.querySelectorAll("button")].map((mark) => mark.getBoundingClientRect());
          return {
            right: Math.max(...marks.map((mark) => mark.right)),
            text: text.getBoundingClientRect().left + parseFloat(getComputedStyle(text).paddingLeft),
            // One continuous surface: a mark starts where the one before ends.
            gaps: marks.slice(1).map((mark, index) => Math.round((mark.top - marks[index]!.bottom) * 10) / 10),
            height: nav.getBoundingClientRect().height,
          };
        });
        expect(seen.right).toBeLessThanOrEqual(seen.text);
        expect(seen.gaps).toEqual(Array.from({ length: 7 }, () => 0));
        expect(seen.height).toBe(80);
        if (view.touch) await first.tap();
        else {
          await first.focus();
          await rail.getByText("Antwort zum Angebot").waitFor();
          await first.press("Escape");
          expect(await rail.getByText("Antwort zum Angebot").count()).toBe(0);
          await first.press("Enter");
        }
        await page.waitForFunction(() => document.querySelector(".k2b-chat-timeline__viewport")!.scrollTop < 40);
        expect(await first.getAttribute("aria-current")).toBe("location");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30000);
  for (const view of [wide, phone])
    test(`${view.name}: 126 chapters take at most half of the chat, in its middle and clear of every other part`, async () => {
      const { page, context, errors } = await open(view, "/app/assistant", { chapters: 126, results: true });
      try {
        const rail = page.getByRole("navigation", { name: "Im Chat springen" });
        await rail.waitFor({ state: "visible" });
        await settled(page);
        const seen = await rail.evaluate((nav) => {
          const box = nav.getBoundingClientRect();
          const area = document.querySelector(".k2b-chat-timeline__viewport")!.getBoundingClientRect();
          // What lies on top at the marks' own places: nothing but the marks.
          const foreign = [0.02, 0.25, 0.5, 0.75, 0.98]
            .map((part) => document.elementFromPoint(box.left + 12, box.top + box.height * part))
            .filter((element) => !nav.contains(element));
          return {
            share: box.height / area.height,
            above: box.top - area.top,
            below: area.bottom - box.bottom,
            foreign: foreign.length,
            field: document.querySelector("textarea")!.getBoundingClientRect().top - box.bottom,
          };
        });
        expect(seen.share).toBeLessThanOrEqual(0.5);
        expect(seen.share).toBeGreaterThan(0.45);
        expect(Math.abs(seen.above - seen.below)).toBeLessThanOrEqual(1);
        expect(seen.foreign).toBe(0);
        expect(seen.field).toBeGreaterThan(0);
        await shoot(page, `${view.name}-chapters-126`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30000);
  test("keyboard focus on chat history remains visible inside the viewport", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      const history = page.locator(".k2b-chat-timeline__viewport").first();
      const ringOf = () =>
        history.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            style: style.outlineStyle,
            width: parseFloat(style.outlineWidth),
            offset: parseFloat(style.outlineOffset),
            color: style.outlineColor,
            radius: parseFloat(style.borderRadius),
            shadow: style.boxShadow,
          };
        });
      // A click into the history draws no ring: the reading surface gets no box.
      await history.click({ position: { x: 40, y: 40 } });
      await settled(page);
      expect((await ringOf()).style).toBe("none");
      await page.keyboard.press("Tab");
      await history.focus();
      await settled(page);
      // The keyboard's focus: 1 px plum inside, rounded, with a soft ring inside it, never a hard square 2 px box.
      const ring = await ringOf();
      expect(ring.style).toBe("solid");
      expect(ring.width).toBe(1);
      expect(ring.offset).toBe(-1);
      expect(ring.color).toBe("rgb(142, 27, 111)");
      expect(ring.radius).toBeGreaterThan(0);
      expect(ring.shadow).toContain("inset");
    } finally {
      await context.close();
    }
  }, 60000);
  test("1440: the side panel keeps the width the person left it at, folds away and comes back, and remembers both", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", {
      results: true,
      panel: { width: 460, collapsed: false },
    });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      expect(await panel.evaluate((element) => element.getBoundingClientRect().width)).toBe(460);
      // The grip says its width and moves it with the keys; Enter puts it back to 288.
      const grip = panel.getByRole("separator", { name: "Breite des Seitenpanels" });
      await grip.focus();
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(() => document.querySelector(".gv-pnl")?.getBoundingClientRect().width === 468);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => {
        const width = document.querySelector(".gv-pnl")?.getBoundingClientRect().width ?? 0;
        return width === 288 && document.cookie.includes("assistant_chat_panel=288");
      });
      // The grip says the width the panel has, once it measured it again.
      await page.waitForFunction(() => {
        const element = document.querySelector(".gv-pnl");
        return (
          element !== null &&
          element.querySelector('[role="separator"]')?.getAttribute("aria-valuenow") === String(element.getBoundingClientRect().width)
        );
      });
      // Hide folds it into a button at the chat's top end. Ctrl+Alt+B brings it back.
      await panel.getByRole("button", { name: "Seitenpanel ausblenden (Strg+Alt+B)" }).click();
      const show = page.locator(".gv-edgebtn").getByRole("button", { name: "In diesem Chat" });
      expect(await show.textContent()).not.toMatch(/\d/);
      // Folded away, the panel names no alarm: the row above the field says it again.
      await page.locator(".assistant-wakeups").waitFor({ state: "visible" });
      const cookie = async () => (await storedCookie(page, "assistant_chat_panel"))?.value;
      expect(await cookie()).toBe("288.c");
      await page.keyboard.press("Control+Alt+KeyB");
      await panel.waitFor();
      expect(await cookie()).toBe("288");
      // Beside the chat the panel names the alarm under "Wecker": the row above the field gives way (QA 29).
      await page.locator(".assistant-wakeups").waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  test("1440: a missed alarm needs the person under Now and catches up from there; Alarms lists every one", async () => {
    const { context, page, errors, unanswered, posted } = await open(wide, "/app/assistant", { alarms: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
      const needs = panel.getByRole("region", { name: "Braucht dich" });
      expect(await needs.locator(".gv-nm").allTextContents()).toEqual(["Skontofrist Berger nachhaken"]);
      expect(await panel.getByRole("region", { name: "Wecker" }).locator(".gv-nm").allTextContents()).toEqual([
        "Antwort von Berger prüfen",
      ]);
      await shoot(page, "1440-chat-panel-alarms");
      const caughtUp = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/catch-up"));
      await needs.getByRole("button", { name: "Nachholen" }).click();
      await caughtUp;
      expect(posted.filter((entry) => entry.path.endsWith("/catch-up"))).toHaveLength(1);
      await openDetail(panel, "Wecker");
      expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual([
        "Antwort von Berger prüfen",
        "Skontofrist Berger nachhaken",
      ]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  test("an open preview survives a context refresh and reads a new delivery of the same file", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", { results: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      const snapshot = contextOf(FIXTURE_OPEN_ID, true);
      let reads = 0;
      let draft = FIXTURE_DRAFT_TEXT;
      await page.route(`${ORIGIN}/api/assistant/workspace/conversations/${FIXTURE_OPEN_ID}/context`, (route) =>
        route.fulfill({ json: snapshot }),
      );
      await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}/files/content**`, (route) => {
        reads++;
        return route.fulfill({ contentType: "text/plain; charset=utf-8", body: draft });
      });
      const refresh = (domain: "conversation-sources" | "conversation-files") =>
        page.evaluate((event) => window.assistantV2Invalidate(event), {
          type: "ai.invalidated",
          changeId: "6aa295df-11bb-4a31-9c89-7676238e2824",
          domains: [domain],
          conversationId: FIXTURE_OPEN_ID,
          projectId: null,
          at: FIXTURE_NOW,
        } satisfies AiInvalidation);

      await panel.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" }).click();
      const body = panel.locator(".gv-mailv__bd");
      const original = await body.elementHandle();
      expect(reads).toBe(1);
      const leavePanel = async () => {
        await page.mouse.move(0, 0);
        await page.locator(".assistant-chat-composer__column textarea").first().focus();
      };
      // Outside the panel, changes apply immediately. The draft moves below the updated PDF.
      await leavePanel();
      snapshot.memories[0]!.content = "Anfahrt getrennt ausweisen";
      snapshot.files[0]!.updatedAt = FIXTURE_NOW;
      await refresh("conversation-sources");
      await panel.getByText("Anfahrt getrennt ausweisen", { exact: true }).waitFor();
      expect(await panel.locator(".gv-r .gv-nm").first().textContent()).toBe("Rechnung-2026-118.pdf");
      expect(await original.evaluate((element) => element.isConnected)).toBe(true);
      expect(reads).toBe(1);

      draft = draft.replace("123,00 €", "456,00 €");
      snapshot.results[0]!.deliveredAt = FIXTURE_NOW;
      await refresh("conversation-files");
      await body.filter({ hasText: "Abweichung von 456,00 €" }).waitFor();
      expect(reads).toBe(2);
      await panel.getByRole("button", { name: "Alle Dateien anzeigen" }).click();
      await leavePanel();
      await refresh("conversation-sources");
      expect(await panel.locator('.k2-tab[aria-current="page"]').textContent()).toBe("Dateien");

      // A different chat has a file at the very same path. It starts with its own closed rows.
      await page.locator('[data-k2-part="Nav"]').getByText("Urlaubsplanung Dezember", { exact: true }).click();
      await page.waitForURL(/conversation=Yes001/);
      await panel.getByText("Rückfrage an Berger Küchen", { exact: true }).waitFor();
      expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
      expect(await panel.locator(".gv-inline").count()).toBe(0);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of [wide, phone])
    for (const theme of ["light", "dark"] as const)
      test(`${view.name} ${theme} small file viewer in an unfolded result and its tab`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { results: true, theme });
        try {
          await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}/files/content**`, (route) =>
            route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdfFixture(2)) }),
          );
          if (view.touch) await page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" }).click();
          const panel = view.touch ? page.locator(".gv-sheet") : page.getByRole("complementary", { name: "Seitenpanel" });
          await panel.locator(".gv-r__main", { hasText: "Rechnung-2026-118.pdf" }).click();
          const expand = { name: "Große Vorschau öffnen" };
          await checkSmallViewer(page, panel.locator(".gv-inline__file"), panel.getByRole("button", expand));
          await shoot(page, `result-${theme}-${view.name}`);
          await panel.getByRole("button", { name: "Im Tab öffnen" }).click();
          const workspace = page.locator(".artifact-workspace");
          await checkSmallViewer(page, workspace, workspace.getByRole("button", expand));
          await shoot(page, `tab-${theme}-${view.name}`);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  for (const view of [wide, phone])
    for (const theme of ["light", "dark"] as const)
      test(`${view.name} ${theme} small file viewer in the project dialog`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj03", { open: false, theme });
        try {
          await page.route("**/projects/*/files/fi1", (route) =>
            route.fulfill({
              json: { file: { mediaType: "application/pdf" }, encoding: "base64", content: Buffer.from(pdfFixture(2)).toString("base64") },
            }),
          );
          if (view.touch)
            await page
              .getByRole("button", { name: /^Kontext/ })
              .first()
              .click();
          await page.getByRole("button", { name: "Oktober.pdf" }).first().click();
          const dialog = page.locator(".k2b-content-file-browser");
          await checkSmallViewer(page, dialog, dialog.getByRole("button", { name: /Große Vorschau öffnen|Open large preview/ }));
          await shoot(page, `project-${theme}-${view.name}`);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);
  test("1440: a result under Now unfolds in place with its preview, opens large and downloads from there, and folds again", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", { results: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      const row = panel.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" });
      expect(await row.getAttribute("aria-expanded")).toBe("false");
      await row.click();
      expect(await row.getAttribute("aria-expanded")).toBe("true");
      const unfolded = panel.getByRole("listitem", { name: "Vorschau von Rückfrage an Berger Küchen" });
      expect(await row.getAttribute("aria-controls")).toBe(await unfolded.getAttribute("id"));
      // The preview is the file itself, loaded once the row unfolds: a mail draft reads as a mail.
      await unfolded.getByText("Abweichung von 123,00 €", { exact: false }).waitFor();
      // The whole draft stands there, greeting and closing included: what would go out, without opening it large.
      expect(await unfolded.locator(".gv-mailv__bd").textContent()).toBe(FIXTURE_DRAFT_TEXT.split("\n\n").slice(1).join("\n\n").trim());
      expect(await unfolded.locator(".gv-mailv__f").allTextContents()).toEqual([
        "Aneinkauf@berger-kuechen.example",
        "BetreffRückfrage zu Rechnung 2026-118",
      ]);
      const download = unfolded.getByRole("link", { name: "Herunterladen" });
      expect(await download.getAttribute("download")).toBe("Rueckfrage-Berger-Kuechen.eml");
      expect(await download.getAttribute("href")).toContain("Rueckfrage-Berger-Kuechen.eml");
      await settled(page);
      await shoot(page, "1440-chat-panel-unfold");
      expect(await layoutProblems(page)).toEqual([]);
      // A second click folds it again; unfolded again, "Groß öffnen" is the way a click on the row went before: the file
      // opens as a tab beside the chat.
      await row.click();
      expect(await row.getAttribute("aria-expanded")).toBe("false");
      expect(await unfolded.count()).toBe(0);
      await row.click();
      await unfolded.getByRole("button", { name: "Groß öffnen" }).click();
      await until(() => (new URL(page.url()).searchParams.get("workspace") ?? "").includes("Rueckfrage-Berger-Kuechen.eml"));
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of [wide, phone])
    test(`${view.name}: Gustav's plan and the waiting messages stand above the field`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { busy: true });
      try {
        await page.locator(".k2b-chat-task").getByText("Belege zählen", { exact: true }).waitFor();
        const queue = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        await queue.getByText("Und schick mir die Summe je Kostenstelle als Tabelle.").waitFor();
        // As in the mockup: the plan, then the queue, then the field, one under the other in the field's column.
        const tops = await page.evaluate(() =>
          [
            ".k2b-chat-tasks",
            ".gq",
            ".assistant-chat-composer__column [data-k2b-chat-composer], .assistant-chat-composer__column textarea",
          ].map((selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1),
        );
        expect(tops.every((top) => top >= 0)).toBe(true);
        expect(tops[0]! < tops[1]! && tops[1]! < tops[2]!).toBe(true);
        expect(await page.locator(".k2b-chat-tasks__count").textContent()).toBe("2 von 5");
        // While Gustav works the current task turns and stands out, and the bar fills in Gustav's colour (mockup).
        const current = page.locator('.k2b-chat-task[data-status="in_progress"]');
        expect(await current.textContent()).toContain("Belege zählen");
        expect(Number(await current.evaluate((element) => getComputedStyle(element).fontWeight))).toBeGreaterThanOrEqual(500);
        expect(await page.locator(".k2b-chat-tasks").getAttribute("data-paused")).toBeNull();
        await settled(page);
        await shoot(page, `${view.name}-chat-busy`);
        // One grid, one step: the head is a row like the others, as high as the
        // plan's head (34 px, 44 px on the phone), and keeps its height when it opens, so nothing below moves.
        const step = view.width > 480 ? 34 : 44;
        const side = view.width > 480 ? 28 : 44;
        const head = queue.locator(".gq-head");
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await queue.locator(".gq-count").textContent()).toBe("2");
        expect(Math.round((await head.boundingBox())!.height)).toBe(step);
        expect(Math.round((await page.locator(".k2b-chat-tasks__header").boundingBox())!.height)).toBe(step);
        await head.click();
        await settled(page);
        expect(await head.getAttribute("aria-expanded")).toBe("true");
        expect(Math.round((await head.boundingBox())!.height)).toBe(step);
        const list = await queue.locator(".gq-list").boundingBox();
        const box = await queue.boundingBox();
        expect(list!.width).toBeGreaterThan(box!.width * 0.9);
        expect(await queue.locator(".gq-item__text > span").allTextContents()).toEqual([
          "Und schick mir die Summe je Kostenstelle als Tabelle.",
          "Belege der Woche zählen",
        ]);
        // Every entry's deeds are plain symbols named by their deed: a pencil for one's own,
        // an x and an arrow; the head has no deed of its own, and no text button is left.
        expect(await queue.getByRole("button", { name: "Entfernen" }).count()).toBe(2);
        expect(await queue.getByRole("button", { name: "Jetzt senden" }).count()).toBe(2);
        expect(await queue.locator(".gq-head .gq-deed").count()).toBe(0);
        const grid = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>(".gq")!;
          const frame = element.getBoundingClientRect();
          const field = document.querySelector<HTMLElement>(".assistant-chat-composer__column textarea")!;
          const center = (rect: DOMRect) => rect.left + rect.width / 2;
          const items = [...element.querySelectorAll<HTMLElement>(".gq-item")];
          const chevron = element.querySelector(".gq-head > .ti")!.getBoundingClientRect();
          const styles = new Set(
            [...element.querySelectorAll<HTMLElement>(".gq-label, .gq-count, .gq-text, .gq-item__text > span")].map((text) => {
              const style = getComputedStyle(text);
              return `${style.fontSize} ${style.fontWeight}`;
            }),
          );
          return {
            fieldEdge: Math.round(field.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(field).paddingLeft)),
            headEdge: Math.round(element.querySelector(".gq-head__start > .ti")!.getBoundingClientRect().left),
            chevron: Math.round(center(chevron)),
            plan: [
              Math.round(document.querySelector(".k2b-chat-tasks__title")!.getBoundingClientRect().left),
              Math.round(center(document.querySelector(".k2b-chat-tasks__header > .ti")!.getBoundingClientRect())),
            ],
            styles: [...styles],
            lines: [element.querySelector(".gq-list")!, ...items].map((part) => getComputedStyle(part).borderTopWidth),
            rows: items.map((item) => {
              const text = item.querySelector<HTMLElement>(".gq-item__text > span")!;
              const words = text.getBoundingClientRect();
              const start = item.querySelector(".gq-item__text")!.firstElementChild!.getBoundingClientRect();
              return {
                edge: Math.round(start.left),
                height: Math.round(item.getBoundingClientRect().height),
                lines: Math.round(words.height / 18),
                wrap: getComputedStyle(text).whiteSpace,
                title: text.title,
                symbols: [...item.querySelectorAll<HTMLElement>(":scope > .gq-deed")].map((button) => {
                  const rect = button.getBoundingClientRect();
                  return {
                    icon: button.querySelector(".ti")?.className.match(/\bti-([\w-]+)/)?.[1] ?? "",
                    glyph: getComputedStyle(button.querySelector(".ti")!).fontSize,
                    variant: button.getAttribute("data-variant"),
                    words: button.textContent?.trim() ?? "",
                    center: Math.round(center(rect)),
                    // the symbol's middle on the middle of the line of words
                    middle: Math.round(rect.top + rect.height / 2 - (words.top + words.height / 2)),
                    side: [Math.round(rect.width), Math.round(rect.height)],
                    radius: getComputedStyle(button).borderTopRightRadius,
                    end: Math.round(frame.right - 1 - rect.right),
                    bottom: Math.round(frame.bottom - 1 - rect.bottom),
                  };
                }),
              };
            }),
          };
        });
        // every row starts on the field's text edge, under the head's sign (with its words or its origin's sign)
        expect(grid.rows.map((row) => row.edge)).toEqual([grid.fieldEdge, grid.fieldEdge]);
        expect(grid.headEdge).toBe(grid.fieldEdge);
        // every row is exactly one step and one line of words; no line inside the box
        expect(grid.rows.map((row) => [row.height, row.lines, row.wrap])).toEqual(grid.rows.map(() => [step, 1, "nowrap"]));
        expect(grid.lines.every((width) => width === "0px")).toBe(true);
        // the symbols' column is fixed: the arrow stands under the head's chevron, the x above the x, the pencil only
        // in one's own row; each is the same size and centred on its row's first line
        const [own, other] = grid.rows;
        expect(own!.symbols.map((symbol) => symbol.icon)).toEqual(["pencil", "x", "arrow-up"]);
        expect(other!.symbols.map((symbol) => symbol.icon)).toEqual(["x", "arrow-up"]);
        expect(own!.symbols.slice(1).map((symbol) => symbol.center)).toEqual(other!.symbols.map((symbol) => symbol.center));
        expect(Math.abs(own!.symbols[2]!.center - grid.chevron)).toBeLessThanOrEqual(1);
        const symbols = grid.rows.flatMap((row) => row.symbols);
        expect(symbols.every((symbol) => symbol.variant === "ghost" && symbol.words === "")).toBe(true);
        expect(symbols.every((symbol) => symbol.side[0] === side && symbol.side[1] === side && symbol.glyph === "16px")).toBe(true);
        expect(symbols.every((symbol) => Math.abs(symbol.middle) <= 1)).toBe(true);
        // the last symbol keeps 4 px to the box's edges, so its 8 px corner is concentric with the box's 12 px
        const last = other!.symbols.at(-1)!;
        expect([last.end, last.bottom, last.radius]).toEqual([4, 4, "8px"]);
        // the plan above keeps the same grid: its words on the same edge, its chevron over the same column
        expect(grid.plan[0]).toBe(grid.fieldEdge);
        expect(Math.abs(grid.plan[1]! - grid.chevron)).toBeLessThanOrEqual(1);
        // two type styles in the whole queue; every message keeps its words whole in its title
        expect(grid.styles.length).toBeLessThanOrEqual(2);
        expect(grid.rows.map((row) => row.title)).toEqual([
          "Und schick mir die Summe je Kostenstelle als Tabelle.",
          "Belege der Woche zählen",
        ]);
        // an alarm's entry has no second line: a small alarm clock before its words names where it came from
        const sign = queue.locator(".gq-item").nth(1).locator(".gq-sign");
        expect(await sign.getAttribute("class")).toContain("ti-alarm");
        expect(await sign.getAttribute("title")).toBe("Wecker „Belege der Woche zählen“");
        expect(await sign.textContent()).toBe("Wecker „Belege der Woche zählen“");
        expect(await queue.locator(".gq-item").first().locator(".gq-sign").count()).toBe(0);
        expect(await visibleCount(queue.locator(".gq-item small"))).toBe(0);
        expect(await visibleCount(queue.getByRole("button", { name: "Bearbeiten" }))).toBe(1);
        // The order speaks for itself: no closing line under the list.
        expect(await queue.getByText("Der Reihe nach.").count()).toBe(0);
        // A symbol shows its name under the pointer, and the rows' buttons are told apart by their message.
        const send = queue.getByRole("button", { name: "Jetzt senden" }).first();
        expect(await send.getAttribute("aria-label")).toBe("Jetzt senden");
        await hoverInPlace(send);
        await page.locator(":popover-open").filter({ hasText: "Jetzt senden" }).waitFor();
        await page.mouse.move(0, 0);
        expect(
          await send.evaluate((button) =>
            (button.getAttribute("aria-labelledby") ?? "")
              .split(" ")
              .map((id) => document.getElementById(id)?.textContent || document.getElementById(id)?.getAttribute("aria-label"))
              .join(" "),
          ),
        ).toBe("Jetzt senden Und schick mir die Summe je Kostenstelle als Tabelle.");
        await shoot(page, `${view.name}-chat-busy-queue`);
        // A failed message and a long one stay one line too. Closed, the head shows the failure as a
        // red sign before the next message; open, the failed row's retry symbol is red and names the failure, and the
        // long message ends in an ellipsis with its words whole in its title.
        const long =
          "Bitte prüfe danach alle offenen Rechnungen vom November gegen die Angebote und schreib mir zu jeder Abweichung einen kurzen Satz mit dem Betrag.";
        const [mine, alarm] = FIXTURE_QUEUE;
        await page.route("**/queue", (route) =>
          route.fulfill({
            json: [
              { ...mine!, state: "failed", error: "dispatch_failed" },
              { ...mine!, id: "5b0c1c52-4a0f-4f3e-9a51-6f1d2c3b4a11", text: long, content: [{ type: "text", text: long }] },
              alarm!,
            ],
          }),
        );
        await page.reload();
        await queue.locator(".gq-count").getByText("3", { exact: true }).waitFor();
        const reason = "Start fehlgeschlagen. Bitte erneut versuchen oder entfernen.";
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await head.locator(".gq-sign[data-bad]").getAttribute("title")).toBe(reason);
        expect(Math.round((await queue.boundingBox())!.height)).toBe(step + 2);
        await head.click();
        await settled(page);
        const retry = queue.getByRole("button", { name: `${reason} Erneut senden` });
        expect(await retry.getAttribute("aria-label")).toBe(`${reason} Erneut senden`);
        expect(await retry.locator(".ti").getAttribute("class")).toContain("ti-refresh");
        const hard = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>(".gq")!;
          const bad = getComputedStyle(element).getPropertyValue("--k2-bad").trim();
          const probe = document.createElement("i");
          probe.style.color = bad;
          element.append(probe);
          const red = getComputedStyle(probe).color;
          probe.remove();
          return {
            heights: [...element.querySelectorAll(".gq-item")].map((item) => Math.round(item.getBoundingClientRect().height)),
            red: [red, getComputedStyle(element.querySelector(".gq-item[data-state=failed] > .gq-deed--send")!).color],
            long: [...element.querySelectorAll<HTMLElement>(".gq-item__text > span")].map((text) => ({
              cut: text.scrollWidth > text.clientWidth,
              title: text.title,
            }))[1],
          };
        });
        expect(hard.heights).toEqual([step, step, step]);
        expect(hard.red[1]).toBe(hard.red[0]);
        expect(hard.long).toEqual({ cut: true, title: long });
        await settled(page);
        await shoot(page, `${view.name}-chat-busy-queue-failed`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("a failed recording upload stays in Gustav's side panel until discarded", async () => {
    const { context, page, errors, unanswered } = await open(panelViews[1]!, "/app/assistant/panel", { recording: true });
    const canLeave = () =>
      page.evaluate(() => {
        const detail = { allowed: true };
        window.dispatchEvent(new CustomEvent("cloud.panel.before-leave", { detail }));
        return detail.allowed;
      });
    const canReload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    let attempts = 0;
    await page.route("**/dictations", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      attempts++;
      return route.fulfill({ status: 503 });
    });
    await page.route("**/dictations/discard", (route) => route.fulfill({ json: { disposition: "discarded" } }));
    try {
      expect(await canLeave()).toBe(true);
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLElement>(".assistant-recording-wave [style]")).some(
          (bar) => Number(bar.style.getPropertyValue("--audio-scale")) > 0.12,
        ),
      );
      expect(await canLeave()).toBe(false);
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      const retry = page.locator(".assistant-dictation-error");
      await retry.waitFor();
      expect(attempts).toBe(1);
      const failure = page.getByRole("alert").filter({ hasText: "Upload fehlgeschlagen" });
      await failure.waitFor();
      await retry.click();
      const second = page.waitForResponse((response) => response.url().endsWith("/dictations") && response.request().method() === "POST");
      await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
      expect((await second).status()).toBe(503);
      await failure.waitFor();
      expect(attempts).toBe(2);
      expect(await canReload()).toBe(false);
      expect(await canLeave()).toBe(false);
      await retry.click();
      await page.getByRole("menuitem", { name: "Diktat verwerfen" }).click();
      await retry.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Diktieren" }).waitFor();
      expect(await canLeave()).toBe(true);
      expect(await canReload()).toBe(true);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: Gustav's side panel draws the chat as the phone's page: its row, the sheet, the plan and the queue`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel", { results: true, busy: true });
      try {
        // No sidebar and no shell: the panel is one column beside the app.
        expect(await page.locator('[data-k2-part="Nav"]').count()).toBe(0);
        const queue = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        await queue.waitFor();
        // The chat's own row names it and opens what it holds, once (mockup v2-assistant-panel-tabs, the phone's `.chead`).
        expect(await page.locator(".gv-phead__title").count()).toBe(0);
        expect(await page.locator(".assistant-context-head").count()).toBe(0);
        const tops = await page.evaluate(() =>
          [".k2b-chat-tasks", ".gq", ".assistant-chat-composer__column textarea", ".assistant-panel-row"].map(
            (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1,
          ),
        );
        expect(tops.every((top, index) => top >= 0 && (index === 0 || top > tops[index - 1]!))).toBe(true);
        await settled(page);
        await shoot(page, `${view.name}-chat`);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" }).click();
        const sheet = page.locator(".gv-sheet");
        await sheet.locator('.k2-tab[aria-current="page"]', { hasText: "In diesem Chat" }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-sheet`);
        await sheet.getByRole("button", { name: "Schließen" }).click();
        await sheet.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("panel-390: a new chat in the side panel has no layout problem", async () => {
    const { context, page, errors, unanswered } = await open(panelViews[1]!, "/app/assistant/panel", { open: false });
    try {
      await page.locator(".assistant-panel-row-end").waitFor();
      await settled(page);
      await shoot(page, "panel-390-new");
      expect(await layoutProblems(page)).toEqual([]);
      await page.getByRole("button", { name: "Alle Chats", exact: true }).click();
      const history = page.getByRole("dialog", { name: "Alle Chats" });
      const chat = history.locator("a.gc-r__main").first();
      await chat.waitFor();
      const href = await chat.getAttribute("href");
      expect(href).toContain("/app/assistant/panel?");
      await chat.click();
      await history.waitFor({ state: "detached" });
      await page.waitForURL(new URL(href!, page.url()).href);
      await page.locator(".k2b-chat-composer").waitFor();
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: "Waiting for you" takes the chat's place in the side panel and leads back to a chat`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel?approvals=1", { waiting: true });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wartet auf dich"]');
        await pane.getByText("Secrets", { exact: true }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-waiting`);
        expect(await layoutProblems(page)).toEqual([]);
        // The approval keeps its whole height: nothing after it starts above its end.
        await settled(page);
        const [card, secrets] = await Promise.all([
          pane.locator("article.cloud-approval").first().boundingBox(),
          pane.getByText("Secrets", { exact: true }).boundingBox(),
        ]);
        expect(card).not.toBeNull();
        expect(secrets!.y).toBeGreaterThanOrEqual(card!.y + card!.height);
        // "New chat" and "All chats" end the view, as they stand under the chat.
        await pane.getByRole("link", { name: "In Gustav öffnen" }).scrollIntoViewIfNeeded();
        await settled(page);
        await shoot(page, `${view.name}-waiting-end`);
        expect(await pane.getByRole("link", { name: "In Gustav öffnen" }).getAttribute("href")).toBe("/app/assistant?approvals=1");
        expect(await pane.getByRole("button", { name: "Neuer Chat" }).count()).toBe(1);
        const back = page.locator('[data-k2-part="Back"]');
        await back.waitFor({ state: "visible" });
        await back.getByRole("link").click();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await pane.count()).toBe(0);
        expect(new URL(page.url()).searchParams.has("approvals")).toBe(false);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The views take the chat's place beside the tabs, and leave the panel's history as the page's: Back and forward and
  // a reload show the same. A file edited in a tab keeps its draft through all of it.
  for (const [view, path] of [...panelViews.map((each) => [each, "/app/assistant/panel"] as const), [wide, "/app/assistant"] as const])
    test(`${view.name}: an edited file keeps its draft while Waiting for you and Code are open, and the way back shows it`, async () => {
      const { context, page, errors } = await open(view, path, { tabs: "file", waiting: true });
      try {
        const tabs = page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]');
        const editor = tabs.locator(".k2b-content-file-view__editor textarea");
        await editor.waitFor({ state: "attached" });
        await editor.evaluate((field: HTMLTextAreaElement) => {
          field.value = "Noch nicht gespeichert";
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const draft = async () => editor.inputValue();
        expect(await draft()).toBe("Noch nicht gespeichert");
        const toView = async (search: string, pane: string) => {
          await page.evaluate((href) => {
            history.pushState(null, "", href);
            dispatchEvent(new PopStateEvent("popstate"));
          }, `${path}${search}`);
          await page.locator(`[data-k2-part="Pane"][aria-label="${pane}"]`).waitFor();
          // The view is in front; the tabs give way. In the panel they stay in the page, where the draft can be read.
          if (path.endsWith("/panel")) expect(await draft()).toBe("Noch nicht gespeichert");
          await tabs.waitFor({ state: path.endsWith("/panel") ? "hidden" : "detached" });
        };
        await toView("?approvals=1", "Wartet auf dich");
        await page.goBack();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await draft()).toBe("Noch nicht gespeichert");
        await toView("?code=1", "Code");
        if (path.endsWith("/panel")) await page.locator('[data-k2-part="Back"]').getByRole("link").click();
        else await page.goBack();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await draft()).toBe("Noch nicht gespeichert");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: the panel's views stand on a reload, and Back and forward move between them and the chat`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/panel", { waiting: true });
      try {
        const chat = page.locator(".k2b-chat-composer");
        const pane = (name: string) => page.locator(`[data-k2-part="Pane"][aria-label="${name}"]`);
        await chat.waitFor();
        await page.goto(`${ORIGIN}/app/assistant/panel?code=1`);
        await pane("Code").waitFor();
        await page.goto(`${ORIGIN}/app/assistant/panel?approvals=1`);
        await pane("Wartet auf dich").waitFor();
        await page.reload();
        await pane("Wartet auf dich").waitFor();
        await page.goBack();
        await pane("Code").waitFor();
        await page.reload();
        await pane("Code").waitFor();
        await page.goForward();
        await pane("Wartet auf dich").waitFor();
        await page.goBack();
        await page.goBack();
        await chat.waitFor();
        expect(await pane("Code").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // A Skill's Cloud link opens that Skill's editor in Gustav's settings: on the page as a view of the Skills tab, named
  // in the address; the side panel, which has no settings, opens it on the page.
  for (const [view, path] of [
    [wide, "/app/assistant"],
    [panelViews[1]!, "/app/assistant/panel"],
  ] as const)
    test(`${view.name}: a Skill's link opens that Skill's editor in the settings, named in the address`, async () => {
      const { context, page, errors } = await open(view, `${path}?skill=skill-0`, {});
      try {
        await page.waitForURL(
          (url) =>
            url.pathname === "/app/assistant" && url.searchParams.get("prefs") === "skills" && url.searchParams.get("skill") === "skill-0",
        );
        await page.getByRole("heading", { level: 1, name: "Gustav-Einstellungen" }).waitFor();
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  for (const view of [wide, phone])
    test(`${view.name}: Skill access opens in the editor and shares its save with content`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?prefs=skills", {});
      const skill = ORIGIN + "/api/ai/skills/skill-0";
      const entries = ["Ella Bender", "Jonas Weber"].map((displayName, i) => ({
        id: "00000000-0000-4000-8000-00000000000" + i,
        principal: { type: "user", userId: "10000000-0000-4000-8000-00000000000" + i },
        permission: i ? "read" : "admin",
        displayName,
        createdAt: FIXTURE_NOW,
      }));
      let saves = 0;
      let updates = 0;
      try {
        await page.route(skill + "/access", (route) => route.fulfill({ json: { access: entries } }));
        await page.route(skill + "/access/" + entries[1]!.id, (route) => {
          expect(route.request().method()).toBe("PATCH");
          expect(route.request().postDataJSON()).toEqual({ permission: "write" });
          updates++;
          if (view === wide && updates === 1) return route.fulfill({ status: 503, json: { message: "offline" } });
          entries[1]!.permission = "write";
          return route.fulfill({ json: {} });
        });
        await page.route(skill, (route) => {
          if (route.request().method() !== "PUT") return route.fallback();
          saves++;
          return route.fulfill({
            json: { skill: { ...FIXTURE_SKILLS[0], ...route.request().postDataJSON(), revision: 2, references: [] } },
          });
        });
        await page.getByRole("button", { name: /Aktionen für angebote-pruefen/ }).click();
        await page.getByRole("menuitem", { name: "Zugriff verwalten" }).click();
        const access = page.getByRole("region", { name: "Zugriff verwalten" });
        const person = access.locator('[data-k2-part="Row"]').filter({ hasText: "Jonas Weber" });
        await person.waitFor();
        await settled(page);
        expect(await page.getByRole("dialog").count()).toBe(0);
        expect(await access.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        await shoot(page, `${view.name}-skill-access`);
        await person.getByRole("button", { name: /^Ansehen/ }).click();
        await page.getByRole("menuitemradio", { name: /Bearbeiten/ }).click();
        await page.locator("textarea").first().fill("Angebote sorgfältig lesen.");
        const bar = page.locator('[data-k2-part="UnsavedBar"]');
        await bar.getByRole("button", { name: "Speichern" }).click();
        if (view === wide) {
          const retry = bar.getByRole("button", { name: "Erneut versuchen" });
          await retry.waitFor();
          expect([saves, updates]).toEqual([1, 1]);
          await retry.click();
        }
        await bar.waitFor({ state: "hidden" });
        expect([saves, updates]).toEqual([1, view === wide ? 2 : 1]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  // The editor is a view of the Skills tab: a change counts in the bar, the tab leads back to the list after asking, and
  // Back returns to the editor.
  for (const view of [wide, phone])
    test(`${view.name}: a Skill's editor saves with the bar, and the Skills tab leads back to the list`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?prefs=skills&skill=skill-0", {});
      try {
        let saves = 0;
        let saved: Record<string, unknown> | undefined;
        await page.route(`${ORIGIN}/api/ai/skills/skill-0`, (route) => {
          if (route.request().method() === "PUT") {
            saves++;
            saved = { ...FIXTURE_SKILLS[0], ...route.request().postDataJSON(), revision: 2, references: [] };
          }
          return saved ? route.fulfill({ json: { skill: saved } }) : route.fallback();
        });
        const description = page.locator("textarea").first();
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        await settled(page);
        // The name and its metadata need at most one line each, even beside Back and the icon picker.
        const header = await page.locator(".gs-skill-line").evaluate((line) => ({
          height: line.getBoundingClientRect().height,
          overflow: line.scrollWidth - line.clientWidth,
        }));
        expect(header.height).toBeLessThanOrEqual(88);
        expect(header.overflow).toBeLessThanOrEqual(1);
        await shoot(page, `${view.name}-skill-editor`);
        const symbol = page.getByRole("button", { name: "Skill-Symbol" });
        await symbol.click();
        await page.getByRole("menuitemradio", { name: "Mail", exact: true }).click();
        await description.fill("Prüft jedes Angebot vor dem Versand.");
        const bar = page.locator('[data-k2-part="UnsavedBar"]');
        await bar.getByRole("button", { name: "Speichern" }).click();
        await page.getByText("Skill gespeichert").first().waitFor();
        expect(saves).toBe(1);
        expect(saved?.extraFrontmatter).toEqual({ "cloud-icon": "mail" });
        await page.getByRole("button", { name: "Zurück zu Skills" }).click();
        await page.waitForURL((url) => url.searchParams.get("prefs") === "skills" && !url.searchParams.has("skill"));
        await page.getByText("rechnung-ablegen").first().waitFor();
        await page.goBack();
        await page.waitForURL((url) => url.searchParams.get("skill") === "skill-0");
        await symbol.click();
        expect(await page.getByRole("menuitemradio", { name: "Mail", exact: true }).getAttribute("aria-checked")).toBe("true");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The way back leads to a chat that still loads; the person goes elsewhere before it is there.
  for (const outcome of ["loads", "fails"] as const)
    test(`the panel stays where the person went when the chat behind the way back ${outcome} late`, async () => {
      const { context, page, errors } = await open(panelViews[0]!, "/app/assistant/panel", { waiting: true });
      try {
        await page.locator(".k2b-chat-composer").waitFor();
        const slow = fixtureConversations("usual").find((chat) => chat.id !== FIXTURE_OPEN_ID)!.id;
        let complete!: () => void;
        const gate = new Promise<void>((resolve) => {
          complete = resolve;
        });
        let asked = 0;
        await page.route(`**/api/ai/conversations/${slow}`, async (route) => {
          asked++;
          await gate;
          return outcome === "fails" ? route.fulfill({ status: 500, json: { error: "offline" } }) : route.fallback();
        });
        const go = (search: string) =>
          page.evaluate((href) => {
            history.pushState(null, "", href);
            dispatchEvent(new PopStateEvent("popstate"));
          }, `/app/assistant/panel${search}`);
        const pane = (name: string) => page.locator(`[data-k2-part="Pane"][aria-label="${name}"]`);
        await go(`?conversation=${slow}`);
        await go("?code=1");
        await pane("Code").waitFor();
        await page.locator('[data-k2-part="Back"]').getByRole("link").click();
        await pane("Code").waitFor({ state: "detached" });
        await go("?approvals=1");
        await pane("Wartet auf dich").waitFor();
        await page.evaluate(() => document.body.setAttribute("data-same-page", ""));
        expect(asked).toBe(2);
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/ai/conversations/${slow}`));
        complete();
        await answered;
        // Long enough for a page load that should not come.
        await page.waitForTimeout(500);
        expect(await page.locator("body[data-same-page]").count()).toBe(1);
        expect(new URL(page.url()).search).toBe("?approvals=1");
        await pane("Wartet auf dich").waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // A link to a Skill that is gone, or that the person may not see: the editor says it could not load, with its retry.
  test("a Skill's link that cannot load says so in the editor's place and offers to read again", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant?skill=gone01", {});
    try {
      await page.getByRole("heading", { name: "Skill nicht geladen", exact: true }).first().waitFor();
      await page.getByRole("button", { name: "Erneut versuchen" }).first().waitFor();
      await page
        .locator(".gp-tabs")
        .getByRole("link", { name: /^Skills/ })
        .click();
      await page.getByText("angebote-pruefen").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    for (const state of ["usual", "empty"] as const)
      test(`${view.name} ${state}: Code takes the chat's place in the side panel and leads back to a chat`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel?code=1", { state, now: APPS_NOW });
        try {
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
          await pane.getByRole("button", { name: "Anlegen", exact: true }).waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-${state}`);
          expect(await layoutProblems(page)).toEqual([]);
          const links = pane.getByRole("link", { name: "In Gustav öffnen" });
          await links.scrollIntoViewIfNeeded();
          await settled(page);
          await shoot(page, `${view.name}-code-${state}-end`);
          expect(await links.getAttribute("href")).toBe("/app/assistant?code=1");
          // With an open chat the way back is that chat, without one the panel's start.
          await page.locator('[data-k2-part="Back"]').getByRole("link").click();
          await page.locator(".k2b-chat-composer").waitFor();
          expect(await pane.count()).toBe(0);
          // The address follows the chat: a reload opens it, not Code.
          await page.waitForURL((url) => !url.searchParams.has("code"));
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  // Automationen als Code v5, a-apps: a Code that writes to its own chat names it in its row, inside the row at every
  // width; a missing chat says it needs the person. (Held by the v1 list's surface test until that list went.)
  for (const view of [wide, phone])
    for (const apps of ["chat", "chat-fehlt"] as const)
      for (const theme of ["light", "dark"] as const)
        test(`${view.name} ${theme}: a Code's row names its chat (${apps}) inside the row`, async () => {
          const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, apps, theme });
          try {
            const row = page.locator('a[href="/app/assistant/code/c_brief1"]:visible').first();
            await row.waitFor();
            await settled(page);
            // The link stands over its row (a table row on wide screens, two lines on the phone); the row carries the words.
            const line = await row.evaluate((link) => {
              const element = link.closest("tr, [role=row], li") ?? link.parentElement!;
              const words = [...element.querySelectorAll("*")].find(
                (node) => node.children.length === 0 && /in\u00a0„Morgenbriefing“|Chat fehlt/.test(node.textContent ?? ""),
              );
              const rect = words?.getBoundingClientRect();
              return rect ? { right: rect.right, row: element.getBoundingClientRect().right } : null;
            });
            expect(line).not.toBeNull();
            expect(line!.right).toBeLessThanOrEqual(line!.row + 0.5);
            // The state says it needs the person, visible at every width: the phone's row shows it under the name.
            if (apps === "chat-fehlt") await page.locator(".cp-state:visible", { hasText: "Braucht dich" }).first().waitFor();
            expect(await layoutProblems(page)).toEqual([]);
            await shoot(page, `${view.name}-${theme}-code-list-${apps}`);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);
  // Every cell of the Code list keeps its words in its own column: "Letzter Lauf unbekannt" ran into the runs' bars
  // beside it at 1440 (also on main before #6158); a long cell wraps in its column, as the state's reason does.
  for (const view of [wide, narrow])
    test(`${view.name}: no cell of the Code list reaches into the next column, the worst list included`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, state: "worst" });
      try {
        await page.locator(".cp-clist td", { hasText: "Letzter Lauf unbekannt" }).first().waitFor();
        await settled(page);
        // what a cell shows: its words and marks, each cut where a part inside the cell clips it ("…"), never the
        // words a clipped part hides
        const spills = await page.locator(".cp-clist").evaluate((table) => {
          const shown = (node: Node, cell: HTMLElement, rect: DOMRect) => {
            let right = rect.right;
            let left = rect.left;
            for (let at = node.parentElement; at && at !== cell.parentElement; at = at.parentElement) {
              if (getComputedStyle(at).overflowX === "visible") continue;
              const clip = at.getBoundingClientRect();
              right = Math.min(right, clip.right);
              left = Math.max(left, clip.left);
            }
            return { left, right };
          };
          return [...table.querySelectorAll<HTMLTableCellElement>("tbody td")]
            .filter((cell) => cell.getClientRects().length > 0)
            .flatMap((cell) => {
              const box = cell.getBoundingClientRect();
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
              const out: string[] = [];
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const leaf = node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : (node as Element).children.length === 0;
                if (!leaf) continue;
                let rect: DOMRect;
                if (node.nodeType === Node.TEXT_NODE) {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  rect = range.getBoundingClientRect();
                } else rect = (node as Element).getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                const { left, right } = shown(node, cell, rect);
                if (right > box.right + 0.5 || left < box.left - 0.5)
                  out.push(
                    `${(node.textContent ?? (node as Element).className).trim().slice(0, 40)}: ${Math.round(left)}–${Math.round(right)} in ${Math.round(box.left)}–${Math.round(box.right)}`,
                  );
              }
              return out;
            });
        });
        expect(spills).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // An automation that needs a chat offers its way out in its row: reachable by keyboard, named by its action and its
  // automation, and inside the row at every width. (Held by the v1 page's surface test until that page went.)
  for (const view of [wide, phone])
    test(`${view.name}: Choose a chat is a keyboard stop named by its automation, inside its row`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?approvals=1", { waiting: true });
      try {
        const choose = page.getByRole("link", { name: "Chat wählen … Wochenbericht Vertrieb" });
        await choose.waitFor();
        await choose.focus();
        expect(await choose.evaluate((element) => document.activeElement === element)).toBe(true);
        await settled(page);
        const fits = await choose.evaluate((link) => {
          const row = link.closest('[data-k2-part="Row"]')!.getBoundingClientRect();
          const own = link.getBoundingClientRect();
          return own.left >= row.left - 0.5 && own.right <= row.right + 0.5 && own.top >= row.top - 0.5 && own.bottom <= row.bottom + 0.5;
        });
        expect(fits).toBe(true);
        // An archived chat is restored right in its row; choosing another is the row's own link to the Code.
        const restore = page.getByRole("button", { name: "Chat wiederherstellen Mahnungen vorbereiten" });
        await restore.waitFor();
        expect(await page.locator('a[href="/app/assistant/code/c_mahn01"]').count()).toBeGreaterThan(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The dialogs of a message's actions are Cloud's v2 dialogs on Gustav's v2 frames; the phone app keeps the v1 ones.
  for (const view of [wide, phone])
    test(`${view.name}: a message's dialogs are v2, keep a failed send open with a way to try again, and give the focus back`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant", {});
      try {
        let feedbackCalls = 0;
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/feedback`, (route) =>
          ++feedbackCalls === 1
            ? route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } })
            : route.fulfill({ json: { feedback: { rating: "down", reasons: ["incomplete"], comment: null, updatedAt: FIXTURE_NOW } } }),
        );
        let forkCalls = 0;
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/fork`, (route) => {
          forkCalls++;
          return route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } });
        });
        // Sending a message again answers with the new message, which replaces the one that opened the dialog.
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/retry`, (route) =>
          route.fulfill({
            json: {
              turn: { id: "turn-again", status: "running" },
              message: {
                ...FIXTURE_MESSAGES[0]!,
                id: "again1",
                shortId: "again1",
                seq: 1,
                message: { role: "user", content: [{ type: "text", text: "Bitte prüfe die Rechnung 2026-118 noch einmal." }] },
              },
            },
          }),
        );
        // The server's words and codes ("busy", "BUSY") never stand as text; the dialog says the failure once.
        const rawCode = () => page.getByText(/^busy$/i).count();
        const dialog = page.locator('[data-k2-part="Dialog"]');
        const shownAndFocused = async (title: string) => {
          await dialog.getByRole("heading", { name: title }).waitFor();
          expect(await dialog.count()).toBe(1);
          expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
          expect(await page.locator(".k2b-panel-dialog, [data-panel-dialog]").count()).toBe(0);
        };
        const answer = page.locator(".k2b-chat-message").filter({ hasText: "Rechnung und Angebot verglichen" }).first();
        await answer.hover();

        // "Verbesserungswürdig": the send fails first, the dialog stays with the reason and tries again with its primary.
        const improve = answer.getByRole("button", { name: "Verbesserungswürdig", exact: true });
        await improve.focus();
        await page.keyboard.press("Enter");
        await shownAndFocused("Feedback zur Antwort");
        const send = dialog.getByRole("button", { name: "Feedback senden" });
        expect(await send.isDisabled()).toBe(true);
        await dialog.getByText("Unvollständig", { exact: true }).click();
        await send.click();
        await dialog.locator('[data-k2-part="Notice"]').waitFor();
        await settled(page);
        expect(await rawCode()).toBe(0);
        await shoot(page, `${view.name}-message-feedback-failed`);
        await dialog.getByRole("button", { name: "Noch einmal versuchen" }).click();
        await dialog.waitFor({ state: "detached" });
        expect(feedbackCalls).toBe(2);
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Negative Bewertung") ?? false);

        // "Details zur Antwort" from the menu "Mehr": its facts in sections; Escape gives the focus back to the menu.
        const more = answer.getByRole("button", { name: "Mehr", exact: true });
        await more.click();
        await page.getByRole("menuitem", { name: "Details zur Antwort" }).click();
        await shownAndFocused("Details zur Antwort");
        expect(await dialog.locator('[data-k2-part="Facts"]').count()).toBeGreaterThan(1);
        await settled(page);
        await shoot(page, `${view.name}-message-info`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Mehr");

        // "In neuem Chat fortsetzen": a proposed name; a failed start says so at the field and keeps it.
        await more.click();
        await page.getByRole("menuitem", { name: "In neuem Chat fortsetzen" }).click();
        await shownAndFocused("In neuem Chat fortsetzen");
        const name = dialog.getByRole("textbox", { name: "Name des Chats" });
        expect(await name.inputValue()).not.toBe("");
        await dialog.getByRole("button", { name: "Chat erstellen" }).click();
        await dialog.locator('[data-k2-part="Notice"]').getByText("Der neue Chat konnte nicht erstellt werden.").waitFor();
        await settled(page);
        expect(await rawCode()).toBe(0);
        // The server failed, not the name: the field stays as it was.
        expect(await name.getAttribute("aria-invalid")).not.toBe("true");
        await shoot(page, `${view.name}-message-fork-failed`);
        // Enter with an emptied name sends nothing, as the disabled button does.
        const before = forkCalls;
        await name.fill("");
        await name.press("Enter");
        await page.waitForTimeout(200);
        expect(forkCalls).toBe(before);
        expect(
          await dialog
            .getByRole("button", { name: "Noch einmal versuchen" })
            .or(dialog.getByRole("button", { name: "Chat erstellen" }))
            .isDisabled(),
        ).toBe(true);
        await dialog.getByRole("button", { name: "Abbrechen" }).click();
        await dialog.waitFor({ state: "detached" });

        // "Bearbeiten und neu senden" on the person's message: its words to change.
        const own = page.locator(".k2b-chat-message").filter({ hasText: "Bitte prüfe die Rechnung 2026-118" }).first();
        await own.hover();
        await own.getByRole("button", { name: "Bearbeiten und neu senden", exact: true }).click();
        await shownAndFocused("Bearbeiten und neu senden");
        expect(await dialog.getByRole("textbox", { name: "Nachricht" }).inputValue()).toContain("Rechnung 2026-118");
        await settled(page);
        await shoot(page, `${view.name}-message-edit`);
        // Sent again: the old message gives way, and the focus goes to the new message's action, never to the page.
        await dialog.getByRole("textbox", { name: "Nachricht" }).fill("Bitte prüfe die Rechnung 2026-118 noch einmal.");
        await dialog.getByRole("button", { name: "Neu senden" }).click();
        await dialog.waitFor({ state: "detached" });
        await page.getByText("Bitte prüfe die Rechnung 2026-118 noch einmal.").waitFor();
        await page.waitForFunction(() => {
          const now = document.activeElement;
          return (
            now !== document.body &&
            (now?.getAttribute("aria-label") === "Bearbeiten und neu senden" || now?.closest(".k2b-chat-composer") !== null)
          );
        });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("1440 and 390: a chat with nothing to show has no panel and no row above it", async () => {
    for (const view of [wide, phone]) {
      const { context, page } = await open(view, "/app/assistant", {});
      try {
        expect(await page.locator(".gv-pnl, .gv-edgebtn, .gv-phead").count()).toBe(0);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
  for (const state of ["usual", "worst"] as const)
    test.todo(`1024 ${state}: an open chat's head keeps "Neuer Chat" whole beside its path (#4392)`, async () => {
      const { context, page } = await open(narrow, "/app/assistant", { state });
      try {
        expect(await layoutProblems(page)).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [phone, wide])
    test(`${view.name}: Code loads its further pages at the list's end in a Code's row shape, and a failed page says so there with its retry`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", {
        open: false,
        now: APPS_NOW,
        apps: "schlimm",
        codeMoreFails: true,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        const table = pane.locator("table.cp-clist");
        // The worst list has a further page of own Code: the list asks for it by itself, and the failure stands at its end.
        const failed = table.locator('[data-k2-part="Failed"]');
        await failed.waitFor();
        expect(await table.getAttribute("aria-rowcount")).toBe("-1");
        expect(await pane.getByRole("button", { name: "Mehr laden" }).count()).toBe(0);
        // The Code of places follows once all own Code stands, so no page ever comes above the rows a person reads.
        expect(await table.locator("tr.cp-grp").count()).toBe(1);
        // While a further page of own Code is to come, its group counts with "+", as the head does.
        expect(await table.locator("tr.cp-grp").textContent()).toMatch(/^Dein Code \d+\+$/);

        // The retry: while the page loads, three rows in a Code's shape stand where the Code will come.
        let release = () => {};
        const gate = new Promise<void>((done) => {
          release = done;
        });
        await page.route("**/api/capabilities/v1/queries/core/code.list", async (route) => {
          await gate;
          if (!page.isClosed()) await route.fulfill({ json: { data: { items: [], nextCursor: null } } });
        });
        await failed.getByRole("button").click();
        const loading = table.locator("tr.cp-loading");
        await loading.first().waitFor();
        const heights = await table.evaluate((element) => ({
          // a Code of two lines; on the phone a long name wraps and its row grows, the loading rows keep two lines
          code: Math.min(
            ...[...element.querySelectorAll("tr[data-virtual-index]:not(.cp-grp)")].map((row) => row.getBoundingClientRect().height),
          ),
          loading: [...element.querySelectorAll("tr.cp-loading")].map((row) => row.getBoundingClientRect().height),
        }));
        // the last of them is the table's last row, without the line under it, as a last Code row would be: Chromium
        // takes that half line off the row, WebKit keeps the row's height
        expect(heights.loading.slice(0, 2)).toEqual([heights.code, heights.code]);
        expect(heights.code - heights.loading[2]!).toBeGreaterThanOrEqual(0);
        expect(heights.code - heights.loading[2]!).toBeLessThanOrEqual(0.5);
        release();
        // The last page came: the places' Code follows the own Code, and nothing more is asked for.
        await table.locator("tr.cp-grp").nth(1).waitFor();
        expect(await table.locator("tr.cp-grp").first().textContent()).toMatch(/^Dein Code \d+$/);
        expect(await table.locator("tr.cp-loading").count()).toBe(0);
        expect(await failed.count()).toBe(0);
        expect(await table.getAttribute("aria-rowcount")).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, narrow, wide, large])
    test(`${view.name}: Code lists the person's Code projects with state, last run and pages, each opening its project`, async () => {
      const { context, page, errors, unanswered, created } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW });
      try {
        // Ported from mockup code-ueberall v4 `gustavList`: the count and "Anlegen" in one bar, then one table.
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        await pane.locator('a[href^="/app/assistant/code/c_"]:visible').first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-list`);
        expect((await pane.locator(".cp-stmt").textContent())?.trim()).toBe("Code 7");
        // One row per Code, in the server's order, each a link to its project (the phone's rows of two lines too).
        const rows = await pane.evaluate((root) =>
          [...root.querySelectorAll<HTMLAnchorElement>('a[href^="/app/assistant/code/c_"]')]
            .filter((link) => link.getClientRects().length > 0)
            .map((link) => link.textContent?.trim() ?? ""),
        );
        const titles = ["Wochenbericht Vertrieb", "Rückfragen sammeln", "Stoffpreise prüfen", "Angebote nachfassen"];
        expect(rows).toHaveLength(titles.length);
        for (const [index, title] of titles.entries()) expect(rows[index]).toContain(title);
        // State in words: a dot alone when all is well, colour only for what needs the person.
        expect(await pane.locator('.cp-state[data-tone="bad"]:visible').count()).toBeGreaterThan(0);
        // v4: Code of places the person manages is its own group, each row opening its place's Code page where it has one.
        expect(await pane.locator(".cp-grp:visible").allTextContents()).toEqual(["Dein Code 4", "Weiterer Code, den du verwaltest 3"]);
        expect(
          await pane.locator('a.cp-ttl[href$="/code"]:visible').evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
        ).toEqual(["/app/grids/b_werk01/code", "/app/mail/mb_kont1/code"]);
        await pane.locator(".cp-ttl:visible", { hasText: "Code von Messe Frühjahr" }).waitFor();
        const waiting = pane.locator(view === phone ? ".cp-ph .cp-state" : "td.cp-hp > .cp-state").filter({
          hasText: "Version 4 wartet auf Freigabe",
        });
        await waiting.waitFor();
        expect(await waiting.getAttribute("data-tone")).toBe("warn");
        expect(await pane.locator(".cp-l2.cp-desk").allTextContents()).not.toContain("Version 4 wartet auf Freigabe");
        const orders = pane.getByRole("link", { name: "Bestellungen", exact: true });
        expect(await orders.getAttribute("href")).toBe("/code/c_werk01/orders");
        if (view === wide) {
          const title = pane.locator("a.cp-ttl:visible").first();
          await hoverInPlace(title);
          await settled(page);
          expect(await title.evaluate((node) => getComputedStyle(node).textDecorationLine)).toBe("underline");
          expect(
            await title.evaluate((node) => {
              const lead = node.closest(".cp-lead")!;
              const delta = Array.from(lead.children, (child) => {
                const box = child.getBoundingClientRect();
                return box.y + box.height / 2;
              });
              return Math.max(...delta) - Math.min(...delta);
            }),
          ).toBeLessThanOrEqual(1);
          const pages = pane.locator(".cp-pages:visible").first();
          expect((await pages.textContent())?.trim()).toBe("Bestellungen, Archiv");
          await settled(page);
          expect(await pages.locator("a").evaluateAll((links) => new Set(links.map((link) => link.getBoundingClientRect().top)).size)).toBe(
            1,
          );
        }
        if (view === phone) {
          // On the phone the shell's bar holds the one search; "Anlegen" is the list's one main action.
          expect(await page.locator(".k2-fab:visible").count()).toBe(0);
          await settled(page);
          expect(await visibleSearchControls(page)).toHaveLength(1);
          await pane.locator(".cp-why:visible", { hasText: "Mail hat das Senden abgelehnt" }).waitFor();
          await pane.getByRole("button", { name: "Anlegen" }).waitFor();
          expect(await pane.locator(".cp-spark:visible").count()).toBe(0);
        } else {
          expect(await pane.locator("th:visible").allTextContents()).toEqual([
            "Info",
            "Zustand",
            "Letzter Lauf",
            "Läufe, 30 Tage",
            "Seiten",
          ]);
          // Runs of 30 days per Code, named for a screen reader; a place's failure says why beside its state.
          expect(await pane.locator(".cp-spark:visible").count()).toBeGreaterThan(0);
          await pane.locator(".cp-why:visible", { hasText: "Mail hat das Senden abgelehnt" }).waitFor();
        }
        expect(await layoutProblems(page)).toEqual([]);
        // HEAD RULE: no head row; "Anlegen" stands in the list's own bar, in Gustav's colour.
        expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
        const create = pane.getByRole("button", { name: "Anlegen", exact: true });
        await settled(page);
        await expectGustavButton(create);
        await create.click();
        await until(() => created() === 1);
        await pane.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: without Code, two example sentences start a chat with Gustav`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, state: "empty" });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        await pane.getByRole("heading", { name: "Noch kein Code", exact: true }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-empty`);
        await pane.getByRole("button", { name: /Fasse mir jeden Montag/ }).click();
        await pane.waitFor({ state: "detached" });
        await until(() => true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("390: a chosen run is the phone's second step, with a way back to the runs", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant/code/c_woche1?tab=runs&run=00000000-0000-4000-8000-000000000001", {
      open: false,
    });
    try {
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
      await pane.getByRole("link", { name: "Läufe" }).first().waitFor();
      await settled(page);
      await shoot(page, "390-code-run");
      await pane.locator(".cp-head").waitFor({ state: "hidden" });
      await pane.locator(".cp-rlist").waitFor({ state: "hidden" });
      // The run's own screen: its automation as the heading; its one way back, to the runs, in the shell's bar.
      await pane.locator(".cp-rdet h2").waitFor();
      await page.locator('[data-k2-part="Back"]').getByText("Läufe").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Mockup code-ueberall v4 `runs()`: the month of `runs.fixture.ts` at the mockup's clock (Sa 05.12.2026, 10:30).
  const runsPane = (page: Page) => page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
  /** Each run row's link, top and height, as drawn. */
  const runRows = (pane: Locator) =>
    pane.locator(".cp-rr").evaluateAll((rows) =>
      rows.map((row) => {
        const box = row.getBoundingClientRect();
        return { href: row.getAttribute("href") ?? "", top: Math.round(box.top), height: Math.round(box.height) };
      }),
    );
  /** The runs list's own scroller: the list on wide screens, the page on the phone. */
  const runsScroller = (pane: Locator) =>
    pane.locator(".cp-rtable").evaluateHandle((table) => {
      let at = table.parentElement;
      while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
      return at ?? document.scrollingElement ?? document.documentElement;
    });
  /** The first run row whose top stands in the runs scroller's view: its link. */
  const firstRunInView = () => {
    const table = document.querySelector('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"] .cp-rtable');
    let at = table?.parentElement ?? null;
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
    const top = at ? at.getBoundingClientRect().top : 0;
    const row = [...(table?.querySelectorAll<HTMLAnchorElement>(".cp-rr") ?? [])].find((link) => link.getBoundingClientRect().top >= top);
    return row?.getAttribute("href") ?? null;
  };
  /**
   * Logs, from the next document on, every scrollTop write to the runs scroller: when, the offset asked for, the offset
   * it took and the scroll height then. Only the test reads the log (`__runsScrollWrites`); the page stays as it was.
   */
  const logRunsScrollWrites = (page: Page) =>
    page.addInitScript(() => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      if (!own?.get || !own.set) return;
      const { get, set } = own;
      const writes: { ms: number; asked: number; took: number; height: number }[] = [];
      Reflect.set(window, "__runsScrollWrites", writes);
      Object.defineProperty(Element.prototype, "scrollTop", {
        configurable: true,
        get(this: Element) {
          return get.call(this);
        },
        set(this: Element, value: number) {
          set.call(this, value);
          if (this.querySelector(".cp-rtable"))
            writes.push({
              ms: Math.round(performance.now()),
              asked: Math.round(value),
              took: Math.round(get.call(this)),
              height: this.scrollHeight,
            });
        },
      });
    });
  /** Where the runs list stands and what its restore did, for a failure message. */
  const runsRestoreEvidence = () => {
    const table = document.querySelector('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"] .cp-rtable');
    let at = table?.parentElement ?? null;
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
    const places = Object.keys(sessionStorage)
      .filter((key) => key.startsWith("k2-virtual:code-runs:"))
      .map((key) => ({ key, value: sessionStorage.getItem(key) }));
    const logged: unknown = Reflect.get(window, "__runsScrollWrites");
    const writes = (Array.isArray(logged) ? logged : []).filter(
      (write): write is { ms: number; asked: number; took: number; height: number } =>
        typeof write === "object" && write !== null && "height" in write && typeof write.height === "number",
    );
    // The restore takes its last step once the end stood at one height for two frames, so its last three writes share
    // that height (see `settle` in @k2b/ui's virtual behavior); a restore given up or still under way ends otherwise.
    const last = writes.slice(-3);
    return {
      places,
      scroller: at ? `${at.tagName.toLowerCase()}.${[...at.classList].join(".")}` : null,
      scrollTop: at?.scrollTop,
      scrollHeight: at?.scrollHeight,
      clientHeight: at?.clientHeight,
      windowScrollY: window.scrollY,
      restoreReachedLastStep: last.length === 3 && last.every((write) => write.height === last[0]?.height),
      writes: writes.slice(-40).map((write) => `${write.ms} ms: ${write.asked} → ${write.took} of ${write.height}`),
    };
  };
  /**
   * Waits until the list's first row in view is `place`. When it never gets there, the failure names the row it stands
   * at, the stored place, the scroller's offsets, the window's and the restore's scroll writes (see #6010).
   */
  const standsAt = async (page: Page, place: string | null) => {
    await page.waitForFunction(`(${firstRunInView})() === ${JSON.stringify(place)}`).catch(() => undefined);
    const first = await page.evaluate(firstRunInView);
    const evidence = first === place ? undefined : { firstRunInView: first, ...(await page.evaluate(runsRestoreEvidence)) };
    expect(first, evidence && `the runs list stands elsewhere:\n${JSON.stringify(evidence, null, 2)}`).toBe(place);
  };
  /** Resolves once the page has asked Core for `count` pages of runs; the test's deadline bounds it. */
  const runPagesReach = (page: Page, calls: string[], count: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (calls.filter((call) => call.includes("/queries/core/code.run.list")).length < count) return;
        page.off("requestfinished", check);
        resolve();
      };
      page.on("requestfinished", check);
      check();
    });
  /** Plays one Code run hint through the page's live handlers, as Core's stream would send it. */
  const runHint = (page: Page, data: { runId: string; state: string; at: string }) =>
    page.evaluate(async (event) => {
      const handlers = (window as unknown as { __codeLive?: { apply: (events: { data: unknown }[]) => Promise<void> }[] }).__codeLive ?? [];
      for (const handler of handlers) await handler.apply([{ data: event }]);
    }, data);

  for (const view of [phone, wide])
    test(`${view.name}: the runs tab lists the month by day in 32 px rows, the failed run with its reason (mockup v4)`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=usual", {
        open: false,
        now: RUNS_NOW,
      });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-runs-v4`);
        const rows = await runRows(pane);
        // A run without a reason is 32 px (36 px on the phone, as in the mockup); the failed one carries its reason below.
        const plain = rows.filter((row) => row.height < 40);
        expect(plain.length).toBeGreaterThan(5);
        expect(new Set(plain.map((row) => row.height))).toEqual(new Set([view === phone ? 36 : 32]));
        expect(await pane.locator(".cp-dh").first().textContent()).toMatch(/^Heute\d+$/);
        expect(await pane.locator(".cp-why").first().textContent()).toBe("Ein Aufruf wurde abgelehnt.");
        expect((await pane.locator(".cp-seg a").allTextContents()).map((text) => text.replace(/\d+/g, ""))).toEqual(["Alle", "Fehler"]);
        expect(await layoutProblems(page)).toEqual([]);
        if (view === wide) {
          // The chosen run beside the list: its automation, then what happened, its calls and its log.
          await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
          expect(await pane.locator(".cp-rdet h3").allTextContents()).toEqual(["Was passiert ist", "Aufrufe2", "Log"]);
        } else {
          await pane.locator(".cp-rdet").waitFor({ state: "hidden" });
          // Today's failed run opened by its address: the phone's second screen (mockup v4 after a tap on the row).
          await page.goto(`${ORIGIN}/app/assistant/code/c_woche1?tab=runs&runs=usual&pick=failed&run=today`);
          await page.waitForSelector('body[data-ready="true"]');
          await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
          await settled(page);
          await shoot(page, "390-code-runs-v4-run");
          expect(await pane.locator(".cp-call").count()).toBe(2);
          // One way back, "‹ Läufe", where the bar's title was (v4): no "‹ Code" row above it, no row of the view's own.
          const back = page.locator('[data-k2-part="Back"]');
          expect(await back.count()).toBe(1);
          expect((await back.textContent())?.trim()).toBe("Läufe");
          expect(await back.getByRole("link").getAttribute("href")).toBe("/app/assistant/code/c_woche1?tab=runs");
          const bar = await page.locator(".layout-header").boundingBox();
          const way = await back.boundingBox();
          expect(bar !== null && way !== null && Math.abs(way.y - bar.y) <= 1).toBe(true);
          await page.locator(".layout-header-title").waitFor({ state: "hidden" });
          // The run's screen is a page of its own (a detail): Gustav's action for a failed run stands in it.
          expect(await layoutProblems(page)).toEqual([]);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [narrow, wide])
    test(`${view.name}: a run opened by its address stands beside the list, and the sidebar and pane keep their places`, async () => {
      const address = "/app/assistant/code/c_woche1?tab=runs&runs=usual&pick=failed";
      const { context, page, errors, unanswered } = await open(view, address, { open: false, now: RUNS_NOW });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        const boxes = () =>
          Promise.all([page.locator('[data-k2-part="Nav"]').boundingBox(), pane.boundingBox(), pane.locator(".cp-rlist").boundingBox()]);
        const before = await boxes();
        await page.goto(`${ORIGIN}${address}&run=today`);
        await page.waitForSelector('body[data-ready="true"]');
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        expect(await boxes()).toEqual(before);
        await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
        await pane.locator(".cp-head").waitFor();
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("390: a run opened from the list is its own screen, and the way back returns to the list", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant/code/c_woche1?tab=runs&runs=usual", { open: false, now: RUNS_NOW });
    try {
      const pane = runsPane(page);
      await pane.locator(".cp-rr").first().click();
      await page.waitForURL(/[?&]run=/);
      await pane.locator(".cp-rdet h2").waitFor();
      await pane.locator(".cp-rlist").waitFor({ state: "hidden" });
      await page.locator('[data-k2-part="Back"]').getByRole("link", { name: "Läufe" }).click();
      await page.waitForURL((url) => !url.searchParams.has("run"));
      await pane.locator(".cp-rr").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1440: a history of 1,170 runs keeps only the rows in view and loads Core's next 50 as the end comes near", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant/code/c_woche1?tab=runs&runs=huge", {
      open: false,
      now: RUNS_NOW,
    });
    try {
      const pane = runsPane(page);
      await pane.locator(".cp-rr").first().waitFor();
      await settled(page);
      expect(await pane.locator(".cp-rtable").getAttribute("aria-rowcount")).toBe("-1");
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list"));
      expect(pages()).toEqual([]);
      for (let round = 1; round <= 3; round++) {
        const loaded = page.waitForResponse((response) => response.url().endsWith("/queries/core/code.run.list"));
        await pane.locator(".cp-rscroll").evaluate((scroller) => scroller.scrollTo({ top: scroller.scrollHeight }));
        await loaded;
        await settled(page);
        expect(pages()).toHaveLength(round);
      }
      // 200 runs loaded, a window of them drawn.
      expect(await pane.locator(".cp-rr").count()).toBeLessThanOrEqual(60);
      expect(await pane.locator(".cp-rr").count()).toBeGreaterThan(10);
      expect(await layoutProblems(page)).toEqual([]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: Fehler with no failure among the newest 50 runs loads on to the first one, on the second page`, async () => {
      // The month's facts: the server's page holds no failure, Core's second page the refused run.
      const failure = (run: { state: string }) => run.state === "failed" || run.state === "cancelled";
      const quiet = codeRunsFixture("quiet");
      expect(quiet.state.kind === "ready" && quiet.state.runs?.items.some(failure)).toBe(false);
      expect(codeRunsPage("quiet:50").items.some((run) => run.firstRefusedCallOrdinal)).toBe(true);
      // The list loads on while pages add nothing and gives up after ten such pages in a row.
      let expected = 0;
      for (let cursor: string | null = "quiet:50", match = 0; cursor; ) {
        const next = codeRunsPage(cursor);
        expected++;
        if (next.items.some(failure)) match = expected;
        if (expected - match >= 10) break;
        cursor = next.nextCursor;
      }
      expect(expected).toBeLessThan(23);
      const { context, page, errors, unanswered, calls } = await open(
        view,
        "/app/assistant/code/c_woche1?tab=runs&runs=quiet&filter=failed",
        {
          open: false,
          now: RUNS_NOW,
        },
      );
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list")).length;
      try {
        const pane = runsPane(page);
        const first = pane.locator(".cp-rr").first();
        await first.waitFor();
        expect(await first.locator(".cp-why").textContent()).toBe("Ein Aufruf wurde abgelehnt.");
        // It loads on while it finds nothing, and gives up by itself before the whole history (24 pages).
        await runPagesReach(page, calls, expected);
        await settled(page);
        const seen = pages();
        expect(seen).toBe(expected);
        const older = pane.getByRole("button", { name: "Ältere Läufe laden" });
        await older.waitFor();
        // The person can still go on.
        const loaded = page.waitForResponse((response) => response.url().endsWith("/queries/core/code.run.list"));
        await older.click();
        await loaded;
        expect(pages()).toBe(seen + 1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: after three pages, a reload and the way back from an older run return to the same row`, async () => {
      const { context, page, errors, unanswered, calls } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=huge", {
        open: false,
        now: RUNS_NOW,
      });
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list")).length;
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        const scroller = await runsScroller(pane);
        // Scrolled a view at a time, as a person does, until the end of the loaded runs brings the third page.
        while (pages() < 3) {
          await scroller.evaluate((element) => element.scrollBy(0, Math.round(element.clientHeight * 0.9)));
          await settled(page);
        }
        await runPagesReach(page, calls, 3);
        await settled(page);
        expect(pages()).toBeGreaterThanOrEqual(3);
        const before = pages();
        // A place among the third page's runs, well before the end.
        await scroller.evaluate((element) => element.scrollTo({ top: Math.round(element.scrollHeight * 0.7) }));
        await settled(page);
        const place = await page.evaluate(firstRunInView);
        expect(place).toMatch(/[?&]run=/);
        await logRunsScrollWrites(page);
        await page.reload();
        await page.waitForSelector('body[data-ready="true"]');
        // The three pages load again, then the list stands at its place.
        await standsAt(page, place);
        expect(pages()).toBeGreaterThanOrEqual(2 * before);
        // An older run's detail, then Back: the list stands where it stood.
        await pane.locator(`.cp-rr[href="${place}"]`).click();
        await page.waitForURL(/[?&]run=/);
        await pane.locator(".cp-rdet h2").waitFor();
        await page.goBack();
        await page.waitForURL((url) => !url.searchParams.has("run"));
        await standsAt(page, place);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [phone, wide])
    test(`${view.name}: a live run that ends or starts moves no row and changes no row's height`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=live&pick=failed", {
        open: false,
        now: RUNS_NOW,
      });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-d[data-tone=run]").first().waitFor();
        await settled(page);
        const before = await runRows(pane);
        // The page's running run ends: "läuft" gives way in its own place.
        await runHint(page, { runId: "00000000-0000-4000-8003-000000000001", state: "succeeded", at: "2026-12-05T09:29:02.000Z" });
        await pane.locator(".cp-d[data-tone=run]").waitFor({ state: "detached" });
        expect(await runRows(pane)).toEqual(before);
        // A run starts: it comes first, every other row keeps its height and moves by the same amount, if at all.
        await runHint(page, { runId: "00000000-0000-4000-8003-000000000002", state: "running", at: "2026-12-05T09:29:40.000Z" });
        await pane.locator(".cp-d[data-tone=run]").first().waitFor();
        const moved = (await runRows(pane)).flatMap((row) => {
          const old = before.find((item) => item.href === row.href);
          return old ? [{ height: row.height - old.height, top: row.top - old.top }] : [];
        });
        expect(moved.length).toBeGreaterThan(5);
        expect(moved.every((row) => row.height === 0)).toBe(true);
        expect(new Set(moved.map((row) => row.top)).size).toBe(1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: a long version history scrolls to its oldest version, Versions is not cut off like Files`, async () => {
      // The phone shows the list as its first step; the wide view the list beside the chosen version.
      const state = "versions-long";
      const { context, page, errors, unanswered } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&versions=40`,
        {
          open: false,
        },
      );
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator(".cp").waitFor();
        await settled(page);
        // Its own layout, not the Files tab's, whose page does not scroll.
        expect(await pane.locator(".cp").getAttribute("data-tab")).toBe("versions");
        const oldest = pane.getByRole("link", { name: /Version 1\b/ }).last();
        // the list draws only the rows in view: it scrolls to its end until the oldest version is drawn there
        for (let step = 0; step < 10 && (await oldest.count()) === 0; step++) {
          await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().evaluate(scrollListToEnd);
          await settled(page);
        }
        await oldest.scrollIntoViewIfNeeded();
        const reachable = await oldest.evaluate((row) => {
          const box = row.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return box.bottom <= window.innerHeight && box.top >= 0 && Boolean(hit && row.contains(hit));
        });
        expect(reachable).toBe(true);
        await shoot(page, `${view.name}-code-versions-long`);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the versions switcher heads only its list and the detail head and divider meet the tabs`, async () => {
      const state = view === phone ? "versions-list" : "versions-long";
      const { context, page, errors, unanswered } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&versions=40`,
        { open: false },
      );
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-versions-head`);
        const boxes = await pane.locator(".cp").evaluate((cp) => {
          const box = (element: Element | Range | null | undefined) => {
            if (!element) return null;
            const { top, right, bottom, left, height } = element.getBoundingClientRect();
            return { top, right, bottom, left, height };
          };
          const list = cp.querySelector('.cp-vers [data-k2-part="Pane"][aria-label="Alle Versionen"]');
          const detail = cp.querySelector('.cp-vers [data-k2-part="Pane"][data-detail]');
          const select = list?.querySelector('[data-slot="head"] button');
          const scroll = box(list?.querySelector(".cp-rscroll"));
          const foot = list?.querySelector(':scope > .k2-scroll > [data-slot="foot"]');
          const footer = box(foot);
          const note = foot?.querySelector('[data-k2-part="Text"]');
          const noteRange = document.createRange();
          if (note) noteRange.selectNodeContents(note);
          return {
            tabs: box(cp.querySelector(".cp-tabs")),
            list: box(list),
            select: box(select),
            rows: box(list?.querySelector('[data-k2-part="Canvas"]')),
            scroll,
            footer,
            footerLine: foot ? getComputedStyle(foot).borderTopWidth : null,
            footerText: note ? box(noteRange) : null,
            // Virtual rows outside the scroller are clipped; only their visible rect can cover the foot.
            overlappingRows: [...(list?.querySelectorAll('.cp-vlist [data-k2-part="Digest.Entry"]') ?? [])].filter((row) => {
              const rect = row.getBoundingClientRect();
              return scroll && footer && Math.min(rect.bottom, scroll.bottom, footer.bottom) > Math.max(rect.top, scroll.top, footer.top);
            }).length,
            divider: box(list?.nextElementSibling),
            detail: box(detail),
            head: box(detail?.querySelector(':scope > [data-slot="head"] > [data-k2-part="Bar"]')),
          };
        });
        const { tabs, list, select, rows, scroll, footer, footerLine, footerText, overlappingRows, divider, detail, head } = boxes;
        expect(list && select && rows).toBeTruthy();
        expect(select!.left).toBeGreaterThanOrEqual(list!.left);
        expect(select!.right).toBeLessThanOrEqual(list!.right);
        expect(select!.top).toBeGreaterThanOrEqual(list!.top);
        expect(select!.bottom).toBeLessThanOrEqual(rows!.top);
        expect(scroll && footer).toBeTruthy();
        expect(footer!.height).toBeGreaterThan(0);
        expect(footer!.top).toBeGreaterThanOrEqual(scroll!.bottom);
        expect(footerLine).toBe("1px");
        expect(footerText).not.toBeNull();
        expect(footerText!.top).toBeGreaterThanOrEqual(footer!.top);
        expect(footerText!.bottom).toBeLessThanOrEqual(footer!.bottom);
        expect(footerText!.right).toBeLessThanOrEqual(footer!.right);
        expect(overlappingRows).toBe(0);
        if (view === wide) {
          expect(tabs && divider && detail && head).toBeTruthy();
          // Both edges belong to the same horizontal line; a negative gap must fail too.
          expect(Math.abs(divider!.top - tabs!.bottom)).toBeLessThanOrEqual(1);
          expect(divider!.height).toBeGreaterThan(0);
          expect(Math.abs(divider!.right - detail!.left)).toBeLessThanOrEqual(1);
          expect(head!.top).toBe(detail!.top);
          expect(head!.top).toBe(divider!.top);
        } else {
          expect(select!.height).toBeGreaterThan(0);
          expect(rows!.height).toBeGreaterThan(0);
          expect(detail!.height).toBe(0);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: a history of 100 versions draws only the rows in view and loads older ones before its end; a failed page tries again`, async () => {
      const state = view === phone ? "versions-list" : "versions-long";
      const { context, page, errors, unanswered, calls } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&history=95&failolder`,
        { open: false },
      );
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.version.list"));
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        const rows = pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]');
        await rows.first().waitFor();
        await settled(page);
        // each row fills its slot of the list exactly, so a place restored by its offset finds the same row
        const heights = await rows.evaluateAll((events) =>
          events.map((event) => [event.getBoundingClientRect().height, event.parentElement?.getBoundingClientRect().height]),
        );
        expect(heights.every(([own, slot]) => own === 53 && slot === 53)).toBe(true);
        // the list's scroller: the nearest that scrolls, the page itself on the phone
        const toEnd = () => rows.first().evaluate(scrollListToEnd);
        // the first page of older versions fails: the list's end says so with its retry, the versions above stay
        await toEnd();
        const retry = pane.locator(".k2-virtual-end").getByRole("button");
        await retry.waitFor();
        expect(pages()).toHaveLength(1);
        expect(await pane.getByRole("link", { name: /Version 96\b/ }).count()).toBe(1);
        await shoot(page, `${view.name}-code-versions-older-failed`);
        await retry.click();
        await settled(page);
        // scrolling on loads Core's pages of 20 until version 1, each page once after the failed one
        for (let step = 0; step < 30 && (await pane.getByRole("link", { name: /Version 1\b/ }).count()) === 0; step++) {
          await toEnd();
          await settled(page);
        }
        await pane.getByRole("link", { name: /Version 1\b/ }).waitFor();
        expect(pages()).toHaveLength(6);
        expect(await pane.locator(".k2-virtual-end").count()).toBe(0);
        // 100 versions loaded, a window of them drawn
        expect(await rows.count()).toBeLessThan(50);
        await shoot(page, `${view.name}-code-versions-oldest`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the files' version switcher names each version with when it ran, and the chosen one's files stand under it`, async () => {
      // Mockup code-ueberall v4, Gustav › Dateien › Versionen: version 3 is chosen while 4 runs and 5 waits, still off.
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=code&state=code-version", {
        open: false,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator('[data-code-source-region="code-tab"]').waitFor();
        await settled(page);
        // The code and the file's name stand in the mono face down to each line and token (global.css's `*` rule
        // named every element sans), as in the mockup.
        const fonts = await codeFonts(pane);
        // WebKit writes the family without quotes
        expect(fonts.mono).toMatch(/^"?Geist Mono"?, /);
        expect(fonts).toEqual({ mono: fonts.mono, pre: fonts.mono, line: fonts.mono, token: fonts.mono, name: fonts.mono });
        const bar = pane.locator(".cp-fileview > .cp-fbar");
        const switcher = bar.getByRole("button", { name: "Version 3", exact: true });
        // Earlier than the running version: the bar compares it with that one, off until pressed.
        expect(await bar.getByRole("button", { name: "Mit der aktiven Version vergleichen" }).getAttribute("aria-pressed")).toBe("false");
        // Before the file the folder `cld code pull` writes this Code into, and on a computer the files as a ZIP.
        const zip = bar.getByRole("button", { name: "Als ZIP" });
        if (view.width >= 1024) {
          expect(await bar.locator(".cp-path").textContent()).toBe("me/c_3mfa / code.ts");
          await zip.waitFor({ state: "visible" });
        } else await zip.waitFor({ state: "hidden" });
        const place = async () => ({
          bar: await bar.boundingBox(),
          switcher: await switcher.boundingBox(),
          code: await pane.locator('[data-code-source-region="code-tab"]').boundingBox(),
        });
        const closed = await place();
        await switcher.click();
        await page.getByRole("menuitemradio").first().waitFor();
        await settled(page);
        // Newest first: the one that waits, the running one with since when and who switched it on, earlier ones with
        // when they ran; a version that never ran says its state. Below each name what that version changes, the running
        // one who switched it on, and one from before Core kept a summary who made it. The way to all versions stays.
        const entries = await page.getByRole("menuitemradio").evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.querySelector(".k2-mi-label")?.textContent,
            dot: node.querySelector(".k2-mi-lead")?.getAttribute("data-status") ?? null,
            chosen: node.getAttribute("aria-checked"),
            line: node.querySelector(".k2-mi-desc")?.textContent ?? null,
          })),
        );
        expect(entries.map(({ line, ...entry }) => entry)).toEqual([
          { name: "Version 5 · Bereit, noch aus", dot: "warn", chosen: "false" },
          { name: "Version 4 · aktiv seit 28.10.", dot: "ok", chosen: "false" },
          { name: "Version 3 · 21.10. bis 28.10.", dot: "neutral", chosen: "true" },
          { name: "Version 2 · Abgelehnt", dot: "neutral", chosen: "false" },
          { name: "Version 1 · 14.10. bis 21.10.", dot: "neutral", chosen: "false" },
        ]);
        expect(entries.slice(0, 4).map((entry) => entry.line)).toEqual([
          "Frist von 14 auf 10 Tage",
          "eingeschaltet von Ben Schulz",
          "CSV-Download dazu",
          "Störungen von status.example dazu",
        ]);
        expect(entries[4]?.line).toMatch(/^von Lea Muster · /);
        expect(await page.getByRole("menuitem", { name: "Alle Versionen" }).getAttribute("href")).toBe(
          "/app/assistant/code/c_woche1?tab=versions",
        );
        // The menu stands inside the screen, and opening it moves nothing on the page.
        const menu = await page
          .getByRole("menuitemradio")
          .first()
          .evaluate((node) => node.closest('[role="menu"], [role="dialog"]')!.getBoundingClientRect().toJSON());
        expect(menu.left >= 0 && menu.right <= view.width && menu.bottom <= view.height).toBe(true);
        expect(await place()).toEqual(closed);
        await shoot(page, `${view.name}-code-version-switcher`);
        await page.keyboard.press("Escape");
        await page.getByRole("menuitemradio").first().waitFor({ state: "hidden" });
        expect(await place()).toEqual(closed);
        // The bar and the code it controls belong together: no line or shadow between them.
        expect(await bar.evaluate((node) => [getComputedStyle(node).borderBottomWidth, getComputedStyle(node).boxShadow])).toEqual([
          "0px",
          "none",
        ]);
        await shoot(page, `${view.name}-code-files`);
        if (view.width >= 1024) {
          // The chosen version's files as one archive, read from Core in the page's bounded chunks.
          const [download] = await Promise.all([page.waitForEvent("download"), zip.click()]);
          expect(download.suggestedFilename()).toBe("c_3mfa-v3.zip");
          // A stream, not `path()`: WebKit runs in a remote browser here.
          const bytes: Buffer[] = [];
          for await (const chunk of await download.createReadStream()) bytes.push(Buffer.from(chunk));
          expect(Buffer.concat(bytes).subarray(0, 2).toString("latin1")).toBe("PK");
          await settled(page);
          expect(await zip.getAttribute("aria-busy")).toBeNull();
        }
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: an automation's trigger stands on one line beside its name, cut with its full words when too long`, async () => {
      // A Code with ten automations whose triggers are long sentences ("Wenn im Space Logistik eine Aufgabe fällig wird").
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?state=long", { open: false });
      try {
        const table = page.locator("table.cp-ta");
        await table.waitFor();
        await settled(page);
        const automations = await table.evaluate((node) => ({
          columns: [...node.querySelectorAll("thead th")].map((head) => Math.round(head.getBoundingClientRect().width)),
          triggers: [...node.querySelectorAll<HTMLElement>("tbody td.cp-trig")]
            .filter((cell) => cell.getClientRects().length > 0)
            .map((cell) => {
              const range = document.createRange();
              range.selectNodeContents(cell);
              const tops = [...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top));
              return { text: cell.textContent?.trim(), lines: new Set(tops).size, title: cell.title || null };
            }),
        }));
        await shoot(page, `${view.name}-code-automations`);
        if (view.width >= 1440) {
          // One line each, the full words as the cut text's title; the name keeps the widest column.
          expect(automations.triggers.length).toBeGreaterThan(0);
          for (const trigger of automations.triggers) expect(trigger).toEqual({ text: trigger.text, lines: 1, title: trigger.text });
          expect(automations.columns[0]).toBe(Math.max(...automations.columns));
        } else expect(automations.triggers).toEqual([]);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, narrow, wide, large])
    for (const tab of ["overview", "runs", "code", "versions", "routes"] as const)
      test(`${view.name}: a personal Code opens as a project with its head, facts and the ${tab} view`, async () => {
        // The overview shows a Code with a page, two automations and a database, so pages, last runs and quota all stand.
        const address = tab === "overview" ? "/app/assistant/code/c_woche1?state=with-pages" : `/app/assistant/code/c_woche1?tab=${tab}`;
        const { context, page, errors, unanswered } = await open(view, address, { open: false });
        try {
          // Ported from mockup code-projekte v21 `#detail`, `#runs`, `#files` (head from code-ueberall v4): the tinted head, its facts and the tabs.
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
          await pane.locator(".cp").waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-${tab}`);
          if (view === phone) {
            // One bar, as the real shell draws it (global.css, the phone bar): the way back stands where the bar's
            // title was, in the bar's row, and the page starts below it. The harness keeps Layout's chain for this.
            await page.locator(".layout-header-title").waitFor({ state: "hidden" });
            const bar = await page.locator(".layout-header").boundingBox();
            const back = await page.locator('[data-k2-part="Back"]').boundingBox();
            expect(back && bar && Math.abs(back.y - bar.y) <= 1 && back.y + back.height <= bar.y + bar.height + 1).toBe(true);
          }
          const head = pane.locator(".cp-head");
          if (!(tab === "runs" && view === phone)) {
            await head.getByRole("heading", { level: 1, name: "Wochenbericht Vertrieb" }).waitFor();
            // Mockup code-ueberall v4: the fourth fact (failures, 7 days) shows once its count is known.
            expect((await head.locator(".cp-facts dt").allTextContents()).slice(0, 3)).toEqual(["Automationen", "Version", "Läuft als"]);
            const tabs = head.getByRole("navigation", { name: "Bereiche des Codes" });
            const label = (text: string | null) => (text ?? "").replace(/\s*\d+$/, "");
            expect((await tabs.locator("a").allTextContents()).map(label)).toEqual(["Übersicht", "Läufe", "Routen", "Dateien", "Rechte"]);
            expect(label(await tabs.locator('a[aria-current="page"]').textContent())).toBe(
              { overview: "Übersicht", runs: "Läufe", code: "Dateien", versions: "Dateien", routes: "Routen" }[tab],
            );
            // Gustav's action uses the same tint in every app.
            const edit = head.getByRole("button", { name: "Bearbeiten mit Gustav", exact: true });
            if (view !== phone) await expectGustavButton(edit);
          }
          if (tab === "overview") {
            await pane.getByRole("heading", { level: 2, name: /Letzte Läufe/ }).waitFor();
            expect(await pane.locator(".cp-cmd").textContent()).toContain("cld code pull");
            // Each last run's day and time stand whole in their column, apart from its name (no "07:00Zeitplan").
            const crowded = await pane.locator(".cp-orr").evaluateAll((rows) =>
              rows.flatMap((row) => {
                const time = row.querySelector<HTMLElement>(".cp-ot")!;
                const name = row.querySelector<HTMLElement>(".cp-on")!;
                const gap = name.getBoundingClientRect().left - time.getBoundingClientRect().right;
                return time.scrollWidth > time.clientWidth || gap < 8 ? [`${time.textContent}|${name.textContent}`] : [];
              }),
            );
            expect(crowded).toEqual([]);
            // "Alle … ›" ends on the section's content edge, as the mockup's `.more` does (no style of another part on it).
            const offEdge = await pane.locator(".cp-sec h2 .cp-all").evaluateAll((links) =>
              links.flatMap((link) => {
                const section = link.closest<HTMLElement>(".cp-sec")!;
                const edge = section.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(section).paddingRight);
                return Math.abs(link.getBoundingClientRect().right - edge) > 1 ? [link.textContent ?? ""] : [];
              }),
            );
            expect(offEdge).toEqual([]);
            // ... and on the baseline of its section's title, also where the description's source needs a line of its own.
            const offBaseline = await pane.locator(".cp-sec h2 .cp-all").evaluateAll((links) =>
              links.flatMap((link) => {
                // An empty inline block sits with its bottom on the baseline of the line it stands in.
                const probe = () => Object.assign(document.createElement("span"), { style: "display:inline-block;width:0;height:0" });
                const title = link.closest("h2")!.insertBefore(probe(), link.closest("h2")!.firstChild);
                const own = link.appendChild(probe());
                const apart = Math.abs(title.getBoundingClientRect().top - own.getBoundingClientRect().top);
                title.remove();
                own.remove();
                return apart > 1 ? [`${link.textContent}: ${apart}px`] : [];
              }),
            );
            expect(offBaseline).toEqual([]);
            // The tables stay in the main column: inside their section, and never under the side column beside it.
            const overflowing = await pane.locator(".cp-main .cp-tb").evaluateAll((tables) =>
              tables.flatMap((table) => {
                const section = table.closest<HTMLElement>(".cp-sec")!;
                const box = table.getBoundingClientRect();
                const edge = section.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(section).paddingRight);
                // The side column stands beside the main one on wider panes and below it on the phone.
                const side = table.closest(".cp-cols")?.querySelector<HTMLElement>(".cp-ctx")?.getBoundingClientRect();
                const beside = side !== undefined && side.left >= section.getBoundingClientRect().right - 1;
                return box.right > edge + 1 || (beside && box.right > side.left) ? [section.querySelector("h2")?.textContent ?? ""] : [];
              }),
            );
            expect(overflowing).toEqual([]);
          }
          if (tab === "runs") {
            // The list and the chosen run each scroll in themselves; the page itself does not scroll.
            const scrolls = await pane.locator(".cp").evaluate((root) => root.scrollHeight <= root.clientHeight + 1);
            expect(scrolls).toBe(true);
            expect(await pane.locator(".cp-rr:visible").count()).toBeGreaterThan(0);
            // The chart above the list: one bar per day of the last 30 days; a day says its numbers on keyboard focus.
            expect(await pane.locator(".cp-day").count()).toBe(30);
            await pane.locator(".cp-day").last().focus();
            await pane.locator(".cp-day").last().locator(".cp-ctip").waitFor({ state: "visible" });
            expect(await pane.locator(".cp-day").last().getAttribute("aria-label")).toBe("heute: 2 erfolgreich, 0 fehlgeschlagen");
          }
          if (tab === "routes") {
            // Mockup code-ueberall v4 `routes()`: one table, a group row per kind, the public webhook marked.
            expect(await pane.locator(".cp-routes-grp").allTextContents()).toEqual([
              "Seiten und Downloads3Öffnet man im Browser.",
              "Formulare und API2Rufen die Seiten des Codes auf.",
              "Webhooks1Rufen andere Dienste von außen auf.",
            ]);
            expect(await pane.locator("tr:has([data-public]) .cp-routes-path").allTextContents()).toEqual(["/zahlung"]);
            // Nothing runs out sideways inside the page, which scrolls only down (a borrowed nowrap once clipped the lead at 390).
            expect(await pane.locator(".cp").evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
            // Worst case: the longest path the checker allows (200 characters) and a long title still stay inside.
            const worst = await pane.locator(".cp").evaluate((root) => {
              const row = root.querySelector('tr[data-entrypoint="route:POST:/rechnung/:id/ausstellen"]')!;
              const path = `/${Array.from({ length: 20 }, (_, index) => `abschnitt-${index}`).join("/")}`.slice(0, 200);
              row.querySelector(".cp-routes-path")!.innerHTML = (path.match(/[^/]*\/|[^/]+$/g) ?? [path]).join("<wbr>");
              row.querySelectorAll("td")[1]!.textContent = "Rechnung mit allen Positionen, Rabatten und Zahlungsbedingungen ausstellen";
              return root.scrollWidth <= root.clientWidth;
            });
            expect(worst).toBe(true);
            const row = await pane.locator('tr[data-entrypoint="route:GET:/rechnung"] td').first().boundingBox();
            // 40 px rows as in v4 (the collapsed border may add its pixel).
            if (view === wide || view === large) expect([40, 41]).toContain(Math.round(row!.height));
          }
          if (tab === "code") {
            await pane.locator('[data-code-source-region="code-tab"]').waitFor();
            expect(await pane.locator(".cp-code > div").count()).toBeGreaterThan(0);
            const fonts = await codeFonts(pane);
            expect(fonts).toEqual({ mono: fonts.mono, pre: fonts.mono, line: fonts.mono, token: fonts.mono, name: fonts.mono });
          }
          if (tab === "versions") {
            // All versions live in the frame of Runs, their switcher the head of their column: a timeline and the chosen
            // version (the waiting one until the address names another), each scrolling in itself; no v1 islands, no
            // approval box.
            await pane.locator(".cp-versions [aria-label='Alle Versionen'] > [data-slot='head']").getByText("Alle Versionen").waitFor();
            expect(await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').count()).toBeGreaterThan(0);
            expect(await pane.locator(".cp").evaluate((root) => root.scrollHeight <= root.clientHeight + 1)).toBe(true);
            expect(await pane.locator(".cp-vers .cloud-code__island").count()).toBe(0);
            expect(await pane.locator(".cp-vers .cloud-approval-slot").count()).toBe(0);
            if (view === phone) {
              // The phone shows the list alone; a tapped version is its own page with "‹ Alle Versionen" in the bar.
              await pane.locator(".cp-vers [data-detail]").waitFor({ state: "hidden" });
              // The detail is not shown, so the head keeps its "Review approval".
              await pane.locator('.cp-head [data-k2b-primary="blue"] a').waitFor();
              expect(await layoutProblems(page)).toEqual([]);
              const chosen = await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().getByRole("link").getAttribute("href");
              await page.goto(`${ORIGIN}${chosen}`);
              await page.waitForSelector('body[data-ready="true"]');
              await settled(page);
              await shoot(page, "390-code-versions-version");
              const back = page.locator('[data-k2-part="Back"]');
              expect(await back.count()).toBe(1);
              expect((await back.textContent())?.trim()).toBe("Alle Versionen");
              expect(await back.getByRole("link").getAttribute("href")).toBe("/app/assistant/code/c_woche1?tab=versions");
              await pane.locator(".cp-head").waitFor({ state: "hidden" });
              await pane.locator('.cp-vers [data-k2-part="Pane"][aria-label="Alle Versionen"]').waitFor({ state: "hidden" });
            }
            await pane.locator('.cp-vers [data-detail] > [data-slot="head"]').getByText("Version 5", { exact: true }).waitFor();
            // The waiting version decides flat under its head: one visible blue primary on the page.
            await pane.locator(".cp-vapp").getByRole("button", { name: "Version 5 einschalten" }).waitFor();
            const blue = await pane
              .locator('[data-k2b-primary="blue"] :is(a, button)')
              .evaluateAll((nodes) => nodes.filter((node) => (node as HTMLElement).offsetParent !== null).length);
            expect(blue).toBe(1);
          }
          expect(await layoutProblems(page)).toEqual([]);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  for (const view of [phone, wide])
    for (const state of ["refused", "approval", "waiting"] as const)
      test(`${view.name}: Rights shows what the Code runs as and may do, ${state === "refused" ? "a refused right" : state === "approval" ? "the approval" : "a version to switch on"}, who sees it and secrets`, async () => {
        const { context, page, errors, unanswered } = await open(view, `/app/assistant/code/c_woche1?tab=rights&state=${state}`, {
          open: false,
        });
        try {
          // Ported from mockup code-ueberall v4 `rights()`: titled sections, rights grouped, the state on the right.
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
          await pane.locator(".cp-rx").waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-rights-${state}`);
          const titles = await pane.locator(".cp-sx h2").allTextContents();
          expect(titles).toEqual([
            ...(state === "refused" ? [] : ["Freigabe"]),
            "Läuft als",
            "Was der Code darf",
            "Wer den Code sieht",
            "Secrets",
          ]);
          const rights = pane.getByRole("navigation", { name: "Bereiche des Codes" }).locator('a[href$="?tab=rights"]');
          expect(await rights.locator(".cp-dot").getAttribute("data-tone")).toBe(state === "refused" ? "bad" : "warn");
          if (state === "refused") expect(await pane.locator('.cp-grant[data-refused=""]').textContent()).toContain("Zugriff fehlt");
          // The head's "Freigabe ansehen" is the page's blue primary beside Gustav's action, also in the assistant.
          if (state === "approval") {
            const fill = (name: string) =>
              pane
                .getByRole("link", { name })
                .or(pane.getByRole("button", { name }))
                .first()
                .evaluate((node) => getComputedStyle(node).backgroundColor);
            expect(await fill("Freigabe ansehen")).not.toBe(await fill("Bearbeiten mit Gustav"));
          }
          if (state === "waiting")
            expect(await pane.locator(".cp-deeds > *").allTextContents()).toEqual(["Version 5 einschalten", "Änderungen ansehen"]);
          expect(await layoutProblems(page)).toEqual([]);
          // Outside Rights the head offers "Freigabe ansehen" as the page's one blue primary (v4), on Overview too.
          if (state === "waiting") {
            await page.goto(new URL("/app/assistant/code/c_woche1?state=waiting", page.url()).href);
            await pane.locator(".cp-tabs").waitFor();
            await settled(page);
            expect(await pane.locator('a[href$="?tab=rights"][data-variant="primary"]').count()).toBe(1);
            expect(await layoutProblems(page)).toEqual([]);
          }
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: Rights opens the secret dialogs on v2 (add, replace, change URL) and shows its notices`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=rights&state=secrets", {
        open: false,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        const row = pane.locator('section[aria-labelledby="cp-rx-secrets"] li.cp-grant').first();
        const dialog = page.getByRole("dialog");
        await pane.locator(".cp-rx").waitFor();
        await settled(page);
        const shootDialog = async (name: string) => {
          await dialog.waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-secret-${name}`);
          // a v2 Dialog with v2 fields; the v1 dialogs stay on the v1 page only
          expect(await page.locator('[data-k2-part="Dialog"]').count()).toBe(1);
          expect(await dialog.locator(".k2b-text-input, .cloud-code__secret-form").count()).toBe(0);
          // its main button is the Code page's blue primary, not Gustav's action
          const fill = (node: Element) => getComputedStyle(node).backgroundColor;
          expect(await dialog.locator('[data-variant="primary"]').evaluate(fill)).not.toBe(
            await pane.getByRole("button", { name: "Bearbeiten mit Gustav", exact: true }).first().evaluate(fill),
          );
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        };
        await pane.getByRole("button", { name: "Secret hinzufügen" }).click();
        await dialog.waitFor();
        // name, URL, path, header and value in mono; the value hidden behind its eye
        expect(await dialog.locator("[data-mono]").count()).toBe(5);
        expect(await dialog.getByRole("button", { name: "Passwort anzeigen" }).count()).toBe(1);
        await shootDialog("create");
        await row.getByRole("button", { name: "Ersetzen" }).click();
        await shootDialog("replace");
        await row.locator("button[aria-haspopup]").click();
        await page.getByRole("menuitem", { name: "URL ändern …" }).click();
        // a typical API address stays whole in its full-width field (about 34 mono characters on the phone)
        await dialog
          .locator('input[type="url"]')
          .fill(view === phone ? "https://api.lager-beispiel.de" : "https://api.buchhaltung-beispiel.de");
        expect(
          await dialog.locator('input[type="url"]').evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth),
        ).toBe(true);
        await dialog.locator('input[type="url"]').fill("https://api.neu-beispiel.de");
        await dialog.locator(".cp-diff").waitFor();
        await shootDialog("binding");
        expect(await layoutProblems(page)).toEqual([]);
        // What happened to a secret stands as a v2 notice at the top of the secrets.
        for (const state of ["secrets-unsubmitted", "secrets-refused"] as const) {
          await page.goto(new URL(`/app/assistant/code/c_woche1?tab=rights&state=${state}`, page.url()).href);
          const secrets = pane.locator('section[aria-labelledby="cp-rx-secrets"]');
          await secrets.waitFor();
          await secrets.scrollIntoViewIfNeeded();
          await settled(page);
          await shoot(page, `${view.name}-code-secret-${state}`);
          expect(await secrets.locator('[data-k2-part="Notice"]').count()).toBe(1);
          expect(await layoutProblems(page)).toEqual([]);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: a Project's chats load at the list's end in the port's row, and a failed page says so there with its retry`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj09", { state: "worst", open: false });
      try {
        const list = page.locator(".gp-chats");
        await list.locator("[data-virtual-index]").first().waitFor();
        // The port's row: 46 px and its line; where the Project is at most 600 px wide, the description stacks (50 px).
        const stacked = await page.locator(".gp").evaluate((gp) => gp.getBoundingClientRect().width <= 600);
        const row = stacked ? 51 : 47;
        // Bring the list's end into view until the second server page's last chat stands in it.
        const readTo = async (title: string) => {
          for (let step = 0; step < 40 && (await list.getByRole("link", { name: title, exact: true }).count()) === 0; step++) {
            await list.evaluate((element) => {
              const items = element.querySelectorAll("[data-virtual-index]");
              (element.querySelector(".k2-virtual-end") ?? items[items.length - 1])?.scrollIntoView({ block: "end" });
            });
            await page.waitForTimeout(100);
          }
        };
        await readTo("Projektchat 40");
        expect(await list.getByRole("link", { name: "Projektchat 40", exact: true }).count()).toBe(1);
        const shape = await list.evaluate((element) => {
          const items = [...element.querySelectorAll<HTMLElement>(".k2-virtual-item")];
          return {
            items: items.length,
            loaded: Number(items[0]?.getAttribute("aria-setsize") ?? 0),
            slots: [...new Set(items.map((item) => item.getBoundingClientRect().height))],
            rows: [...new Set(items.map((item) => item.querySelector(".gp-r")!.getBoundingClientRect().height))],
          };
        });
        // More pages follow, so the list's size is unknown; it draws only the rows near the view, not all it loaded.
        expect(shape.loaded).toBe(-1);
        expect(shape.items).toBeLessThan(60);
        expect(shape.slots).toEqual([row]);
        expect(shape.rows).toEqual([row]);
        // No button grows the list.
        expect(await page.getByRole("button", { name: /Weitere Chats laden/ }).count()).toBe(0);

        // The fourth page fails: the list's end says so with its retry; the retry brings the page.
        let fail = true;
        await page.route("**/api/ai/conversations/page?*", (route) => {
          const url = new URL(route.request().url());
          if (fail && url.searchParams.get("page") === "4") return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          return route.fallback();
        });
        await readTo("Projektchat 60");
        const failed = list.locator('.k2-virtual-end [data-k2-part="Failed"]');
        for (let step = 0; step < 40 && (await failed.count()) === 0; step++) {
          await list.evaluate((element) => element.querySelector(".k2-virtual-end")?.scrollIntoView({ block: "end" }));
          await page.waitForTimeout(100);
        }
        await failed.waitFor();
        fail = false;
        await failed.getByRole("button").click();
        await readTo("Projektchat 80");
        expect(await list.getByRole("link", { name: "Projektchat 80", exact: true }).count()).toBe(1);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test(`${phone.name}: a Project's stacked chat rows stand where they were first drawn; only the list's estimate corrects`, async () => {
    const { context, page, errors } = await open(phone, "/app/assistant?project=Prj09", { state: "worst", open: false });
    try {
      // The rows as they are first put into the page, before any observer or measurement of the browser ran: the picture
      // the server draws, since the server draws the same markup with the same styles.
      await context.addInitScript(() => {
        const seen = new MutationObserver(() => {
          const rows = [...document.querySelectorAll<HTMLElement>(".gp-chats .k2-virtual-item[data-virtual-index]")];
          if (rows.length === 0) return;
          seen.disconnect();
          Object.assign(window, {
            firstRows: rows.map((row) => {
              const rect = row.getBoundingClientRect();
              return { index: row.dataset.virtualIndex, top: rect.top, height: rect.height };
            }),
          });
        });
        seen.observe(document, { childList: true, subtree: true });
      });
      await page.reload();
      const list = page.locator(".gp-chats");
      await list.locator("[data-virtual-index]").first().waitFor();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await page.waitForTimeout(300);
      const { first, now, viewport } = await page.evaluate(() => ({
        first: (window as unknown as { firstRows: { index: string; top: number; height: number }[] }).firstRows,
        now: [...document.querySelectorAll<HTMLElement>(".gp-chats .k2-virtual-item[data-virtual-index]")].map((row) => {
          const rect = row.getBoundingClientRect();
          return { index: row.dataset.virtualIndex, top: rect.top, height: rect.height };
        }),
        viewport: window.innerHeight,
      }));
      // the Project is narrower than 600 px here, so its rows stack: 50 px and their line from the first picture on
      const shown = first.filter((row) => row.top < viewport);
      expect(shown.length).toBeGreaterThan(0);
      expect([...new Set(shown.map((row) => row.height))]).toEqual([51]);
      for (const row of shown) expect(now.find((after) => after.index === row.index)).toEqual(row);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, narrow, wide, large])
    test(`${view.name}: a Project shows its object head and views, its chats under the composer, and its instructions and files`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj03", { open: false });
      try {
        // Ported from mockup v2-assistant v2, screen 3: the Project's own head stands where the path bar stood.
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Buchhaltung 2026"]');
        await pane.getByRole("heading", { level: 1, name: "Buchhaltung 2026" }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-project`);
        // No path bar: the workspace keeps only its slot for the sidebar's toggle.
        expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
        // Its views, with what each holds from the server's read: three chats; two pieces of knowledge and two files.
        const views = pane.getByRole("navigation", { name: "Ansichten des Projekts" });
        expect((await views.getByRole("button").allTextContents()).map((label) => label.replace(/\s+/g, " ").trim())).toEqual([
          "Chats 3",
          "Kontext 4",
          "Einstellungen",
          ...(view === phone ? [] : ["Neuer Chat"]),
        ]);
        for (const title of ["Rechnung 2026-118 prüfen", "Mahnung an Kunde Berger formulieren", "Steuerberater: Fragen zur Umsatzsteuer"]) {
          expect(await pane.getByRole("link", { name: title }).count()).toBe(1);
          // Each chat's settings in its row's menu, as the mockup's ⋯.
          const menu = pane.getByRole("button", { name: `Aktionen für „${title}“` });
          expect(await menu.count()).toBe(1);
          expect(await menu.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
        }
        expect(await page.getByPlaceholder("Neuen Chat in Buchhaltung 2026 beginnen").count()).toBe(1);
        const side = pane.getByRole("complementary", { name: "Projektkontext" });
        await side.waitFor({ state: view === phone ? "hidden" : "visible" });
        if (view !== phone) {
          expect(await side.locator(".gp-shead h2").allTextContents()).toEqual(["Anweisungen", "Dateien2"]);
          expect(await side.getByRole("button", { name: "Oktober.pdf" }).count()).toBe(1);
          // "Neuer Chat" starts the Project's chat where it is written: in its composer.
          await views.getByRole("button", { name: "Neuer Chat" }).click();
          await page.waitForFunction(() => Boolean(document.activeElement?.closest(".gp-composer")));
        }
        // Context holds everything else of the Project (v1's column), so no way of it is lost.
        await views.getByRole("button", { name: /^Kontext/ }).click();
        await pane.getByRole("button", { name: "Mahnstufen und Fristen", exact: true }).waitFor();
        expect(await page.locator(".k2-fab:visible").count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Inside a page-high `Canvas` a state is drawn small unless it says `fill`: easy to forget in a new pane.
  for (const view of [wide, phone])
    for (const [screen, address, title] of [
      ["project", "/app/assistant?project=Prj03", "Noch keine Chats"],
      ["code", "/app/assistant/code", "Noch kein Code"],
      ["skill", "/app/assistant?skill=gone01", "Skill nicht geladen"],
    ] as const)
      test(`${view.name} ${screen}: the state of a whole pane is drawn at the size of a page`, async () => {
        const { context, page } = await open(view, address, { state: "empty", open: false, now: APPS_NOW });
        try {
          const state = page.locator(".k2-state", { has: page.getByRole("heading", { name: title, exact: true }) });
          await state.waitFor();
          await settled(page);
          await shoot(page, `${view.name}-state-${screen}`);
          expect(
            await state.evaluate((element) => {
              const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
              const [picture, heading, sentence] = [box(".k2-ill"), box(".k2-state-title"), box(".k2-state-text")];
              return {
                picture: [Math.round(picture.width), Math.round(picture.height)],
                toTitle: Math.round(heading.top - picture.bottom),
                toSentence: Math.round(sentence.top - heading.bottom),
              };
            }),
          ).toEqual({ picture: [160, 120], toTitle: 4, toSentence: 6 });
          expect(await layoutProblems(page)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  /** break-ui: every screen with the worst realistic data and with none; each break is named, by screen and width. */
  const SCREENS = [
    { name: "apps", address: "/app/assistant/code", pane: "Code", states: ["worst", "empty"] },
    {
      name: "project",
      address: "/app/assistant?project=Prj09",
      pane: "Sanierung Altbau Hauptstraße 12 mit Denkmalschutzauflagen und Fördermitteln",
      states: ["worst"],
    },
    { name: "project-empty", address: "/app/assistant?project=Prj01", pane: "Werkstatt Angebote", states: ["empty"] },
    { name: "prefs", address: "/app/assistant?prefs=personalization", pane: "Personalisieren", states: ["worst", "empty"] },
    { name: "project-settings", address: "/app/assistant?project=Prj09&settings=1", pane: "Projekt-Einstellungen", states: ["worst"] },
  ] as const;
  for (const view of [phone, wide])
    test(`${view.name} break-ui: every Assistant screen holds its worst and its empty data`, async () => {
      const breaks: Record<string, string[]> = {};
      for (const screen of SCREENS)
        for (const state of screen.states) {
          // My apps & automations reads its own day; the page clock follows it, as in the apps test.
          const { context, page, errors, unanswered } = await open(view, screen.address, {
            state,
            open: false,
            ...(screen.name === "apps" ? { now: APPS_NOW } : {}),
          });
          try {
            const pane = page.locator(`[data-k2-part="Pane"][aria-label="${screen.pane}"]`).first();
            await pane.waitFor({ timeout: 10_000 }).catch(() => undefined);
            await settled(page);
            if (screen.name === "apps" && state === "worst" && view === wide) {
              const links = pane.locator("td.cp-pages a").first();
              expect(await links.evaluate((link) => getComputedStyle(link).textDecorationLine)).toBe("underline");
              expect(await links.locator(".ti-external-link").count()).toBe(1);
              await links.focus();
              await settled(page);
              expect(
                await links.evaluate((link) => {
                  const bounds = link.getBoundingClientRect();
                  const cell = link.closest("td")!.getBoundingClientRect();
                  return bounds.width > 0 && bounds.left >= cell.left && bounds.right <= cell.right && bounds.bottom <= cell.bottom;
                }),
              ).toBe(true);
              expect(await pane.getByRole("link", { name: "+45 weitere Seiten", exact: true }).getAttribute("href")).toBe(
                "/app/grids/b_werk01/code",
              );
              expect(await pane.locator("td.cp-pages").first().getByRole("link").count()).toBe(6);
            }
            await shoot(page, `${view.name}-break-${screen.name}-${state}`);
            const found = [
              ...((await pane.count()) === 0 ? [`no pane "${screen.pane}"`] : []),
              ...(await layoutProblems(page)),
              ...errors,
              ...unanswered.map((entry) => `unanswered ${entry}`),
            ];
            if (found.length) breaks[`${screen.name} ${state}`] = found;
          } finally {
            await context.close();
          }
        }
      if (view === wide) {
        // All chats: the worst history of 500 chats, opened from the sidebar.
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { state: "worst" });
        try {
          await page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true }).click();
          await page.getByRole("dialog", { name: "Alle Chats" }).locator(".gc-r").first().waitFor();
          await settled(page);
          await shoot(page, `${view.name}-break-all-chats-worst`);
          const found = [...(await layoutProblems(page)), ...errors, ...unanswered.map((entry) => `unanswered ${entry}`)];
          if (found.length) breaks["all-chats worst"] = found;
        } finally {
          await context.close();
        }
      }
      expect(breaks).toEqual({});
    }, 240_000);

  test("on the phone the chat fills the screen and its composer stands in view", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant");
    try {
      // A chat's main action is its composer: nothing floats over it.
      expect(await page.locator(".k2-fab:visible").count()).toBe(0);
      // One search on the phone: the shell's bar; the head's field folds into it.
      expect(await visibleSearchControls(page)).toHaveLength(1);
      const composer = page.locator(".assistant-chat-composer");
      const rect = await composer.boundingBox();
      expect(rect && rect.y + rect.height <= phone.height).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("New chat at the top of the sidebar starts a chat", async () => {
    const { context, page, errors, created } = await open(wide, "/app/assistant");
    try {
      // HEAD RULE: no head row; search and New chat are the two symbols at the top of the sidebar.
      expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
      const nav = page.locator('[data-k2-part="Nav"]');
      await nav.getByRole("button", { name: "Alle Chats durchsuchen" }).waitFor({ state: "visible" });
      await nav.getByRole("button", { name: "Neuer Chat" }).click();
      await page.waitForURL(/conversation=New001/);
      expect(created()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed queue read keeps the draft and blocks submission until retry", async () => {
    const { page, context } = await open(wide, "/app/assistant", { busy: true });
    try {
      await page.route("**/queue", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
      await page.reload();
      const retry = page.getByRole("button", { name: "Erneut versuchen" }).first();
      await retry.waitFor();
      const field = page.locator(".assistant-chat-composer textarea").first();
      await field.fill("Entwurf");
      await field.press("Enter");
      expect(await field.inputValue()).toContain("Entwurf");
      await page.unroute("**/queue");
      await retry.click();
      await page.locator(".gq").waitFor();
      await page.route("**/Yes001/queue", (route) => route.fulfill({ status: 503, json: { message: "offline" } }));
      await page.locator('[data-k2-part="Nav"] a[href$="conversation=Yes001"]').first().click();
      await retry.waitFor();
      expect(await page.locator(".gq").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 60000);

  test("a message goes out from the composer in the v2 pane", async () => {
    const { context, page, errors, sent, posted } = await open(wide, "/app/assistant");
    try {
      const field = page.locator(".assistant-chat-composer textarea").first();
      await field.fill("Und die Anfahrt?");
      await field.press("Enter");
      await until(() => sent.length > 0);
      // The answer streams through Cloud's shared chat parts (tested with them); here the turn goes out with its text.
      expect(posted.some((entry) => entry.path.endsWith("/draft") && JSON.stringify(entry.body).includes("Und die Anfahrt?"))).toBe(true);
      expect(sent).toHaveLength(1);
      expect(await field.inputValue()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Waiting for you and Code replace each other on click, Back and Forward", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant?approvals=1", { waiting: true });
    try {
      const nav = page.locator('[data-k2-part="Nav"]');
      const code = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
      const waiting = page.locator('[data-k2-part="Pane"][aria-label="Wartet auf dich"]');
      await waiting.waitFor();
      await nav.locator('a[href="/app/assistant?code=1"]').click();
      await code.waitFor();
      expect(await waiting.count()).toBe(0);
      await page.goBack();
      await waiting.waitFor();
      expect(await code.count()).toBe(0);
      await page.goForward();
      await code.waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Waiting for you keeps the v2 rules, and an approval is decided in place", async () => {
    for (const view of [wide, phone]) {
      const { context, page, errors, posted } = await open(view, "/app/assistant?approvals=1", { waiting: true });
      try {
        await shoot(page, `${view.name}-waiting`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await page.getByText("Version 2 von „Lagerliste exportieren“ einschalten").count()).toBe(1);
        expect(await page.getByRole("button", { name: "Chat wiederherstellen" }).count()).toBe(1);
        // Only the sidebar has the aggregate. Each group in the pane carries its own count.
        if (view === wide) {
          expect(await page.locator('[data-k2-part="Nav"] a[href="/app/assistant?approvals=1"] .k2-ni-count').textContent()).toBe("5");
          expect(await page.locator('[data-k2-part="StatusRow"]').count()).toBe(0);
        }
        if (view === wide) {
          await page.getByRole("button", { name: "Rückfrage zu Rechnung 2026-118 an Frau Berger senden" }).click();
          await until(() => posted.some((entry) => entry.path.startsWith("/api/approvals/")));
          expect(posted.some((entry) => entry.path.startsWith("/api/approvals/"))).toBe(true);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  // The chat's settings are a v2 dialog: its name, description and pin, how search finds it. A failed save keeps the
  // dialog with the reason; the saved chat says so, and the focus goes back to the chat's menu.
  test("API access retries an unreadable status and replaces the address when disabled", async () => {
    const { page, context } = await open(wide, "/app/assistant?prefs=api-access", { open: false, prefsFailed: true });
    try {
      let available = false;
      await page.route("**/api/ai/status", (route) =>
        available ? route.fulfill({ json: { openaiApi: { enabled: false }, options: [] } }) : route.fulfill({ status: 503, json: {} }),
      );
      await page.reload();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(new URL(page.url()).search).toBe("?prefs=api-access");
      const length = await page.evaluate(() => history.length);
      available = true;
      await retry.click();
      await page.waitForURL(/prefs=personalization$/);
      await page.getByRole("heading", { name: "Über dich" }).waitFor();
      expect(await page.evaluate(() => history.length)).toBe(length);
    } finally {
      await context.close();
    }
  }, 60000);
  test("chat index retry reads status without requesting a new run", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      let reads = 0;
      let writes = 0;
      await page.route("**/enrichment", (route) =>
        ++reads === 1
          ? route.fulfill({ status: 503, json: {} })
          : route.fulfill({ json: { status: { enrichedAt: FIXTURE_NOW, dirty: false, keywords: ["Montage"] }, runs: [] } }),
      );
      await page.route("**/reindex", (route) => {
        writes++;
        return route.fulfill({ json: {} });
      });
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chat bearbeiten …" }).click();
      const dialog = page.getByRole("dialog");
      // no run is there to keep: the failure stands in their place, a title and one sentence under its motif, and no box
      const failed = dialog.locator(`[data-k2-part="Failed"]`, { hasText: "Indexstatus nicht geladen" });
      await failed.waitFor();
      expect(await failed.locator("svg.k2-ill").getAttribute("data-name")).toBe("error");
      expect(await dialog.locator(`[data-k2-part="Notice"]`).count()).toBe(0);
      await failed.getByRole("button", { name: "erneut versuchen" }).click();
      await dialog.getByText("Montage", { exact: true }).waitFor();
      expect(reads).toBe(2);
      expect(writes).toBe(0);
    } finally {
      await context.close();
    }
  }, 60000);

  test("a chat is renamed in its v2 settings from its row's menu, a failed save stays with its reason", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant");
    try {
      let saves = 0;
      await page.route(`${ORIGIN}/api/ai/conversations/*/enrichment`, (route) =>
        route.fulfill({
          json: {
            status: { enrichedAt: FIXTURE_NOW, dirty: false, keywords: ["Rechnung", "Angebot", "Montage"] },
            runs: [
              {
                id: "run1",
                status: "ok",
                trigger: "auto",
                modelId: "m",
                durationMs: 1840,
                keywordsCount: 3,
                titleUpdated: false,
                error: null,
                createdAt: FIXTURE_NOW,
              },
            ],
          },
        }),
      );
      await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}`, (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        saves++;
        // An unknown code first, then a chat that is gone: the server's words are English and stay out.
        if (saves === 1) return route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } });
        if (saves === 2) return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Conversation not found" } });
        const body = route.request().postDataJSON() as { title: string };
        const chat = fixtureConversations("usual").find((each) => each.id === FIXTURE_OPEN_ID)!;
        return route.fulfill({ json: { ...chat, title: body.title } });
      });
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chat bearbeiten …" }).click();
      const dialog = page.locator('[data-k2-part="Dialog"]');
      await dialog.getByRole("heading", { name: "Chat-Einstellungen" }).waitFor();
      // The chat's menu closed as the settings opened; it does not wait open behind them.
      await page.getByRole("menu").waitFor({ state: "detached" });
      const name = dialog.getByRole("textbox", { name: "Name" });
      await dialog.getByText("Rechnung", { exact: true }).waitFor();
      await settled(page);
      await shoot(page, "1440-chat-settings");
      expect(await dialog.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
      await name.fill("Rechnung 2026-118 geprüft");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      // The notice says the failure in the page's words: alone for a code it does not know, with the reason for one it does.
      const notice = dialog.locator('[data-k2-part="Notice"]');
      await notice.getByText("Der Chat konnte nicht gespeichert werden.", { exact: false }).waitFor();
      expect((await notice.textContent())?.trim()).toBe("Der Chat konnte nicht gespeichert werden. Deine Änderungen sind noch da.");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await notice.getByText("Diesen Chat gibt es nicht mehr.", { exact: false }).waitFor();
      expect(await notice.textContent()).not.toContain("not found");
      expect(await name.inputValue()).toBe("Rechnung 2026-118 geprüft");
      await settled(page);
      await shoot(page, "1440-chat-settings-failed");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(saves).toBe(3);
      await page.getByText("Chat gespeichert").first().waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Aktionen für ") ?? false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a Project's chat is archived from its settings after a red question that names the discarded queue", async () => {
    const { context, page, errors, posted } = await open(wide, "/app/assistant?project=Prj03", { open: false });
    try {
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Buchhaltung 2026"]');
      await pane.getByRole("button", { name: "Aktionen für „Rechnung 2026-118 prüfen“" }).click();
      await page.getByRole("menuitem", { name: "Rechnung 2026-118 prüfen bearbeiten" }).click();
      const dialog = page.locator('[data-k2-part="Dialog"]');
      await dialog.getByRole("heading", { name: "Chat-Einstellungen" }).waitFor();
      await dialog.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Chat archivieren" }).click();
      // Its queue is not known here, so the question says waiting messages go, and its button is red.
      const question = page.getByRole("alertdialog");
      await question.getByText("Wartende Nachrichten werden verworfen.", { exact: false }).waitFor();
      const yes = question.getByRole("button", { name: "Chat archivieren" });
      expect(await yes.getAttribute("data-danger")).toBe("");
      await yes.click();
      await question.waitFor({ state: "detached" });
      await page.getByText("Chat archiviert").first().waitFor();
      expect(posted.filter((entry) => /^\/api\/ai\/conversations\/[^/]+\/archive$/.test(entry.path))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a chat is archived after the question and the page leaves it", async () => {
    const { context, page, errors, posted } = await open(wide, "/app/assistant");
    try {
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Archivieren …" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Chat archivieren" }).click();
      await page.waitForURL((url) => !url.search.includes("conversation="));
      expect(posted.some((entry) => entry.path === "/api/ai/conversations/Tod003/archive")).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the sidebar's search symbol opens Cloud's search with the Assistant's chats as its scope, no field of its own", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant");
    try {
      expect(await page.getByRole("searchbox").count()).toBe(0);
      await page.locator('[data-k2-part="Nav"]').getByRole("button", { name: "Alle Chats durchsuchen" }).click();
      const searches = await page.waitForFunction(
        () =>
          (window as unknown as { assistantV2Searches: unknown[] }).assistantV2Searches.length > 0 &&
          (window as unknown as { assistantV2Searches: unknown[] }).assistantV2Searches,
      );
      expect(JSON.stringify(await searches.jsonValue())).toContain('"appId":"assistant"');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the shell's menu gets the sidebar's entries, chats with their deeds", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant");
    try {
      await shoot(page, "390-chat");
      // The shell's phone menu reads what the page provides; its own rendering is the shell's and tested there.
      const items = await page.evaluate(() => {
        type Item = { label: string; href?: string; actions?: { label: string }[]; children?: Item[] };
        const state = (window as unknown as { __cloudWorkspaceNavigation?: { label: string; navigation: { items: () => Item[] } } })
          .__cloudWorkspaceNavigation;
        const flat = (list: Item[]): Item[] => list.flatMap((item) => [item, ...flat(item.children ?? [])]);
        return state ? { label: state.label, items: flat(state.navigation.items()) } : null;
      });
      expect(items?.label).toBe("Gustav");
      const chat = items?.items.find((item) => item.label === "Urlaubsplanung Dezember");
      expect(chat?.href).toBe("/app/assistant?conversation=Yes001");
      expect(chat?.actions?.map((action) => action.label)).toContain("Chat bearbeiten …");
      expect(items?.items.some((item) => item.label === "Werkstatt Angebote")).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("measure: elements on the first picture, usual and the most open chats the sidebar lists", async () => {
    for (const state of ["usual", "huge"] as const) {
      const started = performance.now();
      const { context, page, errors } = await open(wide, "/app/assistant", { state });
      try {
        const ready = Math.round(performance.now() - started);
        // The end of the bounded list: "Weitere Chats …" in the picture.
        if (state === "huge") await page.getByRole("button", { name: "Weitere Chats …" }).scrollIntoViewIfNeeded();
        await shoot(page, `1440-measure-${state}`);
        const counts = await page.evaluate(() => ({
          all: document.querySelectorAll("*").length,
          nav: document.querySelectorAll('[data-k2-part="Nav"] *').length,
          loading: document.querySelectorAll('[data-k2-part="Loading"]').length,
        }));
        console.log(`measure ${state}: ready ${ready} ms, elements ${counts.all}, in the sidebar ${counts.nav}, loading ${counts.loading}`);
        expect(counts.loading).toBe(0);
        if (state === "huge") {
          expect(await page.getByRole("button", { name: "Weitere Chats …" }).count()).toBe(1);
          // The sidebar's bound keeps the page small: its 40 chats stay under 1,200 elements.
          expect(counts.all).toBeLessThan(1_200);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  // One pane at a time on the phone, as in v1: the one in front is the detail, and the other one gives way.
  test("on the phone a stored tab stays behind the chat on the first picture, and the composer stands in view", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant", { tabs: true });
    try {
      expect(await page.locator('[data-k2-part="Pane"][aria-label="Chat"]').getAttribute("data-detail")).toBe("");
      await page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]').waitFor({ state: "hidden" });
      const composer = await page.locator(".assistant-chat-composer").boundingBox();
      expect(composer && composer.y + composer.height <= phone.height).toBe(true);
      await shoot(page, "390-chat-with-tabs");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  const openInThisChat = async (page: Page, phoneMenu = false) => {
    if (phoneMenu) {
      // The phone has no sidebar: the shell's menu holds the open chat's row with its deeds (tested in the shell); the
      // deed runs as a tap there would run it.
      const ran = await page.evaluate(async () => {
        type Item = { id: string; label: string; active?: boolean; actions?: Item[]; children?: Item[] };
        const state = (
          window as unknown as {
            __cloudWorkspaceNavigation?: { navigation: { items: () => Item[]; activate: (id: string) => Promise<void> } };
          }
        ).__cloudWorkspaceNavigation;
        const flat = (list: Item[]): Item[] => list.flatMap((item) => [item, ...flat(item.children ?? [])]);
        const open = flat(state?.navigation.items() ?? []).find((item) => item.active && item.actions?.length);
        const deed = open?.actions?.find((action) => action.label === "In diesem Chat");
        if (!state || !deed) return false;
        await state.navigation.activate(deed.id);
        return true;
      });
      expect(ran).toBe(true);
      return;
    }
    await openChatMenu(page);
    await page.getByRole("menuitem", { name: "In diesem Chat" }).click();
  };

  for (const view of [wide, phone]) {
    test(view.name + ": In diesem Chat opens one overview without another workspace", async () => {
      const { context, page, errors } = await open(view, "/app/assistant");
      try {
        await openInThisChat(page, view === phone);
        const panel = page.locator(view === wide ? ".gv-pnl" : ".gv-sheet");
        await panel.getByText("In diesem Chat", { exact: true }).first().waitFor();
        expect(await page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]').count()).toBe(0);
        await openDetail(panel, "Kontext");
        await panel
          .getByText("Secrets und Freigaben", { exact: false })
          .or(panel.getByText("Secrets", { exact: false }))
          .first()
          .waitFor({ timeout: 5000 });
        await panel.locator(".gv-end").click();
        await panel.waitFor({ state: "hidden" });
        await page.locator(".assistant-chat-composer").waitFor({ state: "visible" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("All chats retries the failed second page without losing the first", async () => {
    const { page, context } = await open(wide, "/app/assistant", { state: "huge" });
    try {
      let attempts = 0;
      await page.route("**/conversations/page?*", (route) => {
        if (new URL(route.request().url()).searchParams.get("page") === "2" && ++attempts === 1)
          return route.fulfill({ status: 503, json: { message: "offline" } });
        return route.fallback();
      });
      await page.locator('[data-k2-part="Nav"]').getByText("Weitere Chats …", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Alle Chats" });
      const retry = dialog.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await dialog.locator(".gc-r").count()).toBeGreaterThan(0);
      await retry.click();
      await until(() => attempts === 2);
      await retry.waitFor({ state: "detached" });
    } finally {
      await context.close();
    }
  }, 60000);

  test("All chats holds a thousand chats in one list: scrolling asks for the next pages, and the rendered rows stay bounded", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant", { state: "huge" });
    try {
      // A long history: the sidebar's "Weitere Chats …" opens All chats.
      await page.locator('[data-k2-part="Nav"]').getByText("Weitere Chats …", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Alle Chats" });
      await dialog.locator(".gc-r").first().waitFor();
      const pages = () => calls.filter((call) => call.includes("/conversations/page?") && call.includes("perPage=20"));
      const highest = () => Math.max(0, ...pages().map((call) => Number(/[?&]page=(\d+)/.exec(call)?.[1] ?? 0)));
      // The feed fills its window (520 px and 600 px overscan each side) by itself; every scroll to the end asks for the
      // next page of twenty, never all of them.
      for (let round = 0; round < 3; round++) {
        const next = highest() + 1;
        const loaded = page.waitForResponse(
          (response) => response.url().includes("/conversations/page") && new RegExp(`[?&]page=${next}(&|$)`).test(response.url()),
        );
        await dialog.evaluate((root) => {
          const scroller = [...root.querySelectorAll<HTMLElement>("*")].find((element) => element.scrollHeight > element.clientHeight + 4);
          scroller?.scrollTo({ top: scroller.scrollHeight });
        });
        await loaded;
      }
      expect(highest()).toBeLessThan(10);
      expect(await dialog.locator(".gc-r").count()).toBeLessThanOrEqual(45);
      await dialog.getByText("1.000 Chats", { exact: true }).waitFor();
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, narrow])
    test(`${view.name}: All chats opens as a v2 dialog, searches, and restores an archived chat`, async () => {
      const { context, page, errors, unanswered, posted } = await open(view, "/app/assistant");
      try {
        await page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Alle Chats" });
        // Ported from mockup screen 6: the views Offen · Erledigt · Archiv, the search and one filter, chats by day.
        await dialog.locator(".gc-r").first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-all-chats`);
        const views = dialog.getByRole("navigation", { name: "Welche Chats" });
        expect((await views.getByRole("button").allTextContents()).map((label) => label.replace(/\d+/g, "").trim())).toEqual([
          "Offen",
          "Erledigt",
          "Archiv",
        ]);
        expect(await views.getByRole("button", { name: /^Offen/ }).getAttribute("aria-current")).toBe("page");
        // Every view says how many chats it holds, as the mockup does.
        await views.getByRole("button", { name: /^Archiv\s*\d/ }).waitFor();
        await views.getByRole("button", { name: /^Erledigt\s*\d/ }).waitFor();
        // One list without pages: Cloud's VirtualFeed renders the rows in view, the days head their first chat, and the
        // foot says how many chats the view holds.
        expect(await dialog.locator(".gc-r").count()).toBeGreaterThan(4);
        expect(await dialog.locator(".gc-day").count()).toBeGreaterThan(0);
        expect(await dialog.getByRole("button", { name: "Weiter" }).count()).toBe(0);
        // The views stand left, 24 px apart, as before: tabs, not a stretched segment.
        const tabs = await views.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect()));
        expect(Math.round(tabs[0]!.left - (await views.evaluate((nav) => nav.getBoundingClientRect().left)))).toBe(0);
        expect([Math.round(tabs[1]!.left - tabs[0]!.right), Math.round(tabs[2]!.left - tabs[1]!.right)]).toEqual([24, 24]);
        // The search narrows the page as the server does.
        // The search and the project menu beside it stand in one control height, the platform's.
        const toolHeights = () =>
          dialog.locator(".gc-tool").evaluate((tool) => {
            const search = tool.querySelector('.gc-search [data-k2-part="Input"]')!;
            const menu = [...tool.children].find((child) => !child.classList.contains("gc-search"))!;
            const trigger = menu.matches("button") ? menu : menu.querySelector("button")!;
            const height = (control: Element) => Math.round(control.getBoundingClientRect().height);
            return [height(search), height(trigger)] as const;
          });
        const [wideSearch, wideMenu] = await toolHeights();
        expect(wideSearch).toBe(wideMenu);
        await dialog.getByRole("searchbox").fill("Rechnung");
        await waitForHistoryResults(dialog, 1);
        expect(await dialog.locator(".gc-r").first().textContent()).toContain("Rechnung 2026-118 prüfen");
        // Nothing found: the motif, the title and one sentence in the middle of the list's place.
        await dialog.getByRole("searchbox").fill("Gibt es nicht");
        const none = dialog.locator('[data-k2-part="Empty"]');
        await none.waitFor();
        expect(await none.locator("svg.k2-ill").getAttribute("data-name")).toBe("search");
        expect(await none.getByRole("heading", { level: 3 }).textContent()).toBe("Keine Treffer für „Gibt es nicht“");
        expect((await none.locator(".k2-state-text").textContent())?.trim()).toBe(
          "Du kannst die Suche leeren oder einen anderen Begriff eingeben.",
        );
        await settled(page);
        await shoot(page, `${view.name}-all-chats-none`);
        // Clearing the search from the sentence leaves the focus in the search field.
        await none.getByRole("button", { name: "die Suche leeren" }).click();
        expect(await dialog.getByRole("searchbox").evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await dialog.getByRole("searchbox").inputValue()).toBe("");
        // Archived chats are restored from their row.
        // Clearing is debounced; the feed may already have loaded more than one page when it completes.
        await waitForHistoryResults(dialog, fixtureConversations("usual").length);
        const archive = views.getByRole("button", { name: /^Archiv/ });
        await archive.click();
        await views
          .locator('button[aria-current="page"]')
          .filter({ hasText: /^Archiv/ })
          .waitFor();
        await dialog.getByRole("button", { name: "Chat wiederherstellen" }).first().waitFor({ state: "attached" });
        await settled(page);
        await shoot(page, `${view.name}-all-chats-archived`);
        await dialog.getByRole("button", { name: "Chat wiederherstellen" }).first().click();
        await until(() => posted.some((entry) => entry.path.endsWith("/restore")));
        expect(posted.some((entry) => entry.path.endsWith("/restore"))).toBe(true);
        // Below 1024 px v2's fields grow to the finger's height; the search grows with them (no height of its own), and
        // the project menu, stacked under it on the phone, keeps the platform's button height.
        await page.setViewportSize({ width: 390, height: 844 });
        await settled(page);
        const [phoneSearch, phoneMenu] = await toolHeights();
        expect(phoneSearch).toBeGreaterThan(wideSearch);
        expect(phoneSearch).toBeGreaterThanOrEqual(phoneMenu);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the learning history keeps the source chat and keyboard focus while inspecting changes`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant?prefs=personalization");
      try {
        const run = {
          id: "learn-1",
          conversationId: FIXTURE_OPEN_ID,
          conversationTitle: "Angebot Küche",
          kind: "turn",
          status: "ok",
          modelId: "test-model",
          durationMs: 980,
          addedCount: 0,
          updatedCount: 1,
          mergedCount: 0,
          retiredCount: 0,
          inputTokens: 100,
          outputTokens: 20,
          accountedTokens: 120,
          changes: [{ action: "updated", kind: "preference", content: "Antworten als Liste", previousContent: "Antworten als Absatz" }],
          error: null,
          createdAt: FIXTURE_NOW,
        };
        await page.route("**/api/ai/memory-learning-runs?*", (route) =>
          route.fulfill({
            json: {
              runs: [run, { ...run, id: "learn-2", conversationId: null, conversationTitle: "Gelöschter Chat" }],
              total: 2,
              perPage: 20,
              nextCursor: null,
            },
          }),
        );
        const openHistory = page.getByRole("button", { name: "Lernaktivität", exact: true });
        await openHistory.click();
        const dialog = page.getByRole("dialog", { name: "Lernaktivität der Personalisierung" });
        const events = dialog.locator('[data-k2-part="Digest.Entry"]');
        const link = events.first().getByRole("link", { name: run.conversationTitle });
        await link.waitFor();
        expect(new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("conversation")).toBe(run.conversationId);
        expect(await events.last().getByRole("link").count()).toBe(0);
        const toggle = events.first().getByRole("button", { name: /Angebot Küche/ });
        await toggle.press("Enter");
        const changed = dialog.getByText("Antworten als Liste", { exact: true });
        await changed.waitFor();
        expect(await events.first().textContent()).toContain("Vorheriger Wert: Antworten als Absatz");
        expect(await toggle.evaluate((button) => document.activeElement === button)).toBe(true);
        expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await page.keyboard.press("Space");
        await changed.waitFor({ state: "detached" });
        expect(await toggle.getAttribute("aria-expanded")).toBe("false");
        expect(await toggle.evaluate((button) => document.activeElement === button)).toBe(true);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        expect(await openHistory.evaluate((button) => document.activeElement === button)).toBe(true);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, narrow])
    test(`${view.name}: Personalize opens Gustav's settings as a page whose tabs live in the address`, async () => {
      const { context, page, errors, unanswered, posted } = await open(view, "/app/assistant");
      try {
        await page.locator('[data-k2-part="Nav"]').getByText("Personalisieren", { exact: true }).click();
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Personalisieren"]');
        // Ported from mockup screen 4: the object head names the page; its tabs are links in the address.
        await pane.getByRole("heading", { level: 1, name: "Gustav-Einstellungen" }).waitFor();
        await until(() => page.url().includes("?prefs=personalization"));
        expect(new URL(page.url()).search).toBe("?prefs=personalization");
        await settled(page);
        await shoot(page, `${view.name}-prefs`);
        // The history button sits directly to the left of the second switch.
        await pane.getByRole("link", { name: "Skills 4" }).waitFor();
        expect(await pane.getByRole("searchbox", { name: "Erinnerungen durchsuchen" }).count()).toBe(0);
        const activity = pane.getByRole("button", { name: "Lernaktivität" });
        await activity.waitFor();
        await settled(page);
        const switches = await pane
          .locator('[data-k2-part="Check"][data-switch]')
          .evaluateAll((marks) => marks.map((mark) => mark.getBoundingClientRect().right));
        expect(switches).toHaveLength(2);
        expect(switches[0]).toBeCloseTo(switches[1]!, 0);
        const gap = await activity.evaluate((button) => {
          const toggle = button.closest("li")!.querySelector('[data-k2-part="Check"]')!.getBoundingClientRect();
          return toggle.left - button.getBoundingClientRect().right;
        });
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(16);
        // Mockup screen 4 leads with "Über dich": a changed name brings Cloud's bar, and Speichern sends the field alone.
        const callName = pane.getByRole("textbox", { name: "So nennt dich Gustav" });
        expect(await callName.inputValue()).toBe("Mira");
        await callName.fill("Mira Solberg");
        await pane.locator('[data-k2-part="UnsavedBar"]').getByRole("button", { name: "Speichern" }).click();
        await until(() => posted.some((entry) => entry.path === "/api/ai/prefs"));
        expect(posted.find((entry) => entry.path === "/api/ai/prefs")?.body).toEqual({
          about: { name: "Mira Solberg" },
        });
        await pane.locator('[data-k2-part="UnsavedBar"]').waitFor({ state: "detached" });
        // v2's Select shows the chosen style in its button.
        expect(await pane.getByRole("combobox", { name: "So soll Gustav antworten" }).textContent()).toContain("Kurz und direkt");
        // Personalization's switches save with Cloud's bar: a change brings it, Verwerfen takes it back.
        const use = pane.getByRole("switch", { name: "In Gustav-Chats verwenden" });
        expect(await use.isChecked()).toBe(true);
        await pane
          .locator('[data-k2-part="Check"]')
          .filter({ has: page.getByRole("switch", { name: "In Gustav-Chats verwenden" }) })
          .click();
        const bar = pane.locator('[data-k2-part="UnsavedBar"]');
        await bar.waitFor();
        await shoot(page, `${view.name}-prefs-unsaved`);
        await pane.getByRole("link", { name: "Chat" }).click();
        await pane.getByRole("switch", { name: "Nächste Nachricht vorschlagen" }).waitFor();
        await bar.waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        await pane.getByRole("link", { name: "Personalisierung" }).click();
        expect(await use.isChecked()).toBe(false);
        await bar.getByRole("button", { name: "Verwerfen" }).click();
        await bar.waitFor({ state: "detached" });
        expect(await use.isChecked()).toBe(true);
        await pane.getByRole("link", { name: "Chat" }).click();
        await until(() => page.url().includes("?prefs=chat"));
        expect(new URL(page.url()).search).toBe("?prefs=chat");
        await pane.getByRole("switch", { name: "Nächste Nachricht vorschlagen" }).waitFor();
        // Every tab draws its parts on the page, none of them only a dialog could hold.
        for (const tab of ["Skills", "System-Prompt", "Freigaben", "API-Zugang", "Personalisierung"]) {
          await pane.getByRole("link", { name: tab }).click();
          await settled(page);
          await shoot(page, `${view.name}-prefs-${tab.toLowerCase()}`);
          if (tab === "System-Prompt") {
            const prompt = pane.locator(".gs-pre");
            await prompt.waitFor();
            const sizes = await prompt.evaluate((element) => {
              const area = element.closest(".gp-body--settings")!;
              return {
                fullText: element.scrollHeight <= element.clientHeight + 1,
                reachesBottom: element.getBoundingClientRect().bottom >= area.getBoundingClientRect().bottom,
                scrolls: area.scrollHeight > area.clientHeight,
              };
            });
            expect(sizes).toEqual({ fullText: true, reachesBottom: true, scrolls: true });
          }
          expect(await pane.textContent()).not.toContain("[object Object]");
        }
        await pane.getByRole("link", { name: "Chat" }).click();
        await until(() => page.url().includes("?prefs=chat"));
        await pane.getByRole("link", { name: "Personalisierung" }).click();
        await until(() => page.url().includes("?prefs=personalization"));
        // Back returns to the tab before.
        await page.goBack();
        await until(() => page.url().includes("?prefs=chat"));
        expect(new URL(page.url()).search).toBe("?prefs=chat");
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("phone: Gustav's settings and a Project's settings keep the v2 rules: one column, the words above the fields", async () => {
    for (const [name, address, heading] of [
      ["prefs", "/app/assistant?prefs=personalization", "Gustav-Einstellungen"],
      ["project-settings", "/app/assistant?project=Prj03&settings=1", "Buchhaltung 2026"],
    ] as const) {
      const { context, page, errors, unanswered } = await open(phone, address, { open: false });
      try {
        await page.getByRole("heading", { level: 1, name: heading }).waitFor();
        await settled(page);
        await shoot(page, `390-${name}`);
        if (name === "project-settings") {
          await page.locator('[data-k2-part="Select"]').first().scrollIntoViewIfNeeded();
          await shoot(page, "390-project-settings-model");
        }
        // One column on the phone: a section's words stand above its fields, never beside them.
        const columns = await page
          .locator(".gs-sec")
          .first()
          .evaluate((section) => getComputedStyle(section).gridTemplateColumns.split(" ").length);
        expect(columns).toBe(1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: older memories load at the list's end, only the rows in view are drawn, and a failed page keeps them and offers a retry`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { open: false });
      try {
        const offsets: number[] = [];
        let fail = true;
        await page.route("**/api/ai/memories?*", (route) => {
          const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
          offsets.push(offset);
          if (offset === 50 && fail) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
          return route.fulfill({
            json: Array.from({ length: offset === 0 ? 50 : 5 }, (_, index) => ({
              id: `mem-${offset + index + 1}`,
              shortId: `mem${offset + index + 1}`,
              userId: "user-mira",
              kind: "fact",
              content: `Merksatz ${offset + index + 1}`,
              priority: "normal",
              source: "user",
              sourceConversationId: null,
              sourceMessageId: null,
              resourceRef: null,
              createdAt: FIXTURE_NOW,
              updatedAt: FIXTURE_NOW,
            })),
          });
        });
        await page.goto(new URL("/app/assistant?prefs=personalization", page.url()).href);
        const list = page.locator(".gs-memories");
        await list.getByText("Merksatz 1", { exact: true }).waitFor();
        await settled(page);
        const shape = await list.evaluate((element) => {
          const items = [...element.querySelectorAll<HTMLElement>(".k2-virtual-item")];
          return {
            // More pages follow, so no number stands as the total.
            total: items[0]!.getAttribute("aria-setsize"),
            drawn: items.length,
            slots: [...new Set(items.map((item) => Math.round(item.getBoundingClientRect().height)))].length,
            filled: items.every((item) => {
              const row = item.querySelector(".gs-r")!.getBoundingClientRect();
              return Math.abs(row.height - item.getBoundingClientRect().height) <= 1;
            }),
          };
        });
        // Adding a memory stands above the list, whose end is pages away.
        const add = (await page.getByRole("button", { name: "Erinnerung hinzufügen" }).boundingBox())!;
        expect(add.y + add.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
        await shoot(page, `${view.name}-prefs-memories`);
        expect(shape.total).toBe("-1");
        expect(shape.drawn).toBeLessThan(50);
        expect(shape.slots).toBe(1);
        expect(shape.filled).toBe(true);
        // The next page is read before the end; it fails, the list keeps its rows and says so at its end.
        const failed = list.locator('.k2-virtual-end [data-k2-part="Failed"]');
        const readTo = async (seen: () => Promise<number>) => {
          for (let step = 0; step < 40 && (await seen()) === 0; step++) {
            await list.evaluate((element) => {
              const items = element.querySelectorAll("[data-virtual-index]");
              (element.querySelector(".k2-virtual-end") ?? items[items.length - 1])?.scrollIntoView({ block: "end" });
            });
            await settled(page);
          }
        };
        await readTo(() => failed.count());
        await failed.waitFor();
        expect(await visibleCount(list.getByText("Merksatz 50", { exact: true }))).toBe(1);
        expect(await page.locator('[data-k2-part="Pane"] [data-k2-part="Notice"]').count()).toBe(0);
        fail = false;
        await failed.getByRole("button").click();
        await readTo(() => list.getByText("Merksatz 55", { exact: true }).count());
        expect(await visibleCount(list.getByText("Merksatz 55", { exact: true }))).toBe(1);
        expect(offsets).toEqual([0, 50, 50]);
        // No button grows the list.
        expect(await page.getByRole("button", { name: "Mehr anzeigen" }).count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: in dark, Gustav's settings keep the platform's colours for their switches and marks`, async () => {
      for (const [name, address, heading] of [
        ["prefs", "/app/assistant?prefs=personalization", "Gustav-Einstellungen"],
        ["project-settings", "/app/assistant?project=Prj03&settings=1", "Buchhaltung 2026"],
      ] as const) {
        const { context, page, errors, unanswered } = await open(view, address, { open: false, theme: "dark" });
        try {
          await page.getByRole("heading", { level: 1, name: heading }).waitFor();
          await settled(page);
          await shoot(page, `${view.name}-${name}-dark`);
          const seen = await page.evaluate(() => {
            const roots = [...document.querySelectorAll<HTMLElement>(".gs")];
            // the platform's blue where the settings stand, read outside any settings root
            const probe = document.createElement("i");
            probe.style.background = "var(--k2-blue)";
            roots[0]?.parentElement?.append(probe);
            const platform = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return {
              // no settings root re-points the platform's blue (the colour of every other mark and focus ring)
              blue: roots.every(
                (root) =>
                  getComputedStyle(root).getPropertyValue("--k2-blue") ===
                  getComputedStyle(root.parentElement!).getPropertyValue("--k2-blue"),
              ),
              platform,
              fills: [...document.querySelectorAll<HTMLElement>(".gs .k2-switch[data-checked]")].map(
                (mark) => getComputedStyle(mark).backgroundColor,
              ),
            };
          });
          expect(seen.blue).toBe(true);
          // the memories' switch is on, and filled as every v2 switch is
          if (name === "prefs") expect(seen.fills.length).toBeGreaterThan(0);
          expect(seen.fills.every((fill) => fill === seen.platform)).toBe(true);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 60_000);
  test("changing project views respects dirty settings and New chat focuses the mounted field", async () => {
    const { page, context } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const field = page.getByRole("textbox", { name: "Name", exact: true });
      await field.fill("Entwurf");
      for (const name of [/^Chats/, /^Kontext/, /^Neuer Chat/]) {
        await page.locator(".gp-tabs").getByRole("button", { name }).click();
        await page
          .getByRole("dialog", { name: "Ungespeicherte Änderungen" })
          .getByRole("button", { name: "Abbrechen", exact: true })
          .click();
        expect(await field.inputValue()).toBe("Entwurf");
        await page.waitForFunction(() => document.activeElement?.tagName === "INPUT");
        expect(page.url()).toContain("settings=1");
      }
      await page.locator(".gp-tabs").getByRole("button", { name: "Neuer Chat" }).click();
      await page.getByRole("dialog", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Verwerfen", exact: true }).click();
      await page.waitForFunction(() => Boolean(document.activeElement?.closest(".gp-composer")));
      expect(new URL(page.url()).search).toBe("?project=Prj03");
    } finally {
      await context.close();
    }
  }, 60000);
  test("phone Back commits the opened project address", async () => {
    const { page, context } = await open(phone, "/app/assistant?conversation=" + FIXTURE_OPEN_ID, { results: true });
    try {
      await page.locator('[data-k2-part="Back"]').getByRole("link", { name: "Buchhaltung 2026" }).click();
      await page.locator(".gp-chats").waitFor();
      expect(new URL(page.url()).search).toBe("?project=Prj03");
      await page.reload();
      await page.locator(".gp-chats").waitFor();
    } finally {
      await context.close();
    }
  }, 60000);

  test("a Project's settings open as a page from its head, save, and return to the Project", async () => {
    const { context, page, errors, unanswered, posted } = await open(wide, "/app/assistant?project=Prj03", { open: false });
    try {
      await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      const name = pane.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      expect(new URL(page.url()).search).toBe("?project=Prj03&settings=1");
      expect(await name.inputValue()).toBe("Buchhaltung 2026");
      await settled(page);
      await shoot(page, "1440-project-settings");
      // The default model is v2's Select, as wide as the name above it: one field width on the page.
      const width = (locator: Locator) => locator.evaluate((element) => Math.round(element.getBoundingClientRect().width));
      expect(await width(pane.locator('[data-k2-part="Select"]'))).toBe(await width(pane.locator('[data-k2-part="Input"]').first()));
      expect(await layoutProblems(page)).toEqual([]);
      await name.fill("Buchhaltung 2027");
      await pane.getByRole("button", { name: "Speichern" }).click();
      await until(() => posted.some((entry) => entry.path === "/api/ai/projects/Prj03"));
      expect(posted.find((entry) => entry.path === "/api/ai/projects/Prj03")?.body).toMatchObject({ name: "Buchhaltung 2027" });
      await until(() => !page.url().includes("settings=1"));
      expect(new URL(page.url()).search).toBe("?project=Prj03");
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("from one Project's settings page another Project opens as itself, and its settings read its own access", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const settings = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      await settings.getByRole("textbox", { name: "Name" }).waitFor();
      // The server's seed served this page: no read of its access.
      expect(calls.filter((call) => call.startsWith("GET /api/ai/projects/Prj03/access"))).toEqual([]);
      await page.locator('[data-k2-part="Nav"]').getByRole("link", { name: "Werkstatt Angebote" }).click();
      await until(() => new URL(page.url()).search === "?project=Prj01");
      await page.getByRole("button", { name: "Einstellungen", exact: true }).waitFor();
      expect(await settings.count()).toBe(0);
      await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
      expect(await settings.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt Angebote");
      await until(() => calls.some((call) => call.startsWith("GET /api/ai/projects/Prj01/access")));
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Back from another Project to a Project's settings shows only that Project's settings, and reads no other access", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant?project=Prj03&settings=1", { open: false });
    try {
      const settings = page.locator('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"]');
      const name = settings.getByRole("textbox", { name: "Name" });
      await name.waitFor();
      await page.locator('[data-k2-part="Nav"]').getByRole("link", { name: "Werkstatt Angebote" }).click();
      await until(() => new URL(page.url()).search === "?project=Prj01");
      await page.getByRole("button", { name: "Einstellungen", exact: true }).waitFor();
      // Every name the settings page shows on its way back, picture by picture.
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { assistantV2SettingsNames: string[] }).assistantV2SettingsNames = seen;
        const look = () => {
          const field = document.querySelector<HTMLInputElement>('[data-k2-part="Pane"][aria-label="Projekt-Einstellungen"] input');
          if (field) seen.push(field.value);
          requestAnimationFrame(look);
        };
        look();
      });
      await page.goBack();
      await until(() => new URL(page.url()).search === "?project=Prj03&settings=1");
      await name.waitFor();
      expect(await name.inputValue()).toBe("Buchhaltung 2026");
      await settled(page);
      const seen = await page.evaluate(() => (window as unknown as { assistantV2SettingsNames: string[] }).assistantV2SettingsNames);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((value) => value !== "Buchhaltung 2026")).toEqual([]);
      expect(calls.filter((call) => call.startsWith("GET /api/ai/projects/Prj01/access"))).toEqual([]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("chats at places that could not be listed keep their folder with a failure line, and Try again lists them", async () => {
    const { context, page, errors, unanswered, calls, recoverPlaces } = await open(wide, "/app/assistant", { placesFailed: true });
    try {
      const sidebar = page.locator('[data-k2-workspace] [data-k2-part="Nav"]');
      await sidebar.getByRole("button", { name: /An Orten/ }).click();
      const failed = sidebar.getByRole("button", { name: "Chats an Orten konnten nicht geladen werden." });
      await failed.waitFor();
      recoverPlaces();
      const reads = calls.filter((call) => call.startsWith("GET /api/assistant/workspace/sidebar")).length;
      await failed.click();
      await until(() => calls.filter((call) => call.startsWith("GET /api/assistant/workspace/sidebar")).length > reads);
      await sidebar.getByText(FIXTURE_PLACE_CHATS[0]!.title).waitFor();
      expect(await failed.count()).toBe(0);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a person with only archived chats keeps All chats in the sidebar; a person without any chat does not get it", async () => {
    for (const archived of [true, false]) {
      const { context, page, errors } = await open(wide, "/app/assistant", { state: "empty", archived });
      try {
        const entry = page.locator('[data-k2-part="Nav"]').getByText("Alle Chats", { exact: true });
        expect(await entry.count()).toBe(archived ? 1 : 0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});
