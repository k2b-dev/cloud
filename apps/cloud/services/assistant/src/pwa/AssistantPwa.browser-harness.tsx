import type { AiConversation, AiConversationDraft, AiOpenQuestion, AiQueuedMessage, AiStoredMessage, AiTurnBlock } from "@k2b/cloud/ai";
import type { AiPeopleModels } from "@k2b/cloud/shared";
import { ButtonLink, LocaleProvider, MobileShell, Placeholder, TabBar, type TabBarItem } from "@k2b/ui";
import { render } from "solid-js/web";
import { installTestMicrophone, withoutText } from "../frontend/recording.browser-fixture";
import AssistantPwa, { type AssistantPwaProps } from "./AssistantPwa.island";
import { type PwaAddress, pwaAddress } from "./paths";

/**
 * Test fixture, not product code: the Assistant part in the Cloud app's frame as `PwaLayout` composes it, with
 * invented data and the network replaced. `?screen=` picks the state; `window.harness` lets a test change the
 * network's answers. Every person, chat and file here is made up.
 */
const params = new URLSearchParams(location.search);
const screen = params.get("screen") ?? "start";
const has = (...names: string[]) => names.includes(screen);
type ToolBlock = Extract<AiTurnBlock, { kind: "tool" }>;

const NOW = "2026-11-04T09:41:00.000Z";
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

// ---------------------------------------------------------------- data (invented)
const chat = (id: string, title: string, minutes: number, extra: Partial<AiConversation> = {}): AiConversation => ({
  id,
  shortId: id,
  title,
  titleSource: "user",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: ago(minutes),
  archivedAt: null,
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  createdAt: ago(minutes + 30),
  updatedAt: ago(minutes),
  ...extra,
});
const CHATS: AiConversation[] = [
  chat("weber", "Angebot Polsterei Weber", 1, {
    runStatus: "running",
    activity: { completed: 2, total: 4, step: "Ich stelle das Angebot aus den Mails und dem Stoffmuster zusammen …", tool: null },
  }),
  chat("retro", "Retro am Freitag absagen", 12, { runStatus: "needs_attention" }),
  chat("urlaub", "Urlaubsplan Dezember", 70, {
    unreadCompletion: true,
    description: "Drei Wochen sind doppelt belegt. Ich habe sie markiert.",
  }),
  chat("rechnung", "Rechnung 2026-118 prüfen", 190, { runStatus: "failed", runError: "Die Datei ließ sich nicht lesen." }),
  chat("lieferanten", "Lieferanten für Leinen", 60 * 26, {
    pinnedAt: ago(60 * 48),
    description: "Hier sind fünf Anbieter mit Mindestmenge und Lieferzeit.",
  }),
  // Started in a Project, which no screen shows any more.
  chat("messe", "Messe Köln: Standplan", 60 * 50, { description: "Der Plan passt auf 24 m² mit zwei Sitzinseln." }),
  chat("pflege", "Pflegehinweise für Samt", 60 * 74, { description: "Kurz gesagt: nur trocken bürsten, nie reiben." }),
];

const OLDER: AiConversation[] = [
  chat("kalk", "Kalkulation Eckbank", 60 * 24 * 9, { description: "Material 412 €, Arbeit 9 Stunden." }),
  chat("azubi", "Einarbeitung neue Auszubildende", 60 * 24 * 12, { description: "Plan für die ersten zwei Wochen." }),
  chat("website", "Texte für die Website", 60 * 24 * 20, { description: "Drei Varianten für die Startseite." }),
];
const ALL = [...CHATS, ...OLDER];
const search = (query: string) =>
  ALL.filter((entry) => `${entry.title} ${entry.description}`.toLocaleLowerCase("de").includes(query.toLocaleLowerCase("de")));

declare global {
  interface Window {
    assistantPwaQuestion: ToolBlock;
  }
}
const retroQuestion = window.assistantPwaQuestion;
const retroUser = "Die Retro am Freitag fällt aus, nimm sie raus.";
const retroAssistant = "Die Retro steht einmal im Kalender, nicht als Serie.";
const question: AiOpenQuestion = {
  id: "req-del",
  kind: "approval",
  conversationId: "retro",
  conversationTitle: "Retro am Freitag absagen",
  anchor: retroQuestion.id,
  short: "Termin Retro am 17.10. löschen",
  app: { name: "Spaces", icon: "ti ti-layout-kanban", accent: "#4d7c0f" },
  createdAt: ago(12),
};

const mark = (text: string, color: string) => ({ kind: "mark" as const, text, color });
const models: AiPeopleModels = {
  status: "ok",
  selection: null,
  effectiveDefault: { class: "balanced" },
  classes: [
    { class: "fast", variantId: "small" },
    { class: "balanced", variantId: "oss" },
  ],
  options: [
    { id: "small", label: "Mistral Small", description: "Kurze Antworten, schnell", icon: mark("CO", "#0f766e"), classes: ["fast"] },
    {
      id: "oss",
      label: "GPT-OSS",
      variantLabel: "Ausgewogen",
      description: "Für die meisten Aufgaben",
      icon: mark("CO", "#0f766e"),
      classes: ["balanced"],
    },
  ],
};

const stored = (conversationId: string, seq: number, message: AiStoredMessage["message"], loopId = "turn-1"): AiStoredMessage => ({
  id: `${conversationId}-m${seq}`,
  shortId: `${conversationId}-m${seq}`,
  conversationId,
  seq,
  kind: "message",
  message,
  loopId,
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: message.role === "assistant" ? "stop" : null,
  compactedAt: null,
  meta: null,
  createdAt: ago(60),
});
const capability = (appId: string, appName: string, appIcon: string, appAccent: string, title: string) => ({
  kind: "capability" as const,
  appId,
  appName,
  appIcon,
  appAccent,
  title,
  capabilityKind: "query" as const,
});
const tool = (
  id: string,
  name: string,
  presentation: ReturnType<typeof capability>,
  status: ToolBlock["status"],
  extra: Partial<ToolBlock> = {},
): ToolBlock => ({
  id: `tool-${id}`,
  kind: "tool",
  callId: id,
  name,
  args: {},
  status,
  presentation,
  ...(status === "completed" || status === "failed" ? { at: ago(1) } : {}),
  ...extra,
});
const MAIL = capability("mail", "Mail", "ti ti-mail", "#0f766e", "Mails suchen");
const FILES = capability("files", "Dateien", "ti ti-folder", "#1d4ed8", "Datei lesen");
const SPACES = capability("spaces", "Spaces", "ti ti-layout-kanban", "#4d7c0f", "Aufgaben lesen");
const text = (id: string, value: string): AiTurnBlock => ({ id, kind: "text", text: value });
const LONG_TEXT =
  "Kurz gesagt: Samt nur trocken pflegen und nie reiben.\n\n" +
  "1. **Staub** bürstest du einmal pro Woche mit einer weichen Bürste in Strichrichtung ab.\n" +
  "2. **Flecken** tupfst du sofort mit einem trockenen, hellen Tuch ab. Nicht reiben, sonst bricht der Flor.\n" +
  "3. **Druckstellen** verschwinden, wenn du sie mit Dampf aus 10 cm Abstand anhebst und danach gegen den Strich bürstest.\n" +
  "4. **Wasser** vermeidest du ganz. Ein feuchter Fleck lässt einen Rand.\n" +
  "5. **Sonne** bleicht Samt aus. Stell die Stühle nicht direkt ans Fenster.\n\n" +
  "Für die Kundschaft kann ich daraus eine kurze Karte zum Ausdrucken machen. Sie passt auf A6 und liegt dann jedem Auftrag bei.";
