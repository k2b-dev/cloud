import type { AiConversation, AiConversationDraft, AiDraftUpload, AiPeopleModels, AiStoredMessage } from "@k2b/cloud/ai";

const now = "2026-10-21T12:00:00.000Z";
const models: AiPeopleModels["options"] = [
  { id: "standard", label: "Standard", description: "", icon: { kind: "mark", text: "AI", color: "0" }, classes: ["balanced"] },
];

/** The approved AI area prototype's catalog: four classes and two models outside them; `?models=v9`. */
const classModels = (state: string | null): Pick<AiPeopleModels, "classes" | "options"> => {
  const mark = (text: string, color: string) => ({ kind: "mark" as const, text, color });
  const budget = { code: "budget_exhausted" as const, resetsAt: "2026-11-02T00:00:00.000Z" };
  const options: AiPeopleModels["options"] = [
    {
      id: "mistral-small",
      label: "Mistral Small",
      description: "Kurze Antworten, schnell",
      icon: mark("CO", "#0f766e"),
      classes: ["fast"],
    },
    {
      id: "gpt-oss-120b",
      label: "GPT-OSS",
      variantLabel: "Ausgewogen",
      description: "Für die meisten Aufgaben",
      icon: mark("CO", "#0f766e"),
      classes: ["balanced"],
    },
    {
      id: "gpt-oss-120b:gruendlich",
      label: "GPT-OSS",
      variantLabel: "Gründlich",
      description: "Für komplexe Aufgaben",
      icon: mark("CO", "#0f766e"),
      classes: ["thorough"],
    },
    {
      id: "claude:maximal",
      label: "Claude",
      variantLabel: "Maximal",
      description: "Lange Texte und Code",
      icon: mark("OR", "#6d28d9"),
      classes: ["maximum"],
      ...(state === "budget" ? { unavailable: budget } : {}),
    },
    { id: "gemini-flash", label: "Gemini Flash", description: "Schnell bei Bildern", icon: mark("OR", "#6d28d9"), classes: [] },
    {
      id: "qwen",
      label: "Qwen",
      variantLabel: "Gründlich",
      description: "Wenn Inhalte im Haus bleiben sollen",
      icon: mark("RE", "#475569"),
      classes: [],
    },
  ];
  const classes: AiPeopleModels["classes"] = [
    { class: "fast", variantId: "mistral-small" },
    { class: "balanced", variantId: "gpt-oss-120b" },
    { class: "thorough", variantId: "gpt-oss-120b:gruendlich" },
    ...(state === "unassigned"
      ? []
      : [{ class: "maximum" as const, variantId: "claude:maximal", ...(state === "budget" ? { unavailable: budget } : {}) }]),
  ];
  if (state === "empty") return { classes: [], options: [] };
  return { classes, options };
};

const conversation = (id: string): AiConversation => ({
  id,
  shortId: id,
  title: "Project planning",
  titleSource: "user",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: now,
  archivedAt: null,
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  createdByUserId: "fixture-user",
  createdAt: now,
  updatedAt: now,
});

const conflict = () => Response.json({ message: "The text changed on another device.", code: "draft_conflict" }, { status: 409 });

type DraftContent = AiConversationDraft["content"];
type StoredUpload = { file: AiDraftUpload; bytes: Uint8Array<ArrayBuffer> };
const uploadsOf = (content: DraftContent) => content.filter((part) => part.type === "upload");
const sameFile = (left: AiDraftUpload, right: AiDraftUpload) =>
  left.id === right.id && left.name === right.name && left.mediaType === right.mediaType && left.size === right.size;

