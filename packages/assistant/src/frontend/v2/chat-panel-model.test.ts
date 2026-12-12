import { describe, expect, test } from "bun:test";
import type { AssistantChatContextSnapshot } from "../../chat-context";
import { chatPanelMessages } from "./chat-panel-messages";
import { buildChatPanel, PANEL_FILE_TILES, PANEL_LIVE_RESULTS, readMailFile } from "./chat-panel-model";
import { parseChatPanelLayout, readChatPanelCookie, serializeChatPanelLayout } from "./chat-panel-state";

const NOW = "2026-11-26T09:30:00.000Z";
const empty: AssistantChatContextSnapshot = {
  chatId: "chat-1",
  viewerUserId: "user-1",
  now: NOW,
  timeZone: "Europe/Berlin",
  results: [],
  resultsTruncated: false,
  files: [],
  fileCount: 0,
  working: { groups: [], groupCount: 0, looseFiles: [], count: 0, bytes: 0 },
  storage: { usedBytes: 0, maxBytes: 100_000_000 },
  sources: [],
  sourceCount: 0,
  sourceCursor: null,
  skills: [],
  memories: [],
  runCount: 0,
  runs: [],
};
const file = (path: string, origin: "user" | "assistant", updatedAt: string, mediaType = "application/pdf") => ({
  path,
  size: 188_416,
  mediaType,
  origin,
  updatedAt,
  version: 1,
});
const result = (key: string, turnId: string, deliveredAt: string) => ({
  key,
  kind: "file" as const,
  title: `Ergebnis ${key}`,
  description: null,
  icon: "mail",
  deliveredAt,
  turnId,
  callId: `call-${key}`,
  messageSeq: 4,
  file: { path: `/${key}.eml`, mediaType: "message/rfc822", size: 2_140 },
});
const wakeup = (id: string, status: "active" | "missed", at: string, cron: string | null = null) => ({
  id,
  at,
  cron,
  timezone: "Europe/Berlin",
  endsAt: null,
  note: `Wecker ${id}`,
  noteSource: { kind: "person" as const, userId: "user-1" },
  snoozes: 0,
  status,
  missedReason: status === "missed" ? ("delivery" as const) : null,
  revision: 1,
  rhythm: "einmalig",
});
const build = (snapshot: Partial<AssistantChatContextSnapshot>, project = true) =>
  buildChatPanel(
    { ...empty, ...snapshot },
    {
      locale: "de",
      formatSize: (bytes) => `${Math.round(bytes / 1024)} KB`,
      t: chatPanelMessages.resolve(["de"]).t,
      fromYou: "von dir",
      fromGustav: "von Gustav",
      project: project ? { name: "Buchhaltung 2026", icon: "ti ti-receipt", meta: "2 Erinnerungen" } : null,
      context: project ? null : { meta: "Secrets und Freigaben" },
    },
  );