const STAND_TEXT =
  "Diese Dinge packst du ein:\n\n" +
  "1. **Stoffmuster** in allen Farben, nach Farbton sortiert\n" +
  "2. **Werkzeug** für kleine Reparaturen am Aufbau\n" +
  "3. **Preisliste** und Visitenkarten\n" +
  "4. **Bürste und Tuch**, damit die Bezüge am zweiten Tag noch gut aussehen\n" +
  "5. **Verlängerungskabel** und zwei Lampen\n\n" +
  "Die Sitzinseln kommen getrennt mit der Spedition.";
const STREAM_TEXT =
  "Hier ist ein Entwurf für das Angebot an die Polsterei Weber. Ich habe die Maße aus der Mail vom Montag genommen und den Stoff aus deinem Foto erkannt: **Samt „Moos 14“**.\n\n" +
  "| Posten | Menge | Preis |\n|---|---:|---:|\n| Stühle neu beziehen | 12 | 1.140 € |\n| Stoff Samt Moos 14 | 9 m | 486 € |\n| Abholen und Liefern | 1 | 60 € |\n\n" +
  "Für die Lieferzeit schaue ich noch, was in Spaces für die Werkstatt";

/** One finished lasting-Code step of the `code=1` chat. */
const codeStep = (id: string, name: string, result: unknown, args: Record<string, unknown> = {}): ToolBlock => ({
  id: `tool-${id}`,
  kind: "tool",
  callId: id,
  name,
  args: { codeId: "c_rechnung", ...args },
  status: "completed",
  at: ago(3),
  result,
});
/** Core's switch-on preview on a phone: switching on waits for a computer, the targets show here as well. */
const CODE_VERSION = {
  codeId: "c_rechnung",
  title: "Rechnungen ablegen",
  ownerKind: "person",
  automations: [{ entrypoint: "morning", title: "Jeden Morgen um 7 Uhr" }],
  versionId: "33333333-3333-4333-8333-333333333333",
  number: 3,
  running: 2,
  latest: 3,
  activated: null,
  allowed: { allowed: false, reason: "phone" },
  readiness: { state: "ready" },
  place: null,
  operationLabels: {
    "filesv2.file.import": { title: "Datei importieren", app: "Dateien" },
    "mail.message.read": { title: "Nachricht lesen", app: "Mail" },
  },
  targets: [
    {
      target: {
        key: "filesv2.folder\u0000fo_rechnungen",
        ref: { type: "filesv2.folder", id: "fo_rechnungen" },
        title: null,
        typeTitle: "Ordner",
        icon: "ti ti-folder",
        own: false,
        href: null,
      },
      operations: ["filesv2.file.import"],
      isNew: true,
    },
    { target: null, operations: ["mail.message.read"], isNew: false },
  ],
};
/** `code=full`: a version that also serves pages, follows an event elsewhere, calls the internet with a secret and keeps a database. */
const CODE_VERSION_FULL = {
  ...CODE_VERSION,
  allowed: { allowed: true },
  automations: [
    ...CODE_VERSION.automations,
    { entrypoint: "route:GET:/", title: "Übersicht", route: { method: "GET", path: "/", public: false } },
    { entrypoint: "route:POST:/eingang", route: { method: "POST", path: "/eingang", public: true } },
    {
      entrypoint: "event:spaces.item.due@1:place:0",
      event: {
        type: "spaces.item.due",
        title: "Aufgabe fällig",
        place: {
          key: "spaces.space\u0000Spc001",
          ref: { type: "spaces.space", id: "Spc001" },
          title: null,
          typeTitle: "Bereich",
          icon: "ti ti-layout-board",
          own: false,
          href: null,
        },
      },
    },
  ],
  internet: ["https://api.lexoffice.example"],
  secrets: [{ name: "LEXOFFICE_TOKEN", origin: "https://api.lexoffice.example" }],
  database: true,
};
type Detail = NonNullable<AssistantPwaProps["initialDetail"]>;
/** A map as its route in Cloud answers it. */
const mapSource = {
  provider: "geoapify",
  computedAt: NOW,
  attribution: {
    text: "Geoapify · OpenStreetMap",
    links: ["https://www.geoapify.com/", "https://www.openstreetmap.org/copyright"],
  },
};
const MAP = {
  id: "cb03d253-b2d7-46e1-8a7a-1389c7354d35",
  conversationId: "messe",
  revision: 1,
  title: "Museen in Ulm",
  kind: "places",
  timeZone: "Europe/Berlin",
  availability: {
    configured: true,
    person: { exhausted: false, resetsAt: "2026-11-05T00:00:00.000Z" },
    cloud: { exhausted: false, resetsAt: "2026-12-01T00:00:00.000Z" },
  },
  groups: [
    {
      title: "Museen",
      places: ["Museum am Marktplatz", "Kunsthalle am Münster", "Galerie im Hof"].map((name, index) => {
        const point = { lat: 48.398 + index * 0.0015, lon: 9.989 + index * 0.002 };
        return {
          id: `museum-${index}`,
          name,
          categories: ["entertainment.museum"],
          point,
          address: {
            line1: `${index + 1} Beispielgasse`,
            postalCode: "89073",
            city: "Ulm",
            stateRegion: "BW",
            countryCode: "DE",
            formatted: `${index + 1} Beispielgasse, Ulm`,
            point,
            confidence: 1,
            buildingConfidence: 1,
            provenance: mapSource,
          },
          openingHours: "Mo-Su 10:00-17:00",
          provenance: mapSource,
        };
      }),
    },
  ],
  web: [],
};
const MAP_RESULT = {
  anchor: true,
  map: { reference: true, id: MAP.id, conversationId: MAP.conversationId, revision: MAP.revision, title: MAP.title, kind: MAP.kind },
};
/** The person's text in each chat, as the server stores it, also after a reload. */
const drafts = new Map<string, AiConversationDraft>(JSON.parse(sessionStorage.getItem("harness-drafts") ?? "[]"));
const createdChats = () => Number(sessionStorage.getItem("harness-created") ?? 0);
/** `serverDraft=1`: every chat holds a text that another device stored, such as a computer. */
const draftOf = (id: string): AiConversationDraft =>
  drafts.get(id) ??
  (params.get("serverDraft")
    ? { content: [{ type: "text", text: "Vom Web" }], revision: 2, updatedAt: ago(5) }
    : { content: [], revision: 0, updatedAt: null });