/** Synthetic HTTP data only. The browser renders the real workspace and controller. */
export function assistantPanelFixture() {
  const conversations = new Map<string, AiConversation>();
  const drafts = new Map<string, AiConversationDraft>();
  const draftOf = (id: string): AiConversationDraft => drafts.get(id) ?? { content: [], revision: 0, updatedAt: null };
  /** The files of the person's drafts by chat and ID. A message takes its files along. */
  const files = new Map<string, Map<string, StoredUpload>>();
  const filesOf = (id: string) => files.get(id) ?? files.set(id, new Map()).get(id)!;
  /** As Core: whoever names a file newly names its ID, name, type and size. `before` is the stored draft. */
  const missingFile = (id: string, content: DraftContent, before: DraftContent = []) => {
    const missing = uploadsOf(content).find((named) => {
      if (uploadsOf(before).some((known) => sameFile(known, named))) return false;
      const stored = filesOf(id).get(named.id);
      return !stored || !sameFile(stored.file, named);
    });
    return missing && Response.json({ message: `${missing.name} is no longer there.`, code: "draft_file_missing" }, { status: 400 });
  };
  const answerFiles = async (request: Request, id: string, [fileId, content]: string[]) => {
    if (!fileId) return Response.json({ files: [...filesOf(id).values()].map(({ file }) => file) });
    if (request.method === "PUT") {
      uploads++;
      const sent = (await request.formData()).get("file");
      if (!(sent instanceof File)) return Response.json({ message: "Missing 'file' field" }, { status: 400 });
      const file = { id: fileId, name: sent.name, mediaType: sent.type, size: sent.size };
      const bytes = await sent.bytes();
      await uploadGate;
      const known = filesOf(id).get(fileId);
      if (known && !sameFile(known.file, file)) return Response.json({ message: "This ID stands for another file." }, { status: 400 });
      filesOf(id).set(fileId, { file, bytes });
      return Response.json({ file });
    }
    const stored = filesOf(id).get(fileId);
    if (!stored) return Response.json({ message: "This file is no longer there.", code: "draft_file_missing" }, { status: 404 });
    if (content) return new Response(stored.bytes, { headers: { "content-type": stored.file.mediaType } });
    if (uploadsOf(draftOf(id).content).some((named) => named.id === fileId))
      return Response.json({ message: "The text in the input still names this file.", code: "draft_file_in_use" }, { status: 409 });
    filesOf(id).delete(fileId);
    return Response.json({ deleted: true });
  };
  /** What each key became, as the server keeps it. */
  const sends = new Map<string, unknown>();
  const messages = new Map<string, AiStoredMessage[]>();
  const creations = new Map<string, string>();
  const requests: { path: string; body: unknown }[] = [];
  let submitted = 0;
  let lostCreate = false;
  let lostSend = false;
  let rejectSend = false;
  let uploads = 0;
  let createGate: Promise<void> | undefined;
  let sendGate: Promise<void> | undefined;
  let statusDenied = false;
  let creationDenied = 0;
  const running = new Set<string>();
  const queues = new Map<string, { conversationId: string; content: DraftContent }>();
  let uploadGate: Promise<void> | undefined;
  const reset = () => {
    conversations.clear();
    drafts.clear();
    files.clear();
    sends.clear();
    messages.clear();
    creations.clear();
    submitted = 0;
    requests.length = 0;
    lostCreate = false;
    lostSend = false;
    rejectSend = false;
    uploads = 0;
    uploadGate = undefined;
    createGate = undefined;
    sendGate = undefined;
    statusDenied = false;
    creationDenied = 0;
    running.clear();
    queues.clear();
  };
  const detail = (id: string) => ({
    conversation: conversations.get(id)!,
    messages: messages.get(id) ?? [],
    activeTurn: running.has(id)
      ? {
          turnId: "fixture-running",
          attempt: 1,
          seq: 1,
          status: "running" as const,
          blocks: [],
          modelId: "standard",
          createdAt: now,
        }
      : null,
    timeline: [],
    hasMoreMessages: false,
  });
  const snapshot = (url: URL) => {
    const id = url.searchParams.get("conversation");
    return {
      embedded: url.pathname.includes("/panel"),
      userId: "fixture-user",
      cloudUrl: url.origin,
      status: {
        ok: true,
        enabled: true,
        status: "ok" as const,
        selection:
          url.searchParams.get("models") === "v9" && url.searchParams.get("state") === "budget" ? { class: "maximum" as const } : null,
        effectiveDefault: { class: "balanced" as const },
        classes: [],
        visionModelConfigured: false,
        error: null,
        options: models,
        ...(url.searchParams.get("models") === "v9" ? classModels(url.searchParams.get("state")) : {}),
      },
      models,
      selection: null,
      timeZone: "UTC",
      renderedAt: now,
      initialLiveCursor: "s6t.cloud-live-core.0",
      initialConversations: [...conversations.values()],
      initialQuestions: { items: [], count: 0 },
      initialDoneCount: 0,
      initialConversationId: id,
      initialArtifactPath: null,
      initialDetail: id ? detail(id) : null,
      initialDraft: id ? draftOf(id) : null,
      initialContext: null,
      approvals: { page: { items: [], nextCursor: null, count: 0, elsewhere: 0 }, open: false },
    };
  };
  const respond = async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url),
      path = url.pathname;
    if (request.method === "POST" || request.method === "PUT")
      requests.push({
        path,
        body: await request
          .clone()
          .json()
          .catch(() => null),
      });
    if (path === "/api/assistant/workspace/sidebar")
      return Response.json({ conversations: [...conversations.values()], doneCount: 0, questions: { items: [], count: 0 } });
    if (path === "/api/approvals") return Response.json({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
    if (!path.startsWith("/api/ai/")) return null;
    if (path === "/api/ai/conversations" && request.method === "POST") {
      if (creationDenied) return Response.json({ message: "Creation unavailable" }, { status: creationDenied });
      const input = await request.json();
      let id = creations.get(input.requestId);
      if (!id) {
        id = `Chat2${"23456789"[conversations.size]}`;
        conversations.set(id, conversation(id));
        creations.set(input.requestId, id);
      }
      if (lostCreate) {
        lostCreate = false;
        return new Response("Lost creation response", { status: 502 });
      }
      await createGate;
      return Response.json(conversations.get(id));
    }
    const match = /^\/api\/ai\/conversations\/([^/]+)(.*)$/.exec(path);
    if (!match) return Response.json([]);
    const id = match[1]!,
      suffix = match[2]!,
      chat = conversations.get(id);
    if (!chat) return Response.json({ message: "Not found" }, { status: 404 });
    if (statusDenied && (!suffix || suffix.startsWith("/sends/") || suffix === "/queue"))
      return Response.json({ message: "Access denied" }, { status: 403 });
    if (suffix === "/queue")
      return Response.json(
        [...queues].filter(([, q]) => q.conversationId === id).map(([id, q]) => ({ id, content: q.content, failed: false })),
      );
    if (suffix.startsWith("/draft/files")) return answerFiles(request, id, suffix.split("/").slice(3));
    if (suffix === "/dictations") return Response.json({ items: [], nextCursor: null });
    if (suffix === "/stream") return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (suffix === "/draft" && request.method === "PUT") {
      const body = await request.json();
      if (body.expectedRevision !== draftOf(id).revision) return conflict();
      const refused = missingFile(id, body.content, draftOf(id).content);
      if (refused) return refused;
      drafts.set(id, { content: body.content, revision: draftOf(id).revision + 1, updatedAt: now });
    }
    if (suffix === "/draft") return Response.json(draftOf(id));
    if (suffix === "/turns" && request.method === "POST") {
      await sendGate;
      const body = await request.json();
      if (rejectSend) {
        rejectSend = false;
        return new Response("Request lost before acceptance", { status: 502 });
      }
      if (sends.has(body.key)) return Response.json(sends.get(body.key));
      if (!body.content && body.draftRevision !== draftOf(id).revision) return conflict();
      const content: DraftContent = body.content ?? draftOf(id).content;
      const refused = missingFile(id, content);
      if (refused) return refused;
      if (!body.content) drafts.set(id, { content: [], revision: draftOf(id).revision + 1, updatedAt: now });
      for (const { id: fileId } of uploadsOf(content))
        if (!uploadsOf(draftOf(id).content).some((named) => named.id === fileId)) filesOf(id).delete(fileId);
      if (body.queue) {
        const queued = { queued: true, id: `queued-${queues.size + 1}` };
        queues.set(queued.id, { conversationId: id, content });
        sends.set(body.key, queued);
        if (lostSend) {
          lostSend = false;
          return new Response("Lost queue response", { status: 502 });
        }
        return Response.json(queued);
      }
      const seq = (messages.get(id)?.length ?? 0) + 1;
      const message: AiStoredMessage = {
        id: `Msg${seq}`,
        shortId: `Msg${seq}`,
        conversationId: id,
        seq,
        kind: "message",
        message: { role: "user", content: content.filter((part) => part.type === "text") },
        loopId: `Turn${seq}`,
        modelId: "standard",
        providerModel: "standard",
        usage: null,
        stopReason: null,
        loopAggregate: null,
        loopDoneReason: null,
        compactedAt: null,
        meta: { sendKey: body.key },
        createdAt: now,
      };
      const reply: AiStoredMessage = {
        ...message,
        id: `Msg${seq + 1}`,
        shortId: `Msg${seq + 1}`,
        seq: seq + 1,
        meta: null,
        message: { role: "assistant", content: [{ type: "text", text: "The project plan is ready for your review." }] },
      };
      messages.set(id, [...(messages.get(id) ?? []), message, reply]);
      const turn = { message, turn: { id: message.loopId, modelId: "standard" } };
      sends.set(body.key, turn);
      submitted++;
      if (lostSend) {
        lostSend = false;
        return new Response("Lost turn response", { status: 502 });
      }
      return Response.json(turn);
    }
    if (suffix.startsWith("/sends/")) return Response.json({ sent: sends.get(suffix.split("/").at(-1)!) ?? null });
    if (!suffix) return Response.json(detail(id));
    return Response.json([]);
  };
  return {
    requests,
    addConversation: (id: string, title = "Project planning") => {
      const chat = conversation(id);
      chat.title = title;
      conversations.set(id, chat);
      return chat;
    },
    /** One earlier question and answer, so the chat opens as an ongoing conversation instead of the empty start. */
    addExchange: (id: string) => {
      const message = (seq: number, role: "user" | "assistant", text: string): AiStoredMessage => ({
        id: `Msg${seq}`,
        shortId: `Msg${seq}`,
        conversationId: id,
        seq,
        kind: "message",
        message: { role, content: [{ type: "text", text }] },
        loopId: "Turn1",
        modelId: "standard",
        providerModel: "standard",
        usage: null,
        stopReason: null,
        loopAggregate: null,
        loopDoneReason: null,
        compactedAt: null,
        meta: null,
        createdAt: now,
      });
      messages.set(id, [message(1, "user", "What is open in the project plan?"), message(2, "assistant", "Two review steps are open.")]);
    },
    run: (id: string) => {
      running.add(id);
      conversations.get(id)!.runStatus = "running";
    },
    denyCreate: (status = 503) => {
      creationDenied = status;
    },
    denyStatus: () => {
      statusDenied = true;
    },
    queued: () => queues.size,
    holdSend: () => {
      let release!: () => void;
      sendGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    holdCreate: () => {
      let release!: () => void;
      createGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    snapshot,
    respond,
    reset,
    conversations,
    draftOf,
    submitted: () => submitted,
    loseCreate: () => {
      lostCreate = true;
    },
    loseSend: () => {
      lostSend = true;
    },
    rejectSend: () => {
      rejectSend = true;
    },
    uploads: () => uploads,
    /** The files of the person's draft in a chat, as the server stored them. */
    draftFiles: (id: string) => [...filesOf(id).values()].map(({ file }) => file),
    holdUpload: () => {
      let release!: () => void;
      uploadGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}