describe("the chat's side panel (mockup v2-assistant-panel-tabs, variant B)", () => {
  test("a chat with nothing to show has no tab, so no panel", () => {
    const model = build({});
    expect(model.tabs).toEqual([]);
    expect(model).not.toHaveProperty("count");
  });

  test("a tab shows only with content, in the mockup's order, Files and Alarms and Sources with their count", () => {
    const model = build({
      results: [result("r1", "t1", "2026-11-26T09:28:00.000Z")],
      files: [file("/Rechnung.pdf", "user", "2026-11-26T09:20:00.000Z")],
      fileCount: 1,
      sourceCount: 3,
      wakeups: { items: [wakeup("w1", "active", "2026-11-30T08:00:00.000Z")], limit: 5, paused: false },
    });
    expect(model.tabs.map((tab) => [tab.label, tab.count])).toEqual([
      ["Aktuell", undefined],
      ["Dateien", 1],
      ["Wecker", 1],
      ["Quellen", 3],
    ]);
    // The sections can overlap. Only the individual tabs have a count.
    expect(model).not.toHaveProperty("count");
  });

  test("Now groups the results by their turn, then the person's own files, the next alarms and the Project", () => {
    const model = build({
      results: [
        result("a", "t1", "2026-11-26T08:40:00.000Z"),
        result("b", "t2", "2026-11-26T09:28:00.000Z"),
        result("c", "t2", "2026-11-26T09:27:00.000Z"),
      ],
      files: [
        file("/Angebot.pdf", "user", "2026-11-03T10:00:00.000Z"),
        file("/Rechnung.pdf", "user", "2026-11-26T09:20:00.000Z"),
        file("/Notiz.txt", "assistant", "2026-11-26T09:25:00.000Z", "text/plain"),
      ],
      fileCount: 3,
      wakeups: { items: [wakeup("w1", "active", "2026-11-30T08:00:00.000Z")], limit: 5, paused: false },
    });
    expect(model.live.groups.map((group) => [group.label, group.rows.map((row) => row.title)])).toEqual([
      ["10:28", ["Ergebnis b", "Ergebnis c"]],
      ["09:40", ["Ergebnis a"]],
      ["10:20 · von dir geteilt", ["Rechnung.pdf", "Angebot.pdf"]],
      ["Als Nächstes", ["Wecker w1"]],
      ["Projekt", ["Buchhaltung 2026"]],
    ]);
    // A result's row shows it in the chat while pointing; a file's downloads.
    expect(model.live.groups[0]!.rows[0]!.act?.kind).toBe("jump");
    expect(model.live.groups[2]!.rows[0]!.act?.kind).toBe("download");
  });

  test("a mail file reads as whom it goes to, its subject and its text; a folded field goes on, CRLF holds, a file without a head is all text", () => {
    expect(
      readMailFile("To: a@b.example\r\nSubject: Rückfrage\r\n zu Rechnung\r\nX-Note: 1\r\n\r\nGuten Tag,\r\n\r\nbis bald\r\n"),
    ).toEqual({
      to: "a@b.example",
      subject: "Rückfrage zu Rechnung",
      body: "Guten Tag,\n\nbis bald",
    });
    expect(readMailFile("nur Text ohne Kopf")).toEqual({ to: "", subject: "", body: "nur Text ohne Kopf" });
  });

  test("a result with a file and the person's own files unfold in Now; a view as a view, an image as an image", () => {
    const model = build({
      results: [
        result("mail", "t1", "2026-11-26T09:28:00.000Z"),
        {
          ...result("chart", "t1", "2026-11-26T09:27:00.000Z"),
          view: "chart" as const,
          file: { path: "/chart.view.json", mediaType: "application/json", size: 900 },
        },
        { ...result("link", "t1", "2026-11-26T09:26:00.000Z"), file: undefined },
      ],
      files: [file("/Foto.jpg", "user", "2026-11-26T09:20:00.000Z", "image/jpeg")],
      fileCount: 1,
    });
    const rows = model.live.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => [row.title, row.unfold ?? null])).toEqual([
      ["Ergebnis mail", { path: "/mail.eml", name: "mail.eml", view: false, image: false, mail: true }],
      ["Ergebnis chart", { path: "/chart.view.json", name: "chart.view.json", view: true, image: false, mail: false }],
      ["Ergebnis link", null],
      ["Foto.jpg", { path: "/Foto.jpg", name: "Foto.jpg", view: false, image: true, mail: false }],
      ["Buchhaltung 2026", null],
    ]);
  });

  test("a turn's head says what it did, in its work line's words, where the chat's messages hold it", () => {
    const model = buildChatPanel(
      { ...empty, results: [result("a", "t1", "2026-11-26T08:40:00.000Z"), result("b", "t2", "2026-11-26T09:28:00.000Z")] },
      {
        locale: "de",
        formatSize: (bytes) => `${bytes} B`,
        t: chatPanelMessages.resolve(["de"]).t,
        fromYou: "von dir",
        fromGustav: "von Gustav",
        project: null,
        context: null,
        turnLabel: (turnId) => (turnId === "t2" ? "1 Datei abgelegt, Dateien gelesen" : null),
      },
    );
    expect(model.live.groups.map((group) => group.label)).toEqual(["10:28 · 1 Datei abgelegt, Dateien gelesen", "09:40"]);
  });

  test("a missed alarm needs the person first, with the one way out; a chat without a Project names its context", () => {
    const model = build(
      {
        wakeups: {
          items: [wakeup("w1", "active", "2026-11-30T08:00:00.000Z", "0 17 * * *"), wakeup("w2", "missed", "2026-11-21T11:00:00.000Z")],
          limit: 5,
          paused: false,
        },
      },
      false,
    );
    expect(model.live.groups.map((group) => group.label)).toEqual(["Braucht dich", "Als Nächstes", "Kontext"]);
    const missed = model.live.groups[0]!.rows[0]!;
    expect(missed.end).toEqual({ kind: "catch-up", id: "w2", label: "Nachholen" });
    expect(missed.bad).toBe(true);
    expect(missed.meta.startsWith("Verpasst · ")).toBe(true);
    expect(model.alarms.map((row) => row.meta)).toEqual(["Wecker · wiederholt sich", missed.meta]);
  });

  test("Now and Files stay bounded and offer the overview only for additional entries", () => {
    const many = Array.from({ length: 120 }, (_, index) => file(`/f${index}.pdf`, "assistant", "2026-11-26T09:00:00.000Z"));
    const results = Array.from({ length: 14 }, (_, index) => result(`r${index}`, `t${index}`, "2026-11-26T09:00:00.000Z"));
    const model = build({ files: many, fileCount: 300, results });
    expect(model.files.tiles).toHaveLength(PANEL_FILE_TILES);
    expect(model.files.more).toBe(true);
    expect(model.live.groups.flatMap((group) => (group.key.startsWith("turn:") ? group.rows : []))).toHaveLength(PANEL_LIVE_RESULTS);
    expect(model.live.more).toBe(true);
    const files = many.slice(0, PANEL_FILE_TILES);
    expect(build({ files, fileCount: 60 }).files.more).toBe(false);
    expect(build({ files, fileCount: 61 }).files.more).toBe(true);
  });

  test("Sources split into Cloud items and the web; Gustav's own results never count as a source", () => {
    const source = (kind: "resource" | "web" | "activity", key: string, extra = {}) => ({
      kind,
      key,
      title: key,
      preview: null,
      icon: "mail",
      href: kind === "web" ? "https://www.handwerk-preise.de/montage" : null,
      path: null,
      mediaType: null,
      size: null,
      ref: null,
      occurrences: 1,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      sourceTurnId: null,
      sourceCallId: null,
      sourceMessageSeq: 3,
      ...extra,
    });
    const model = build({
      sources: [
        source("resource", "Angebot 2026-031", { context: "Mail · 03.11." }),
        source("resource", "Entwurf", { ref: { type: "assistant.artifact", id: "x" } }),
        source("web", "Stundensätze"),
        source("activity", "Gesucht", { context: "Websuche · 4 Treffer" }),
      ],
      sourceCount: 4,
    });
    expect(model.sources.cloud.map((row) => [row.title, row.meta])).toEqual([["Angebot 2026-031", "Mail · 03.11."]]);
    expect(model.sources.web.map((row) => [row.title, row.meta])).toEqual([
      ["Stundensätze", "handwerk-preise.de"],
      ["Gesucht", "Websuche · 4 Treffer"],
    ]);
  });
});

describe("the side panel's cookie", () => {
  test("keeps width and fold, bounded to the mockup's 280–560 px", () => {
    expect(serializeChatPanelLayout({ width: 460, collapsed: true })).toBe("460.c");
    expect(parseChatPanelLayout("460.c")).toEqual({ width: 460, collapsed: true });
    expect(parseChatPanelLayout("900")).toEqual({ width: 560, collapsed: false });
    expect(parseChatPanelLayout("abc")).toEqual({ width: 384, collapsed: false });
    expect(readChatPanelCookie("theme=dark; assistant_chat_panel=300; other=1")).toEqual({ width: 300, collapsed: false });
    expect(readChatPanelCookie(undefined)).toEqual({ width: 384, collapsed: false });
  });
});