const storeDraft = (id: string, content: AiConversationDraft["content"]) => {
  const next = { content, revision: draftOf(id).revision + 1, updatedAt: NOW };
  drafts.set(id, next);
  sessionStorage.setItem("harness-drafts", JSON.stringify([...drafts]));
  return next;
};
type DraftFile = Extract<AiConversationDraft["content"][number], { type: "upload" }>;
/** The files of the person's drafts, also after a reload. A message takes its files along. */
const draftFiles = (chat: string): DraftFile[] => JSON.parse(sessionStorage.getItem(`harness-files:${chat}`) ?? "[]");
const setDraftFiles = (chat: string, files: DraftFile[]) => sessionStorage.setItem(`harness-files:${chat}`, JSON.stringify(files));
const addDraftFile = (chat: string, file: DraftFile) => setDraftFiles(chat, [...draftFiles(chat).filter(({ id }) => id !== file.id), file]);
const namedFiles = (content: AiConversationDraft["content"]) => content.filter((part) => part.type === "upload");
/** The refusal of a text or a message that names a file which the server does not have. */
const missingFile = (chat: string, content: AiConversationDraft["content"]) => {
  const missing = namedFiles(content).find(
    (named) =>
      !draftFiles(chat).some(
        (file) => file.id === named.id && file.name === named.name && file.mediaType === named.mediaType && file.size === named.size,
      ),
  );
  return missing && json({ code: "draft_file_missing", message: `Diese Datei fehlt: ${missing.name}` }, 400);
};
const detailOf = (id: string): Detail | null => {
  const conversation =
    CHATS.find((entry) => entry.id === id) ??
    (/^neu-\d+$/.test(id) && Number(id.slice(4)) <= createdChats() ? chat(id, "Neuer Chat", 0) : undefined);
  if (!conversation) return null;
  const base = { conversation: { ...conversation, unreadCompletion: false }, hasMoreMessages: false, timeline: [] };
  // `code=1`: Gustav submitted a Code version and asks one question before it goes on.
  if (id === "pflege" && params.get("code"))
    return {
      ...base,
      messages: [
        stored(
          id,
          1,
          { role: "user", content: [{ type: "text", text: "Leg Rechnungen aus der Mail jeden Morgen in Dateien ab." }] },
          "turn-c",
        ),
      ],
      activeTurn: {
        turnId: "turn-c",
        attempt: 1,
        status: "waiting_for_action",
        seq: 3,
        modelId: "oss",
        createdAt: ago(4),
        waitingSince: ago(1),
        blocks: [
          codeStep("sdk", "code_sdk", { version: 1, kind: "index", apps: [], events: [] }),
          codeStep("write", "code_write", { version: 1 }, { path: "code.ts" }),
          codeStep("test", "code_test", { version: 1, mode: "test", ok: false, error: null, diagnostics: [], cases: [] }),
          codeStep("check", "code_check", {
            version: 1,
            result: {
              ok: false,
              diagnostics: [{ code: "TS2339", message: "Property does not exist.", file: "code.ts", line: 4, column: 9 }],
            },
            manifest: null,
            permissions: [],
          }),
          {
            id: "tool-submit",
            kind: "tool",
            callId: "submit",
            name: "code_submit",
            args: { codeId: "c_rechnung" },
            status: "completed",
            at: ago(2),
            result: { version: 1, submission: { version: { id: CODE_VERSION.versionId, number: CODE_VERSION.number } } },
          },
          text("t1", "Version 3 ist eingereicht. Eine Frage noch:"),
          {
            id: "tool-survey",
            kind: "tool",
            callId: "survey",
            name: "survey",
            frontendMode: "client_interaction",
            status: "awaiting_client",
            args: {
              title: "Ablage",
              submitLabel: "Antworten",
              questions: [{ id: "folder", type: "text", label: "In welchen Ordner?", placeholder: "Ordnername" }],
            },
          },
        ],
      },
    };
  // `map=1`: the chat holds a map, as the server stores it: a reference, whose places the browser reads. The answers
  // before it make the chat more than two phone screens long, so its first message and its end never show together.
  if (id === "messe" && params.get("map"))
    return {
      ...base,
      messages: [
        stored(id, 1, { role: "user", content: [{ type: "text", text: "Wie pflege ich die Samtbezüge am Stand?" }] }),
        stored(id, 2, { role: "assistant", content: [{ type: "text", text: LONG_TEXT }] }),
        stored(id, 3, { role: "user", content: [{ type: "text", text: "Was gehört in die Kiste für den Stand?" }] }),
        stored(id, 4, { role: "assistant", content: [{ type: "text", text: STAND_TEXT }] }),
        stored(id, 5, { role: "user", content: [{ type: "text", text: "Welche Museen gibt es dort?" }] }),
        stored(id, 6, { role: "assistant", content: [{ type: "tool_call", id: "map", name: "map", args: {} }] }),
        stored(id, 7, { role: "tool_result", callId: "map", name: "map", result: MAP_RESULT }),
        stored(id, 8, { role: "assistant", content: [{ type: "text", text: "Drei Museen liegen nah beieinander." }] }),
      ],
      activeTurn: null,
    };
  // `turns=1`: a chat of three questions; the first answer was stopped by the person. `turns=open`: the third has none.
  if (id === "pflege" && params.get("turns"))
    return {
      ...base,
      messages: [
        stored(id, 1, { role: "user", content: [{ type: "text", text: "Wie pflege ich Samtbezüge?" }] }, "turn-1"),
        {
          ...stored(id, 2, { role: "assistant", content: [{ type: "text", text: "Nur trocken bürsten." }] }, "turn-1"),
          stopReason: "aborted",
          loopDoneReason: "aborted" as const,
        },
        stored(id, 3, { role: "user", content: [{ type: "text", text: "Und Leder?" }] }, "turn-2"),
        stored(id, 4, { role: "assistant", content: [{ type: "text", text: "Leder braucht Fett." }] }, "turn-2"),
        stored(id, 5, { role: "user", content: [{ type: "text", text: "Und Leinen?" }] }, "turn-3"),
        stored(id, 6, { role: "assistant", content: [{ type: "text", text: "Leinen darf feucht werden." }] }, "turn-3"),
      ].slice(0, params.get("turns") === "open" ? 5 : 6),
      activeTurn: null,
    };
  if (id === "pflege")
    return {
      ...base,
      messages: [
        stored(id, 1, { role: "user", content: [{ type: "text", text: "Wie pflege ich Samtbezüge?" }] }),
        stored(id, 2, { role: "assistant", content: [{ type: "text", text: LONG_TEXT }] }),
      ],
      activeTurn: null,
    };
  if (id === "messe")
    return {
      ...base,
      messages: [
        stored(id, 1, { role: "user", content: [{ type: "text", text: "Passt der Stand mit zwei Sitzinseln auf 24 m²?" }] }),
        stored(id, 2, { role: "assistant", content: [{ type: "text", text: "Ja. Der Plan passt auf 24 m² mit zwei Sitzinseln." }] }),
      ],
      activeTurn: null,
    };
  if (id === "weber")
    return {
      ...base,
      messages: [
        stored(
          id,
          1,
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Schreib mir ein Angebot für die Polsterei Weber: 12 Stühle neu beziehen, mit dem Stoff auf dem Foto.",
              },
            ],
          },
          "turn-w",
        ),
      ],
      activeTurn: {
        turnId: "turn-w",
        attempt: 1,
        status: "running",
        seq: 4,
        modelId: "oss",
        createdAt: ago(1),
        blocks: [
          tool("m1", "mail__query__message_dot_search", MAIL, "completed", { result: { data: { count: 4 } } }),
          tool("f1", "files__query__file_dot_read", FILES, "completed", { result: { data: {} } }),
          tool("s1", "spaces__query__task_dot_list", SPACES, "running", { progress: "Liest 3 von 8 Aufgaben" }),
          text("t1", STREAM_TEXT),
        ],
      },
    };
  if (id === "retro" && params.get("approval")) {
    // The question after an answer: running, done, declined, or with an outcome nobody knows.
    const state = params.get("approval");
    const decided = { ...retroQuestion, approval: undefined, approved: true as const };
    const block: ToolBlock =
      state === "running"
        ? { ...decided, status: "running" }
        : state === "done"
          ? { ...decided, status: "completed", at: ago(0), result: { data: {} } }
          : state === "declined"
            ? { ...decided, approved: undefined, status: "rejected", isError: true, result: "Rejected", at: ago(0) }
            : {
                ...decided,
                status: "failed",
                isError: true,
                at: ago(0),
                result: "ACTION_OUTCOME_UNKNOWN: Die Antwort ging verloren; nicht automatisch erneut ausführen.",
                check: { state: "pending", at: ago(0) },
              };
    const blocks = [text("t1", retroAssistant), block];
    if (state === "done")
      blocks.push(text("t2", "Erledigt. Die Retro ist aus dem Kalender von Team Ops. Soll ich den sechs Leuten kurz absagen?"));
    return {
      ...base,
      messages: [stored(id, 1, { role: "user", content: [{ type: "text", text: retroUser }] }, "turn-r")],
      // The turn goes on after the answer; a finished turn would come back as stored messages instead.
      activeTurn: { turnId: "turn-r", attempt: 1, status: "running", seq: 3, modelId: "oss", createdAt: ago(12), blocks },
    };
  }
  if (id === "retro")
    return {
      ...base,
      messages: [stored(id, 1, { role: "user", content: [{ type: "text", text: retroUser }] }, "turn-r")],
      activeTurn: {
        turnId: "turn-r",
        attempt: 1,
        status: "waiting_for_action",
        seq: 2,
        modelId: "oss",
        createdAt: ago(12),
        waitingSince: ago(12),
        blocks: [text("t1", retroAssistant), retroQuestion],
      },
    };
  if (id === "rechnung")
    return {
      ...base,
      messages: [
        stored(id, 1, { role: "user", content: [{ type: "text", text: "Prüf die Rechnung 2026-118 gegen die Bestellung." }] }, "turn-x"),
      ],
      activeTurn: {
        turnId: "turn-x",
        attempt: 1,
        status: "running",
        seq: 3,
        modelId: "oss",
        createdAt: ago(3),
        blocks: [
          tool("m2", "mail__query__message_dot_search", MAIL, "completed", { result: { data: { count: 1 } } }),
          tool("f2", "files__query__file_dot_read", FILES, "failed", {
            isError: true,
            result: "FILE_TOO_LARGE: Rechnung-2026-118.pdf ist größer als 25 MB und lässt sich nicht lesen.",
          }),
          text("t2", "Die Rechnung selbst konnte ich nicht lesen: Die Datei ist größer als 25 MB."),
        ],
      },
    };
  return { ...base, messages: [], activeTurn: null };
};

