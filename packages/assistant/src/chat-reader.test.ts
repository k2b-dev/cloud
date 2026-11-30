import { expect, test } from "bun:test";
import type { AiConversation, AiConversationService, AiConversationSource, AiProject, AiStoredMessage } from "@k2b/cloud/ai";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { capabilityResultSchema, resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { assistantCapabilities } from "./capabilities";
import { testIdentity } from "./chat-code/test-identity";
import { CHAT_PREVIEW_LIMITS, ChatReadDataSchema, readAssistantChat } from "./chat-reader";

const chat: AiConversation = {
  id: "internal-chat",
  shortId: "Chat01",
  title: "Zahlungserinnerung für Rechnung 2026-118",
  titleSource: "user",
  description: "",
  descriptionSource: "user",
  keywords: [],
  pinnedAt: null,
  archivedAt: null,
  done: false,
  isDone: false,
  lastUsedAt: "2026-11-27T15:40:00Z",
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  projectId: "internal-project",
  draft: { content: [], revision: 0, updatedAt: null },
  createdByUserId: "owner",
  createdAt: "2026-11-27T15:00:00Z",
  updatedAt: "2026-11-27T15:40:00Z",
};
const stored = (seq: number, message: AiStoredMessage["message"]): AiStoredMessage => ({
  id: `message-${seq}`,
  shortId: `Msg${seq}`,
  conversationId: chat.id,
  seq,
  kind: "message",
  message,
  loopId: null,
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta: null,
  createdAt: "2026-11-27T15:00:00Z",
});
const source = (patch: Partial<AiConversationSource>): AiConversationSource => ({
  kind: "result",
  key: patch.key ?? "k",
  title: "Result",
  preview: null,
  icon: "ti ti-file",
  href: null,
  path: null,
  mediaType: null,
  size: null,
  ref: null,
  occurrences: 1,
  firstSeenAt: "2026-11-27T15:10:00Z",
  lastSeenAt: "2026-11-27T15:20:00Z",
  sourceTurnId: null,
  sourceCallId: null,
  sourceMessageSeq: null,
  ...patch,
});
const project = { id: "internal-project", shortId: "Proj01", name: "Buchhaltung" } as AiProject;

const fixture = (options: { messages?: AiStoredMessage[]; projectVisible?: boolean; sources?: AiConversationSource[] } = {}) => {
  const calls: { method: string; input: unknown }[] = [];
  const store: Pick<AiConversationService, "getConversationByShortId" | "listMessagesPage" | "listConversationSources"> = {
    getConversationByShortId: async (input) => {
      calls.push({ method: "chat", input });
      return input.shortId === chat.shortId && input.ownerUserId === chat.createdByUserId ? chat : null;
    },
    listMessagesPage: async (input) => {
      calls.push({ method: "messages", input });
      return {
        messages: options.messages ?? [
          stored(1, { role: "user", content: [{ type: "text", text: "Bitte die Zahlungserinnerung vorbereiten" }] }),
          stored(2, {
            role: "assistant",
            content: [
              { type: "text", text: "Ich habe die Zahlungserinnerung als **Entwurf** vorbereitet." },
              { type: "tool_call", id: "c1", name: "mail_draft", args: {} },
            ],
          }),
          stored(3, { role: "tool_result", callId: "c1", name: "mail_draft", result: { secret: "tool output" }, isError: false }),
        ],
        hasMore: false,
      };
    },
    listConversationSources: async (input) => {
      calls.push({ method: "sources", input });
      return {
        sources: options.sources ?? [
          source({ key: "/Mahnung.pdf", title: "Mahnung.pdf", path: "/Mahnung.pdf" }),
          source({ key: "chart", title: "Offene Posten", lastSeenAt: "2026-11-27T15:30:00Z" }),
          source({ key: "app", title: "Fremde App", ref: { type: "code.app", id: "App001" } }),
        ],
        total: 3,
      };
    },
  };
  const projects = {
    get: async (projectId: string, subject: unknown) => {
      calls.push({ method: "project", input: { projectId, subject } });
      return options.projectVisible === false ? null : project;
    },
  };
  return { calls, store, projects };
};
const owner = { ...testIdentity("owner"), locale: "de" };

test("the chat reader shows the person's own chat with its project, Gustav's latest answer, and what it delivered", async () => {
  const { calls, store, projects } = fixture();
  const result = await readAssistantChat({ id: chat.shortId }, owner, store, projects, "Europe/Berlin");
  if (!result.ok) throw new Error("Expected the owner's chat");
  expect(capabilityResultSchema(ChatReadDataSchema).safeParse(result.data).success).toBeTrue();
  assertResourceOpenLink(result.data);
  expect(result.data.links).toEqual([{ rel: "open", href: "/app/assistant?conversation=Chat01" }]);
  const view = bindView(result.data.view, result.data.data);
  validateBlocks(view.blocks, "preview", { appId: "assistant", appPrefixes: ["/app/assistant"], envelope: result.data });
  expect(view.blocks).toEqual([
    {
      kind: "Detail",
      title: "Chat",
      items: [
        { label: "Projekt", value: "Buchhaltung" },
        // 15:40 UTC is 16:40 in the installation's zone.
        { label: "Zuletzt", value: "27.11.2026, 16:40" },
      ],
    },
    {
      kind: "Section",
      title: "Letzte Antwort",
      children: [{ kind: "Text", format: "markdown", text: "Ich habe die Zahlungserinnerung als **Entwurf** vorbereitet." }],
    },
    {
      kind: "Table",
      title: "Ergebnisse im Chat",
      columns: [
        { path: ["title"], label: "Was" },
        { path: ["kind"], label: "Art" },
        { path: ["lastSeenAt"], label: "Zuletzt", type: "date" },
      ],
      rows: [
        { title: "Mahnung.pdf", kind: "Datei", lastSeenAt: "2026-11-27T15:20:00Z" },
        { title: "Offene Posten", kind: "Darstellung", lastSeenAt: "2026-11-27T15:30:00Z" },
      ],
    },
  ]);
  // Tool output never reaches the preview; a result naming another app's object waits for a name read for the viewer.
  expect(JSON.stringify(result.data)).not.toContain("tool output");
  expect(JSON.stringify(result.data)).not.toContain("Fremde App");
  // Every read is bounded and asks the project with the person's own identity.
  expect(calls).toContainEqual({ method: "messages", input: { conversationId: chat.id, limit: CHAT_PREVIEW_LIMITS.messages } });
  expect(calls).toContainEqual({
    method: "sources",
    input: { conversationId: chat.id, kinds: ["result"], limit: CHAT_PREVIEW_LIMITS.resultWindow },
  });
  expect(calls).toContainEqual({ method: "project", input: { projectId: chat.projectId, subject: owner } });
});

test("another person's chat, an unknown chat, and a service account read as not found or forbidden, without content", async () => {
  const { calls, store, projects } = fixture();
  for (const [id, context] of [
    [chat.shortId, { ...testIdentity("someone-else"), locale: "en" }],
    ["Gone01", owner],
  ] as const) {
    const result = await readAssistantChat({ id }, context, store, projects, "UTC");
    expect(result.ok).toBeFalse();
    if (result.ok) continue;
    expect(result.error.code).toBe("NOT_FOUND");
  }
  const agent = { ...owner, accessSubject: { type: "service_account" as const, serviceAccountId: "agent" } };
  const refused = await readAssistantChat({ id: chat.shortId }, agent, store, projects, "UTC");
  expect(refused.ok).toBeFalse();
  // Only the owner lookup ran; no messages, sources or project of a chat the caller may not read.
  expect(calls.map((call) => call.method)).toEqual(["chat", "chat"]);
});

test("a project the person can no longer read is left out; a chat without an answer shows no answer section", async () => {
  const { store, projects } = fixture({
    projectVisible: false,
    messages: [stored(1, { role: "user", content: [{ type: "text", text: "Hallo" }] })],
  });
  const result = await readAssistantChat({ id: chat.shortId }, owner, store, projects, "UTC");
  if (!result.ok) throw new Error("Expected the owner's chat");
  expect(result.data.data.project).toBeNull();
  const kinds = bindView(result.data.view, result.data.data).blocks.map((block) => block.kind);
  expect(kinds).toEqual(["Detail", "Table"]);
  expect(JSON.stringify(result.data)).not.toContain("Buchhaltung");
});

test("results that name another app's object never push the chat's own results out of the table", async () => {
  const foreign = Array.from({ length: 8 }, (_, index) =>
    source({ key: `app${index}`, title: `Fremd ${index}`, ref: { type: "code.app", id: `App00${index}` } }),
  );
  const own = Array.from({ length: 7 }, (_, index) => source({ key: `/f${index}.pdf`, title: `f${index}.pdf`, path: `/f${index}.pdf` }));
  const { store, projects } = fixture({ sources: [...foreign, ...own] });
  const result = await readAssistantChat({ id: chat.shortId }, owner, store, projects, "UTC");
  if (!result.ok) throw new Error("Expected the owner's chat");
  // Filtered first, then the newest five of the chat's own results.
  expect(result.data.data.results.map((entry) => entry.title)).toEqual(["f0.pdf", "f1.pdf", "f2.pdf", "f3.pdf", "f4.pdf"]);
  expect(JSON.stringify(result.data)).not.toContain("Fremd");
});

test("a long answer stays a bounded preview", async () => {
  const { store, projects } = fixture({
    messages: [stored(1, { role: "assistant", content: [{ type: "text", text: "x".repeat(10_000) }] })],
  });
  const result = await readAssistantChat({ id: chat.shortId }, owner, store, projects, "UTC");
  if (!result.ok) throw new Error("Expected the owner's chat");
  expect(result.data.data.latestAnswer).toHaveLength(CHAT_PREVIEW_LIMITS.answerChars);
});

test("the chat type names chat.read as its reader, so the search preview reads chats", () => {
  const manifest = compileCapabilityManifest("assistant", assistantCapabilities);
  expect(resolveCapabilityResourceReader(manifest, { type: "assistant.chat", id: "Chat01" })?.localId).toBe("chat.read");
});
