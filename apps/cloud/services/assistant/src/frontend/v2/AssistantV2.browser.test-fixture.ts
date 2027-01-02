import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AiStoredMessage } from "@k2b/cloud/ai";
import type { AiInvalidation } from "@k2b/cloud/ai/live-events";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { type CodePageFixtureState, codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import { sourceTabFixture } from "@k2b/cloud/ssr/code-page/source-tab.fixture";
import { codeRunsFixture, codeRunsPage, type RunsFixtureVariant } from "@k2b/cloud/ssr/code-page/v2/runs.fixture";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { myAppsFixture } from "../code-overview.fixture";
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

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../../packages/cloud");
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
export const ORIGIN = "https://cloud.example.test";
const plum = "#8e1b6f";

type View = { name: string; width: number; height: number; touch: boolean };
export const wide: View = { name: "1440", width: 1440, height: 900, touch: false };
export const narrow: View = { name: "1024", width: 1024, height: 768, touch: false };
export const phone: View = { name: "390", width: 390, height: 844, touch: true };
export const large: View = { name: "1920", width: 1920, height: 1080, touch: false };
/** The side panel beside an app: its page is a document of the panel's own width. */
export const panelViews: View[] = [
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
export const FIXTURE_DRAFT_TEXT = [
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

export const contextOf = (chatId: string, results = false, alarms = false) => ({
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
  /** The open chat's messages, in place of the usual two questions. */
  messages?: AiStoredMessage[];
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
  /** The page as the server draws it, with the code the build splits (`AssistantV2.served.test-fixture.ts`). */
  served?: ServedPage;
  /** The language of the page and its browser; German by default. */
  locale?: "de" | "en";
  /** The page carries the marks of Cloud's shell. Only then does Back ask before open input is lost, as on the real page. */
  shell?: boolean;
  /** Gustav's last answer was interrupted. */
  interrupted?: boolean;
  /** The queued messages in place of the scene's own. */
  queue?: readonly unknown[];
};
export type ServedPage = {
  document: (props: ReturnType<typeof propsOf>, url: URL, head: { theme: string; colors: string }) => Promise<string>;
  /** Answers a request for the page's code. */
  code: (route: Route, path: string) => Promise<void>;
};

/** The chat's messages; with `interrupted`, the last answer was interrupted and its first words are kept. */
const messagesOf = (scene: Scene) =>
  scene.interrupted
    ? FIXTURE_MESSAGES.map((entry, index) =>
        index < FIXTURE_MESSAGES.length - 1
          ? entry
          : {
              ...entry,
              message: { role: "assistant" as const, content: [{ type: "text" as const, text: "Gern, hier ist der Entwurf:" }] },
              stopReason: null,
              loopDoneReason: "error" as const,
              meta: { ...entry.meta, turnError: { code: "interrupted" as const } },
            },
      )
    : (scene.messages ?? FIXTURE_MESSAGES);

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
export const FIXTURE_QUEUE = [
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
export const FIXTURE_SKILLS = ["angebote-pruefen", "rechnung-ablegen", "wochenplan", "lieferanten-rueckfrage"].map((name, index) => ({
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
                : messagesOf(scene)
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
        ? { prefs: PREFS, access: { baseUrl: `${ORIGIN}/api/ai/openai/v1`, classes: PEOPLE_MODELS.classes, options: MODELS } }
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
  const stylesheets = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const outputs = await Promise.all(
    stylesheets.map(async (path) => {
      const output = await Bun.build({ entrypoints: [path], plugins: [tailwind] });
      if (!output.success) throw new AggregateError(output.logs, `Could not compile ${path}.`);
      return output.outputs[0]!.text();
    }),
  );
  const fonts = ["onest.css", "tabler.css"]
    .map((file) =>
      readFileSync(resolve(ui, "dist", file), "utf8").replace(/url\((["']?)(?:\.\/)?(?!["']?(?:data:|https?:))/g, "url($1/ui/"),
    )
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
export const waitForHistoryResults = async (dialog: Locator, total: number) => {
  await dialog.getByText(total === 1 ? "1 Chat" : `${total.toLocaleString("de")} Chats`, { exact: true }).waitFor();
  await dialog.getByRole("feed", { name: "Alle Chats" }).and(dialog.locator('[aria-busy="false"]')).waitFor();
};

export const open = async (view: View, address: string, scene: Scene = {}) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: scene.theme ?? "light",
    locale: scene.locale ?? "de",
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
      const harness = { locale: scene.locale ?? "de", props: propsOf(scene, url) };
      const colors = [appAccentStyle(plum), appV2InkStyle(plum)].filter(Boolean).join(";");
      const shell = scene.shell ? ` data-nav-shell="assistant" data-nav-scope="/app/assistant" data-nav-transition="none"` : "";
      if (scene.served)
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: await scene.served.document(harness.props, url, { theme: scene.theme ?? "light", colors }),
        });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${scene.locale ?? "de"}" class="${scene.theme ?? "light"}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
          `<body class="k2b-ui app-accent-scope" data-k2b-primary="ai"${shell} style="margin:0;${colors}"><div id="root"${scene.shell ? " data-nav-root" : ""}></div>` +
          `<script>window.assistantV2Harness = ${JSON.stringify(harness).replace(/</g, "\\u003c")};</script>` +
          `<script type="module" src="/harness.js"></script></body></html>`,
      });
    }
    const pdfAsset = /^\/pdf-viewer-(engine|worker)(?:-[a-zA-Z0-9]+)?\.js$/.exec(url.pathname);
    if (pdfAsset) return route.fulfill({ path: resolve(ui, `dist/browser/content/pdf-viewer-${pdfAsset[1]}.js`) });
    if (scene.served && url.pathname.startsWith("/_ssr/")) return scene.served.code(route, url.pathname);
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
    // The AI gateway is on, so the settings show its tab. No service account is in it, and the person has none.
    if (url.pathname === "/api/ai/status" && method === "GET")
      return route.fulfill({ json: { ...PEOPLE_MODELS, openaiApi: { enabled: true } } });
    if (url.pathname === "/api/ai/gateway/access" && method === "GET") return route.fulfill({ json: { access: [] } });
    if (url.pathname === "/api/accounts/entities" && url.searchParams.get("service_account_owner") === "me")
      return route.fulfill({ json: { items: [], pagination: { total: 0 } } });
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
      if (suffix === "/queue") return route.fulfill({ json: scene.queue ?? (scene.busy ? FIXTURE_QUEUE : []) });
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
      if (/^\/messages\/\w+\/retry$/.test(suffix) && method === "POST")
        return route.fulfill({ status: 201, json: { turn: { id: "turn9", status: "completed" }, message: FIXTURE_MESSAGES[0] } });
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
              ...(scene.chapters ? chaptersOf(scene.chapters).messages : messagesOf(scene)).map((entry) => ({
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
  if (scene.served) {
    // The live channel opens and stays quiet; a test decides what of the page it waits for.
    await page.routeWebSocket(/.*/, () => {});
    await page.goto(`${ORIGIN}${address}`, { waitUntil: "commit" });
  } else {
    await page.goto(`${ORIGIN}${address}`);
    await page.waitForSelector('body[data-ready="true"]');
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
  }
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
export const openDetail = async (panel: Locator, name: string) => {
  await panel.getByRole("button", { name: "Inhalte dieses Chats", exact: true }).click();
  await panel.page().getByRole("menuitem", { name, exact: true }).click();
  await panel.locator('.k2-tab[aria-current="page"]', { hasText: name }).waitFor();
  expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat", name]);
};
export const tab = (panel: Locator, name: string) => panel.locator(".k2-tab", { hasText: new RegExp(`^${name}\\d*$`) });

/** The rules of v2 on the resting page: no outline problem and no layout finding outside the chat's own drawing. */
export const layoutProblems = async (page: Page): Promise<string[]> => {
  await page.mouse.move(0, 0);
  const outline = await describeV2Page(page, "[data-k2-workspace]");
  const layout = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: "[data-k2-canvas]" });
  return [...(outline.includes("Problems (") ? [outline] : []), ...layout.problems];
};

/** Waits for something the test's routes saw; the test's own timeout bounds it. */
export const until = async (seen: () => boolean) => {
  while (!seen()) await Bun.sleep(100);
};

/** Opens the open chat's "…" in the sidebar: its row's menu, which holds the chat's deeds now that no head does. */
export const openChatMenu = async (page: Page) => {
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
export const visibleSearchControls = (page: Page) =>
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
export const expectGustavButton = async (target: Locator) => {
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
export const codeFonts = (pane: Locator) =>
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
export const scrollListToEnd = (row: Element) => {
  let at = row.parentElement;
  while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
  const scroller = at ?? document.scrollingElement ?? document.documentElement;
  scroller.scrollTo({ top: scroller.scrollHeight });
};

export const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  // A font that a part uses first (Plex Mono in code) swaps in after the first paint; the picture waits for it.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