// ---------------------------------------------------------------- the screen's starting point
const allQuery = params.get("q") ?? "";
const screenAddress: PwaAddress =
  screen.startsWith("chat-") || screen === "noai-chat" || screen.startsWith("menu")
    ? { level: "chat", id: params.get("chat") ?? (screen === "chat-noaccess" ? "fremd" : "pflege") }
    : screen === "new"
      ? { level: "new" }
      : screen.startsWith("all")
        ? { level: "all", archived: screen === "all-archive", query: allQuery }
        : { level: "start" };
// A reload uses the real address, as the server does; explicit screens still select invented fixture states.
const address = params.has("screen") ? screenAddress : (pwaAddress(new URL(location.href)) ?? screenAddress);
const noAi = has("noai", "noai-admin", "noai-chat");
// `mic=blocked`: the device refuses the microphone, as after a person said no.
if (params.get("mic") === "blocked")
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
      enumerateDevices: () => Promise.resolve([]),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
// `record=1`: an audio model is set up, and the microphone hears a steady tone instead of a person.
const recording = Boolean(params.get("record"));
if (recording) installTestMicrophone();
// `standalone=1`: the page runs as the installed app, without browser chrome.
if (params.get("standalone")) {
  const original = window.matchMedia.bind(window);
  window.matchMedia = (query: string) =>
    query === "(display-mode: standalone)" ? Object.create(original(query), { matches: { value: true } }) : original(query);
}
const offline = has("offline", "chat-offline", "chat-approval-offline", "all-offline", "menu-offline", "chat-attach-offline");
if (offline) Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
const empty = has("start-empty");

// ---------------------------------------------------------------- the network: answers a test can change
type Harness = {
  requests: string[];
  fail: Set<string>;
  hold: Set<string>;
  release: () => void;
  /** Another device of the person stores this text. The page hears of it only with `hear`. `more` is a file or a quote beside it. */
  elsewhere: (chat: string, text: string, ...more: AiConversationDraft["content"]) => void;
  /** What the server holds as the person's text. */
  stored: (chat: string) => string;
  /** The names of the files that this text names. */
  storedFiles: (chat: string) => string[];
  /** The live message that another device changed the person's text in this chat. */
  hear: (chat: string) => void;
  /** Another device of the person has a recording that waits, or its text is inserted or discarded there. The page hears of it. */
  recordedElsewhere: (chat: string, recording: { status?: string; disposition?: string }) => void;
  /** The messages that the server took, each with its chat, also before a reload. */
  sent: () => Array<{ chat: string; key: string; content?: unknown }>;
  /** What an app that ends there leaves behind: at each request, before and after its answer, and at each write on the phone. */
  left: Left[];
  note: (at: string) => void;
};
/** `phone` and `server` are what the two store. */
type Left = { at: string; phone: string; server: string };
const pending: Array<() => void> = [];
const sockets: QuietSocket[] = [];
const harness: Harness = {
  requests: [],
  fail: new Set(params.get("fail")?.split(",").filter(Boolean) ?? []),
  hold: new Set(params.get("hold")?.split(",").filter(Boolean) ?? []),
  elsewhere: (chat, text, ...more) => {
    for (const file of namedFiles(more)) addDraftFile(chat, file);
    storeDraft(chat, [{ type: "text", text }, ...more]);
  },
  stored: (chat) =>
    draftOf(chat)
      .content.flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join(""),
  storedFiles: (chat) => namedFiles(draftOf(chat).content).map(({ name }) => name),
  hear: (chat) => {
    const { revision } = draftOf(chat);
    for (const socket of sockets) socket.tell("draft", { type: "ai.draft_changed", conversationId: chat, revision });
  },
  recordedElsewhere: (chat, { status = "succeeded", disposition = "pending" }) => {
    const other = dictations.find((entry) => entry.id === "other");
    if (other) Object.assign(other, { status, disposition });
    else dictations.push({ id: "other", operationId: "other", status, disposition, text: "Bis Freitag." });
    for (const socket of sockets) socket.tell("draft", { type: "ai.recordings_changed", conversationId: chat });
  },
  sent: () => JSON.parse(sessionStorage.getItem("harness-sent") ?? "[]"),
  left: [],
  note: (at) => {
    harness.left.push({ at, phone: JSON.stringify({ ...localStorage }), server: JSON.stringify({ ...sessionStorage }) });
  },
  release: () => {
    for (const resume of pending.splice(0)) resume();
  },
};
(window as unknown as { harness: Harness }).harness = harness;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A stream that stays open and says nothing, like a chat whose answer has not moved on yet. */
const quietStream = () =>
  new Response(new ReadableStream({ start() {} }), { status: 200, headers: { "content-type": "text/event-stream" } });
let lost = false;
const dictations: Array<{
  id: string;
  operationId: string;
  status: string;
  disposition: string;
  text: string | null;
}> = [];
const waitingDictations = () => dictations.filter((entry) => entry.disposition === "pending");
/** A pattern stands somewhere in the request, and at its end with `$`: `/draft$` means the text and not its files. */
const isFor = (request: string, pattern: string) =>
  pattern.endsWith("$") ? request.endsWith(pattern.slice(0, -1)) : request.includes(pattern);
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const method = (init?.method ?? "GET").toUpperCase();
  const key = `${method} ${url.pathname}`;
  harness.requests.push(key);
  if (!navigator.onLine) throw new TypeError("Failed to fetch");
  for (const pattern of harness.hold) if (isFor(key, pattern)) await new Promise<void>((resolve) => pending.push(resolve));
  // `pattern:status` refuses with that status, such as 422; a bare pattern fails as the server would, with 500.
  for (const entry of harness.fail) {
    const [pattern, status] = entry.split(":");
    if (!pattern || !isFor(key, pattern)) continue;
    // `pattern:net` stands for a request that never arrives, `pattern:lost` for one whose answer never comes back.
    if (status === "net") throw new TypeError("Failed to fetch");
    if (status === "lost") continue;
    return json({ message: "Invented failure" }, Number(status ?? 500));
  }
  if (url.pathname.endsWith("/stream")) return quietStream();
  if (url.pathname === "/api/capabilities/v1/queries/core/code.version.cards") {
    const readFixture = async (path: string) => (await (await answer(new URL(path, location.href), { method: "POST" })).json()).data;
    const p = await readFixture("/api/code/activation/preview");
    const r = await readFixture("/api/code/review");
    const words = await readFixture("/api/capabilities/v1/queries/core/code.version.words");
    if (!p || !r || !words) return json({ message: "Fixture unavailable" }, 503);
    const on = params.get("code") === "on";
    return json({
      data: {
        items: [
          {
            codeId: p.codeId,
            versionId: p.versionId,
            state: "available",
            snapshot: {
              preview: {
                codeId: p.codeId,
                versionId: p.versionId,
                number: p.number,
                title: p.title,
                ownerKind: p.ownerKind,
                page: null,
                running: p.running,
                latest: p.latest,
                activated: p.activated,
                allowed: p.allowed,
                readiness: p.readiness,
              },
              review: {
                status: r.status,
                origin: r.origin,
                decidedBy: r.decidedBy,
                message: r.message,
                commentCount: r.commentCount,
                revision: null,
              },
              facts: [...words.mayDo.items.slice(0, 2), ...words.timing.items.slice(0, 1)].map((item: { text: string }) => item.text),
              code: { state: "active", activeVersionId: on ? p.versionId : "v2", pausedAt: null, pausedBy: null },
              pages: {
                versionId: p.versionId,
                homeUrl: on ? "/code/c_rechnung/" : null,
                pages: on ? [{ entrypoint: "home", title: "Rechnungen", path: "/", isRoot: true, href: "/code/c_rechnung/" }] : [],
              },
              latest: null,
              permission: "editor",
              canManage: true,
              canActivate: true,
            },
          },
        ],
      },
    });
  }
  // `code=on`: the version is switched on; the card links its page, next run and runs.
  if (url.pathname === "/api/code/activation/preview")
    return json({
      data:
        params.get("code") === "on"
          ? {
              ...CODE_VERSION,
              running: 3,
              activated: { at: ago(1), byYou: true, byName: null },
              automations: [...CODE_VERSION.automations, { entrypoint: "GET /", route: { method: "GET", path: "/", public: false } }],
            }
          : params.get("code") === "full"
            ? CODE_VERSION_FULL
            : // `code=pending` waits for a Cloud administrator; `code=rejected` was not approved.
              params.get("code") === "pending"
              ? { ...CODE_VERSION, tests: { state: "passed", passed: 3, total: 3 }, readiness: { state: "approval_pending" } }
              : params.get("code") === "rejected"
                ? {
                    ...CODE_VERSION,
                    tests: { state: "failed", passed: 2, total: 3 },
                    readiness: {
                      state: "refused",
                      code: "code_approval_revoked",
                      message: "This version approval is rejected or revoked.",
                    },
                  }
                : CODE_VERSION,
    });
  // The review as the person sees it and the version in words, both fictional.
  if (url.pathname === "/api/code/review")
    return json({
      data: {
        status: params.get("code") === "pending" ? "pending" : params.get("code") === "rejected" ? "rejected" : "not_required",
        origin: { kind: "ai_chat", conversationId: "pflege", automaticAfterReview: false },
        decidedBy: params.get("code") === "rejected" ? { id: "u-jana", name: "Jana Probe", avatarHash: null } : null,
        decidedAt: params.get("code") === "rejected" ? ago(30) : null,
        message: params.get("code") === "rejected" ? "Rechnungen bitte weiter von Hand ablegen." : null,
        comments: [],
        commentCount: 0,
        activeVersion: { id: "v2", number: 2 },
      },
    });
  if (url.pathname === "/api/capabilities/v1/queries/core/code.version.words")
    return json({
      data: {
        versionId: "33333333-3333-4333-8333-333333333333",
        number: 3,
        submittedAt: ago(60),
        locale: "de",
        description: { state: "visible", text: "Legt Rechnungen ab.", modelLabel: "✦" },
        assurance: "Cloud begrenzt die Zugriffe auf die Apps und Ziele dieser Version.",
        mayDo: { items: [], more: 0, moreText: null },
        timing: { items: [], more: 0, moreText: null },
        changes: {
          state: "changed",
          text: "Zugriffe oder Auslöser geändert",
          rows: {
            items: [
              { kind: "add", text: "Darf neu Dateien importieren im Ordner Rechnungen" },
              { kind: "same", text: "1 weiteres bleibt gleich" },
            ],
            more: 0,
            moreText: null,
          },
          assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
        },
        examples: { state: "passed", passed: 3, total: 3, summary: "3 von 3 Beispielen erfolgreich", explanation: "", items: [] },
        notices: { items: [], more: 0, moreText: null },
      },
    });
  if (url.pathname === "/api/capabilities/v1/queries/core/code.automation.list")
    return json({
      data: {
        items: [
          {
            entrypoint: "morning",
            kind: "schedule",
            cron: "0 7 * * *",
            nextRunAt: "2026-11-05T06:00:00.000Z",
            lastRun: null,
            missingTargets: [],
          },
        ],
        removedTargets: [],
      },
    });
  if (url.pathname === "/api/assistant/workspace/sidebar")
    return json({
      conversations: empty ? [] : CHATS,
      doneCount: 0,
      questions: empty ? { items: [], count: 0 } : { items: [question], count: 1 },
    });
  if (url.pathname === "/api/ai/conversations/page") {
    const perPage = Number(url.searchParams.get("perPage") ?? 20);
    const archived = url.searchParams.get("archived") === "true";
    const query = url.searchParams.get("q") ?? "";
    if (perPage === 1) return json({ total: archived ? 12 : 48, page: 1, perPage, hasNext: true, items: [] });
    const items = archived ? OLDER : query ? search(query) : ALL;
    return json({ total: query ? items.length : 48, page: Number(url.searchParams.get("page") ?? 1), perPage, hasNext: !query, items });
  }
  if (url.pathname.endsWith("/queue")) {
    const queued: AiQueuedMessage[] = Array.from({ length: Number(params.get("queued") ?? 0) }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      text: "Prüf bitte auch den Aufbau.",
      content: [{ type: "text", text: "Prüf bitte auch den Aufbau." }],
      origin: { kind: "person", id: "robin", name: "Robin" },
      state: "pending",
      createdAt: NOW,
      authorIsViewer: true,
      mayEdit: true,
      maySend: true,
      mayRemove: true,
      error: null,
      retrying: false,
    }));
    return json(queued);
  }
  if (url.pathname === "/api/ai/tasks") return json([]);
  if (url.pathname.endsWith("/archive")) return json({ ok: true, discardedQueuedMessages: 0 });
  if (/\/(restore|pin)$/.test(url.pathname)) return json(ALL.find((entry) => url.pathname.includes(`/${entry.id}/`)) ?? {});
  if (method === "POST" && url.pathname === "/api/ai/conversations") {
    sessionStorage.setItem("harness-created", String(createdChats() + 1));
    return json(chat(`neu-${createdChats()}`, "Neuer Chat", 0));
  }
  if (url.pathname === `/api/ai/conversations/messe/maps/${MAP.id}`) return json({ map: MAP });
  // The background map of the dialog: one plain colour.
  if (url.pathname === "/api/geo/style")
    return json({ version: 8, sources: {}, layers: [{ id: "land", type: "background", paint: { "background-color": "#e8eddf" } }] });
  const detail = /^\/api\/ai\/conversations\/([^/]+)$/.exec(url.pathname);
  if (detail) {
    const found = detailOf(decodeURIComponent(detail[1]!));
    return found ? json(found) : json({ message: "Not found" }, 404);
  }
  // A recording becomes this text; `transcribe=hold` keeps it on the way, `transcribe=fail` fails it.
  if (/\/dictations$/.test(url.pathname) && method === "POST") {
    const mode = params.get("transcribe");
    const form = init?.body instanceof FormData ? init.body : null;
    const known = dictations.find((entry) => entry.operationId === form?.get("operationId"));
    if (known) return json(withoutText(known));
    if (waitingDictations().length) return json({ message: "Another recording waits" }, 409);
    dictations.push({
      id: `d${dictations.length + 1}`,
      operationId: String(form?.get("operationId") ?? ""),
      status: mode === "hold" ? "running" : mode === "fail" ? "failed" : "succeeded",
      disposition: "pending",
      text: mode ? null : "Verschick sie an alle.",
    });
    return json(withoutText(dictations.at(-1)!));
  }
  if (/\/dictations$/.test(url.pathname)) return json({ items: waitingDictations().map(withoutText), nextCursor: null });
  const one = /\/dictations\/(d\d+)$/.exec(url.pathname);
  if (one) {
    const found = dictations.find((entry) => entry.id === one[1]);
    return found ? json(found) : json({ message: "Not found" }, 404);
  }
  const applied = /\/dictations\/([^/]+)\/apply$/.exec(url.pathname);
  if (applied) {
    const found = dictations.find((entry) => entry.id === applied[1]);
    const chatId = /\/conversations\/([^/]+)\//.exec(url.pathname)![1]!;
    const body = JSON.parse(String(init?.body)) as { expectedRevision: number; content: Array<{ type: string; text?: string }> };
    if (body.expectedRevision !== draftOf(chatId).revision) return json({ code: "draft_conflict", message: "Another text is stored" }, 409);
    if (found) found.disposition = "applied";
    const text = [...body.content.flatMap((part) => (part.text ? [part.text] : [])), found?.text].filter(Boolean).join("\n\n");
    const rest = body.content.filter((part) => part.type !== "text") as AiConversationDraft["content"];
    const draft = storeDraft(chatId, [{ type: "text", text }, ...rest]);
    // `apply=lost`: the first insertion commits, but its answer never comes back.
    if (params.get("apply") === "lost" && !lost) {
      lost = true;
      throw new TypeError("Failed to fetch");
    }
    return json({ disposition: "applied", draft });
  }
  if (/\/dictations\/discard$/.test(url.pathname)) {
    for (const entry of dictations) entry.disposition = "discarded";
    return json({ disposition: "discarded" });
  }
  const attached = /\/conversations\/([^/]+)\/draft\/files(?:\/([^/]+))?$/.exec(url.pathname);
  if (attached) {
    const [, chatId = "", id] = attached;
    if (!id) return json({ files: draftFiles(chatId) });
    if (method === "DELETE") {
      if (!namedFiles(draftOf(chatId).content).some((file) => file.id === id))
        setDraftFiles(
          chatId,
          draftFiles(chatId).filter((file) => file.id !== id),
        );
      return json({});
    }
    const file = init?.body instanceof FormData ? init.body.get("file") : null;
    if (!(file instanceof File)) return json({ message: "No file" }, 400);
    if (params.get("upload") === "full")
      return json(
        {
          message:
            "In diesem Chat ist nicht genug Platz. Zusammen dürfen seine Dateien 250 MB groß sein. Auch Aufnahmen und nicht gesendete Dateien zählen mit.",
        },
        400,
      );
    // As in Core: a long name is cut, and a picture loses what the camera wrote into it.
    const size = file.type.startsWith("image/") ? file.size - 1 : file.size;
    const stored: DraftFile = { type: "upload", id, name: file.name.slice(0, 160), mediaType: file.type, size };
    addDraftFile(chatId, stored);
    return json({ file: stored });
  }
  const own = /\/conversations\/([^/]+)\/(draft|turns)$/.exec(url.pathname);
  if (own?.[2] === "draft") {
    const stored = draftOf(own[1]!);
    if (method === "GET") return json(stored);
    const body = JSON.parse(String(init?.body)) as { expectedRevision: number; content: AiConversationDraft["content"] };
    if (JSON.stringify(body.content) === JSON.stringify(stored.content)) return json(stored);
    if (body.expectedRevision !== stored.revision) return json({ code: "draft_conflict", message: "Another text is stored" }, 409);
    return missingFile(own[1]!, body.content) ?? json(storeDraft(own[1]!, body.content));
  }
  if (own?.[2] === "turns") {
    const body = JSON.parse(String(init?.body)) as { key: string; draftRevision?: number; content?: AiConversationDraft["content"] };
    if (harness.sent().some(({ key }) => key === body.key)) return json({ turn: { id: "turn-new", status: "queued" }, message: null });
    const refused = missingFile(own[1]!, body.content ?? []);
    if (refused) return refused;
    if (body.draftRevision !== undefined) {
      body.content = draftOf(own[1]!).content;
      if (body.draftRevision !== draftOf(own[1]!).revision) return json({ code: "draft_conflict", message: "Another text is stored" }, 409);
      storeDraft(own[1]!, []);
    }
    sessionStorage.setItem("harness-sent", JSON.stringify([...harness.sent(), { chat: own[1]!, ...body }]));
    const gone = namedFiles(body.content ?? []).map(({ id }) => id);
    setDraftFiles(
      own[1]!,
      draftFiles(own[1]!).filter(({ id }) => !gone.includes(id)),
    );
    return json({ turn: { id: "turn-new", status: "queued" }, message: null });
  }
  const asked = /\/sends\/([^/]+)$/.exec(url.pathname);
  if (asked) return json({ sent: harness.sent().some(({ key }) => key === asked[1]) ? { turn: null, message: null } : null });
  const retried = /\/conversations\/(\w+)\/messages\/[\w-]+-m(\d+)\/retry$/.exec(url.pathname);
  if (retried && method === "POST")
    return json({
      turn: { id: "turn-new", status: "completed" },
      message: stored(retried[1]!, Number(retried[2]), { role: "user", content: [{ type: "text", text: "Noch einmal" }] }, "turn-new"),
    });
  if (/\/viewed$/.test(url.pathname)) return json({});
  return json({});
};
const noted = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
  const request = `${(init?.method ?? "GET").toUpperCase()} ${path}`;
  harness.note(`${request} does not arrive`);
  const response = await answer(input, init);
  harness.note(`${request} loses its answer`);
  // `hold` with `pattern:answer`: the server has it, and its answer is on the way.
  if ([...harness.hold].some((entry) => entry.endsWith(":answer") && isFor(request, entry.slice(0, -":answer".length))))
    await new Promise<void>((resolve) => pending.push(resolve));
  if ([...harness.fail].some((entry) => entry.endsWith(":lost") && isFor(request, entry.slice(0, -":lost".length))))
    throw new TypeError("Failed to fetch");
  return response;
};
for (const method of ["setItem", "removeItem"] as const) {
  const original = Storage.prototype[method];
  Storage.prototype[method] = function (this: Storage, key: string, value?: string) {
    Reflect.apply(original, this, [key, value]);
    if (this === localStorage) harness.note(`write ${key}`);
  };
}
window.fetch = Object.assign(noted, { preconnect: () => {} });
// Uploads report their progress over XMLHttpRequest, at 64 %, and then go the way of every request. `upload=progress` stops
// there, `upload=wait` goes on with `release()`, `upload=fail` fails, and with `upload=full` the server has no room for it.
class FakeUpload extends EventTarget {}
class FakeRequest extends EventTarget {
  upload = new FakeUpload();
  status = 0;
  response: unknown = null;
  responseType = "";
  private target: [method: string, address: string] = ["PUT", ""];
  open(...target: [method: string, address: string]) {
    this.target = target;
  }
  send(body: FormData) {
    const [method, address] = this.target;
    const mode = params.get("upload") ?? "ok";
    const end = async () => {
      try {
        const response = await fetch(address, { method, body });
        this.status = response.status;
        this.response = await response.json();
        this.dispatchEvent(new Event("load"));
      } catch {
        this.dispatchEvent(new Event("error"));
      }
    };
    setTimeout(() => {
      if (!navigator.onLine || mode === "fail") return this.dispatchEvent(new Event("error"));
      this.upload.dispatchEvent(Object.assign(new Event("progress"), { lengthComputable: true, loaded: 64, total: 100 }));
      if (mode === "wait") pending.push(() => void end());
      else if (mode !== "progress") void end();
    }, 50);
  }
  abort() {}
}
(window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeRequest;
// Live updates connect to Core's socket; here it opens only once a test sends a live message with `hear`.
class QuietSocket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  private channels = new Map<string, string>();
  constructor(readonly url: string) {
    super();
    sockets.push(this);
  }
  send(frame: string) {
    const { t, id, channel } = JSON.parse(frame) as { t: string; id: string; channel: string };
    if (t === "sub") this.channels.set(channel, id);
  }
  close() {}
  tell(channel: string, data: unknown) {
    if (!this.url.includes("/api/ai/live")) return;
    if (!this.readyState) {
      this.readyState = QuietSocket.OPEN;
      this.onopen?.();
    }
    const id = this.channels.get(channel);
    if (id) this.onmessage?.({ data: JSON.stringify({ t: "event", id, cursor: "1", data }) });
  }
}
(window as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;

// ---------------------------------------------------------------- the frame, as PwaLayout composes it
const name = params.get("name") ?? "Assistent";
const icon = "ti ti-sparkles";
const parts = (): TabBarItem[] => [
  ...(has("noaccess") ? [] : [{ id: "assistant", label: name, icon, href: "/pwa/assistant", badge: empty || noAi ? undefined : "1" }]),
  { id: "chat", label: "Chat", icon: "ti ti-messages", href: "/pwa/chat", badge: "3" },
  { id: "spaces", label: "Spaces", icon: "ti ti-layout-kanban", href: "/pwa/spaces" },
];
const current = has("noaccess") ? "" : "assistant";
const props: AssistantPwaProps = {
  userId: "robin",
  name,
  icon,
  status: {
    ...models,
    enabled: !noAi,
    visionModelConfigured: true,
    liveDictationAvailable: Boolean(params.get("dictation")),
    audioModelConfigured: recording,
    ...(noAi ? { options: [] } : {}),
  },
  canConfigure: has("noai-admin"),
  timeZone: "Europe/Berlin",
  renderedAt: NOW,
  initialLiveCursor: "0",
  initialAddress: address,
  initialSidebar: has("start-error")
    ? null
    : { conversations: empty ? [] : CHATS, questions: empty ? { items: [], count: 0 } : { items: [question], count: 1 } },
  initialTotal: empty ? 0 : 48,
  initialAll:
    address.level === "all" && !has("all-loading")
      ? {
          query: allQuery,
          page: has("all-error")
            ? null
            : {
                total: allQuery ? search(allQuery).length : 48,
                page: 1,
                perPage: 20,
                hasNext: !allQuery,
                items: address.archived ? OLDER : allQuery ? search(allQuery) : ALL,
              },
          archived: address.archived ? null : 12,
        }
      : null,
  initialDetail: address.level === "chat" ? detailOf(address.id) : null,
  initialDraft: address.level === "chat" ? draftOf(address.id) : null,
};
const screenOfItsOwn = address.level === "chat" || address.level === "new";

render(
  () => (
    <LocaleProvider locale="de">
      <MobileShell
        header={<MobileShell.Header title={name} />}
        scroll={has("noaccess")}
        screen={screenOfItsOwn}
        footer={
          <TabBar
            label="Bereiche"
            items={[
              { id: "start", label: "Start", title: "Robin & Co.", icon: "ti ti-home", href: "/pwa/", current: current === "" },
              ...parts().map((part) => ({ ...part, current: part.id === current })),
            ]}
          />
        }
        sidebar={
          <MobileShell.Sidebar
            label="Bereiche"
            title="Robin & Co."
            items={[{ id: "start", label: "Start", icon: "ti ti-home", href: "/pwa/", current: current === "" }]}
            sections={[{ title: "Apps", items: parts().map((part) => ({ ...part, current: part.id === current })) }]}
            footer={[{ id: "settings", label: "Einstellungen", icon: "ti ti-settings", href: "/pwa/settings" }]}
          />
        }
      >
        {has("noaccess") ? (
          // The platform's 403 page of a part, as PageError renders it for a person without the part's role.
          <Placeholder
            state="empty"
            icon="ti ti-lock"
            title={`${name} ist für dich nicht freigegeben`}
            description={`Wer ${name} nutzen darf, legt die Verwaltung fest. Frag dort nach, wenn du es brauchst.`}
            action={
              <ButtonLink href="/pwa/" variant="secondary">
                Zum Start
              </ButtonLink>
            }
          />
        ) : (
          <AssistantPwa {...props} />
        )}
      </MobileShell>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
document.body.dataset.ready = "true";
