import { afterEach, describe, expect, jest, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { hasAppActions } from "../../browser/app-actions";
import { AI_TURN_LEASE_MS, type AiStreamSseEvent, type AiTurnBlock, type AiTurnSnapshot } from "../protocol";
import type { AiConversation, AiConversationDraft, AiConversationTimelineEntry, AiStoredMessage } from "../types";
import { __aiControllerTest, createAiChatController } from "./controller";
import type { AiChatProjection } from "./projection";
import { type AiConversationStreamTransport, AiStreamError } from "./transport";

const {
  claimFrontendCall,
  conversationRunError,
  failSteerBlock,
  isActiveConversationLoading,
  isCurrentStreamSession,
  projectionForConversationOpen,
  reconcileSteerBlocks,
  runErrorFromEvent,
  turnShowsError,
  settleFrontendCall,
  isComposerDraftSendable,
} = __aiControllerTest;

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("AI controller view level", () => {
  test("every read of a chat names the level of the page", async () => {
    const levels: Record<string, string | null> = {};
    const [first, second] = [conversation("Chat01"), conversation("Chat02")];
    const newest: AiStoredMessage = {
      id: "m2",
      shortId: "m2",
      conversationId: "Chat02",
      seq: 2,
      kind: "message",
      message: { role: "user", content: [{ type: "text", text: "Rent" }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: null,
      createdAt: "2026-10-07T10:00:00Z",
    };
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(request), "http://cloud.test").pathname;
        levels[path] = new Headers(init?.headers).get("x-cloud-view-level");
        if (path.endsWith("/messages")) return Response.json({ messages: [], hasMore: false });
        return Response.json({ conversation: second, messages: [newest], activeTurn: null, hasMoreMessages: true });
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: first.id,
        initialDetail: { conversation: first, messages: [], activeTurn: null },
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    try {
      await controller.openConversation(second.id);
      await controller.loadOlderMessages();
      expect(levels["/api/ai/conversations/Chat02"]).toBe("3");
      expect(levels["/api/ai/conversations/Chat02/messages"]).toBe("3");
    } finally {
      dispose();
    }
  });
});

describe("AI controller choice submission", () => {
  test.each([201, 409])("posts the choice event and reports its result (%s)", async (status) => {
    const posts: { path: string; body: unknown }[] = [];
    const current = conversation("Chat01");
    let reloads = 0;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path.endsWith("/choices")) {
          posts.push({ path, body: JSON.parse(String(init?.body)) });
          expect(init?.method).toBe("POST");
          return status === 201
            ? Response.json({ turn: { id: "Turn02" } }, { status })
            : Response.json({ code: "choice_closed", message: "Choice is closed" }, { status });
        }
        reloads += 1;
        return Response.json({ conversation: current, messages: [], activeTurn: null });
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    try {
      expect(await controller.submitChoice({ turnId: "Turn01", toolCallId: "call" }, "category", ["jug"])).toBe(status === 201);
      expect(posts).toEqual([
        {
          path: "/api/ai/conversations/Chat01/choices",
          body: { turnId: "Turn01", toolCallId: "call", blockId: "category", ids: ["jug"] },
        },
      ]);
      expect(reloads).toBe(status === 201 ? 1 : 0);
      expect(controller.error()).toBe(status === 201 ? null : "Choice is closed");
    } finally {
      dispose();
    }
  });
});

describe("AI controller form submission", () => {
  test.each(["done", "invalid", "expired", "unknown"] as const)(
    "transports only issued identity and values, and recovers %s",
    async (status) => {
      const current = conversation("Chat01");
      const posts: unknown[] = [];
      let reloads = 0;
      globalThis.fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          if (String(request).endsWith("/forms")) {
            posts.push(JSON.parse(String(init?.body)));
            if (status === "unknown") throw new TypeError("Connection lost after admission");
            return Response.json(status === "invalid" ? { status, errors: { title: "required" } } : { status });
          }
          reloads++;
          return Response.json({ conversation: current, messages: [], activeTurn: null });
        },
        { preconnect: originalFetch.preconnect },
      );
      let dispose!: () => void;
      const controller = createRoot((cleanup) => {
        dispose = cleanup;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: noDraft,
          streamTransport: { subscribe: () => ({ close() {} }) },
        });
      });
      try {
        const reply = await controller.submitForm({ turnId: "Trn234", toolCallId: "call" }, "item", { title: "New" });
        expect(reply).toEqual(status === "invalid" ? { status, errors: { title: "required" } } : { status });
        expect(posts).toEqual([{ turnId: "Trn234", toolCallId: "call", blockId: "item", values: { title: "New" } }]);
        expect(reloads).toBe(status === "invalid" ? 0 : 1);
      } finally {
        dispose();
      }
    },
  );
  test("rejects concurrent browser sends while the first submission is in flight", async () => {
    const current = conversation("Chat01");
    let complete!: (response: Response) => void;
    let posts = 0;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL) => {
        if (String(request).endsWith("/forms")) {
          posts++;
          return new Promise<Response>((resolve) => {
            complete = resolve;
          });
        }
        return Response.json({ conversation: current, messages: [], activeTurn: null });
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    try {
      const first = controller.submitForm({ turnId: "Trn234", toolCallId: "call" }, "item", { title: "New" });
      expect(await controller.submitForm({ turnId: "Trn234", toolCallId: "call" }, "item", { title: "Other" })).toEqual({
        status: "failed",
      });
      complete(Response.json({ status: "done" }));
      expect(await first).toEqual({ status: "done" });
      expect(posts).toBe(1);
    } finally {
      dispose();
    }
  });
});

describe("AI controller draft submission", () => {
  test("sends a draft containing only a Cloud resource", () => {
    expect(isComposerDraftSendable({ resources: [{ ref: { type: "mail.message", id: "m1" } }] })).toBe(true);
  });

  test("sends a draft containing only an already uploaded file", () => {
    expect(isComposerDraftSendable({ storedFiles: [{ path: "/notes.txt", mediaType: "text/plain", size: 5, version: 1 }] })).toBe(true);
  });

  test("shares one conversation creation across concurrent draft saves", async () => {
    let resolveCreate!: (response: Response) => void;
    const createResponse = new Promise<Response>((resolve) => {
      resolveCreate = resolve;
    });
    let createCalls = 0;
    let draftRevision = 0;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path === "/api/ai/conversations" && init?.method === "POST") {
          createCalls += 1;
          return createResponse;
        }
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") {
          return new Response(new ReadableStream());
        }
        if (path.endsWith("/draft") && init?.method === "PUT") {
          draftRevision += 1;
          const body = JSON.parse(String(init.body)) as { content: AiConversationDraft["content"] };
          return Response.json({ content: body.content, revision: draftRevision, updatedAt: null });
        }
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );

    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({ baseUrl: "/api/ai" });
    });
    const first = controller.saveDraft({ message: "First" });
    const second = controller.saveDraft({ message: "Second" });
    await Promise.resolve();
    expect(createCalls).toBe(1);

    resolveCreate(Response.json(conversation("created"), { status: 201 }));
    expect((await first)?.conversationId).toBe("created");
    expect((await second)?.conversationId).toBe("created");
    expect(createCalls).toBe(1);
    dispose();
  });

  test("recovering a creation in the background preserves a foreground chat open", async () => {
    let resolveDetail!: (response: Response) => void;
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const current = conversation("Current");
    const next = conversation("Next02");
    const recovered = conversation("Replay");
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path === "/api/ai/conversations" && init?.method === "POST") return Response.json(recovered, { status: 201 });
        if (path === "/api/ai/conversations/Next02") return detail;
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") return new Response(new ReadableStream());
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
      });
    });
    try {
      const opening = controller.openConversation(next.id);
      expect((await controller.createConversation({}, { activate: false }))?.id).toBe(recovered.id);
      expect(controller.activeConversationId()).toBe(next.id);
      resolveDetail(Response.json({ conversation: next, messages: [], activeTurn: null }));
      expect(await opening).toBe("opened");
      expect(controller.conversation()?.id).toBe(next.id);
      expect(controller.loadingConversation()).toBe(false);
    } finally {
      dispose();
    }
  });

  test("tells the conflict of a named revision, which sets no chat error, apart from another failed draft save", async () => {
    const answers = [
      () => Response.json({ message: "The text changed on another device.", code: "draft_conflict" }, { status: 409 }),
      () => Response.json({ message: "You can read this chat, but not write in it.", code: "draft_read_only" }, { status: 403 }),
      () => new Response("Bad Gateway", { status: 502 }),
      () => Response.json({ content: [], revision: 5, updatedAt: null }),
    ];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path === "/api/ai/conversations" && init?.method === "POST") return Response.json(conversation("created"), { status: 201 });
        if (path.endsWith("/draft"))
          return init?.method === "PUT"
            ? answers.shift()!()
            : Response.json({ content: [{ type: "text", text: "Written elsewhere" }], revision: 4, updatedAt: null });
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") return new Response(new ReadableStream());
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({ baseUrl: "/api/ai" });
    });
    await controller.createConversation();

    expect(await controller.saveDraft({ conversationId: "created", expectedDraftRevision: 0, message: "Mine" })).toBeNull();
    expect(controller.draftSaveFailure("created")).toBe("conflict");
    expect(controller.error()).toBeNull();
    // Both texts can be shown at once, and the stored one is known to come from somewhere else.
    expect(controller.draftOf("created")).toMatchObject({ content: [{ text: "Written elsewhere" }], revision: 4 });
    expect(controller.ownDraftRevision("created")).toBe(0);

    expect(await controller.saveDraft({ conversationId: "created", message: "Mine" })).toBeNull();
    expect(controller.draftSaveFailure("created")).toBe("not_allowed");

    expect(await controller.saveDraft({ conversationId: "created", message: "Mine" })).toBeNull();
    expect(controller.draftSaveFailure("created")).toBe("failed");
    expect(controller.error()).toBe("Failed to save conversation draft");

    expect(await controller.saveDraft({ conversationId: "created", message: "Mine" })).not.toBeNull();
    expect(controller.draftSaveFailure("created")).toBeNull();
    dispose();
  });

  test("keeps the submitted draft and turn POST ahead of a queued empty autosave", async () => {
    const requests: string[] = [];
    let revision = 0;
    let resolveTurn!: (response: Response) => void;
    const turnResponse = new Promise<Response>((resolve) => {
      resolveTurn = resolve;
    });
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") {
          return new Response(new ReadableStream());
        }
        if (path.endsWith("/draft") && init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as { content: AiConversationDraft["content"] };
          requests.push(`PUT:${body.content.find((part) => part.type === "text")?.text ?? "empty"}`);
          revision += 1;
          return Response.json({ content: body.content, revision, updatedAt: null });
        }
        if (path.endsWith("/turns") && init?.method === "POST") {
          requests.push("POST");
          return turnResponse;
        }
        if (path.endsWith("/timeline")) return Response.json([]);
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );

    let dispose!: () => void;
    const current = conversation("current");
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
      });
    });
    const sending = controller.send({ message: "Sent" });
    const emptyAutosave = controller.saveDraft({});

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toEqual(["PUT:Sent", "POST"]);

    resolveTurn(
      Response.json({
        turn: {
          id: "turn-1",
          shortId: "tRn234",
          conversationId: current.id,
          status: "running",
          attempt: 0,
          modelId: null,
          createdAt: "2026-07-11T00:00:00.000Z",
          completedAt: null,
          error: null,
        },
        message: {
          id: "message-1",
          shortId: "mSg234",
          conversationId: current.id,
          seq: 1,
          kind: "message",
          message: { role: "user", content: [{ type: "text", text: "Sent" }] },
          loopId: null,
          modelId: null,
          providerModel: null,
          usage: null,
          stopReason: null,
          loopAggregate: null,
          loopDoneReason: null,
          compactedAt: null,
          meta: null,
          createdAt: "2026-07-11T00:00:00.000Z",
        },
      }),
    );
    expect(await sending).toBe(true);
    await emptyAutosave;
    expect(requests).toEqual(["PUT:Sent", "POST", "PUT:empty"]);
    dispose();
  });

  for (const finishBeforeAck of [false, true])
    test.skipIf(isServer)(`keeps a first send visible through upload and confirmation (early finish: ${finishBeforeAck})`, async () => {
      const current = conversation("new-chat");
      let emit!: Parameters<AiConversationStreamTransport["subscribe"]>[0]["onEvent"];
      let finishUpload!: (response: Response) => void;
      let finishTurn!: (response: Response) => void;
      const upload = new Promise<Response>((resolve) => {
        finishUpload = resolve;
      });
      const turn = new Promise<Response>((resolve) => {
        finishTurn = resolve;
      });
      globalThis.fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const path = String(request);
          if (path.includes("/draft/files/") && init?.method === "PUT") return upload;
          if (path.endsWith("/draft") && init?.method === "PUT") return Response.json({ content: [], revision: 1, updatedAt: null });
          if (path.endsWith("/turns") && init?.method === "POST") return turn;
          if (path.endsWith("/timeline")) return Response.json([]);
          return Response.json({});
        },
        { preconnect: originalFetch.preconnect },
      );
      let dispose!: () => void;
      const controller = createRoot((cleanup) => {
        dispose = cleanup;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: noDraft,
          streamTransport: {
            subscribe: (input) => {
              emit = input.onEvent;
              return { close() {} };
            },
          },
        });
      });
      const sending = controller.send({ message: "Analyze", files: [new File(["a,b"], "demo.csv", { type: "text/csv" })] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(controller.messages()).toHaveLength(1);
      emit({ type: "state", conversation: current, messages: [], activeTurn: null });
      expect(controller.messages()).toHaveLength(1);
      finishUpload(Response.json({ file: { id: crypto.randomUUID(), name: "demo.csv", size: 3, mediaType: "text/csv" } }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const pending = controller.messages()[0]!;
      const saved = { ...pending, id: "saved", shortId: "saved", loopId: "turn-1", meta: { ...pending.meta } };
      emit({ type: "state", conversation: current, messages: [saved], activeTurn: null });
      expect(controller.messages()).toHaveLength(1);
      if (finishBeforeAck)
        emit({
          v: 1,
          type: "turn_finished",
          conversationId: current.id,
          turnId: "turn-1",
          attempt: 1,
          seq: 1,
          status: "completed",
          error: null,
        });
      finishTurn(Response.json({ message: saved, turn: { id: "turn-1", modelId: null } }));
      expect(await sending).toBe(true);
      expect(controller.activeTurn()?.status ?? null).toBe(finishBeforeAck ? null : "running");
      emit({ type: "state", conversation: current, messages: finishBeforeAck ? [saved] : [], activeTurn: null });
      expect(controller.messages().map((message) => message.id)).toEqual(["saved"]);
      dispose();
    });

  for (const stored of ["", "Analyze"])
    test.skipIf(isServer)(`a file that uploads does not hold back the words (${stored ? "stored before" : "not stored yet"})`, async () => {
      const current = conversation("new-chat");
      const saves: string[] = [];
      let finishUpload!: (response: Response) => void;
      const upload = new Promise<Response>((resolve) => {
        finishUpload = resolve;
      });
      const parts = (text: string) => (text ? [{ type: "text" as const, text }] : []);
      globalThis.fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const path = String(request);
          if (path.includes("/draft/files/") && init?.method === "PUT") return upload;
          if (path.endsWith("/draft") && init?.method === "PUT") {
            const body = JSON.parse(String(init.body)) as { expectedRevision: number; content: AiConversationDraft["content"] };
            saves.push(
              `${body.expectedRevision}: ${body.content.map((part) => (part.type === "text" ? part.text : part.type)).join(" + ")}`,
            );
            return Response.json({ content: body.content, revision: body.expectedRevision + 1, updatedAt: null });
          }
          return Response.json({ message: "Refused" }, { status: 422 });
        },
        { preconnect: originalFetch.preconnect },
      );
      let dispose!: () => void;
      const controller = createRoot((cleanup) => {
        dispose = cleanup;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: { content: parts(stored), revision: 1, updatedAt: null },
          streamTransport: { subscribe: () => ({ close() {} }) },
        });
      });
      const sending = controller.send({ message: "Analyze", files: [new File(["a,b"], "demo.csv", { type: "text/csv" })] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const words = stored ? [] : ["1: Analyze"];
      expect(saves).toEqual(words);
      finishUpload(Response.json({ file: { id: crypto.randomUUID(), name: "demo.csv", size: 3, mediaType: "text/csv" } }));
      expect(await sending).toBe(false);
      expect(saves).toEqual([...words, `${1 + words.length}: Analyze + upload`]);
      dispose();
    });

  test.skipIf(isServer)("keeps the key of a send after a lost response and asks the server for this key only", async () => {
    const current = conversation("own-chat");
    let reads = 0;
    let posts = 0;
    let saves = 0;
    let key = "";
    let accepted = false;
    let failRefresh = false;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path.endsWith("/draft")) {
          if (init?.method !== "PUT") return Response.json({ content: [], revision: accepted ? 8 : 7, updatedAt: null });
          saves++;
          return Response.json({ content: [{ type: "text", text: "One submission" }], revision: 7, updatedAt: null });
        }
        if (path.endsWith("/turns")) {
          posts++;
          key = JSON.parse(String(init?.body)).key;
          throw new Error("response lost after commit");
        }
        if (path.endsWith("/timeline")) return Response.json([]);
        if (path.endsWith(`/sends/${key}`)) return Response.json({ sent: accepted ? { turn: { id: "turn1" }, message: null } : null });
        if (path.endsWith("/own-chat")) {
          reads++;
          if (failRefresh) throw new Error("Refresh unavailable");
          return Response.json({
            conversation: current,
            messages: [
              {
                id: "saved",
                shortId: "saved",
                conversationId: current.id,
                seq: 1,
                kind: "message",
                message: { role: "user", content: [{ type: "text", text: "One submission" }] },
                meta: { sendKey: accepted ? key : "another send" },
              },
            ],
            activeTurn: null,
          });
        }
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    try {
      expect(await controller.send({ message: "One submission", expectedDraftRevision: 0 })).toBe(false);
      expect(controller.uncertainSubmissions()).toEqual({ "own-chat": key });
      expect(await controller.send({ message: "One submission" })).toBe(false);
      expect(await controller.saveDraft({ message: "Do not overwrite" })).toBeNull();
      expect(await controller.reconcileSubmission(current.id)).toBe("unknown");
      expect(controller.uncertainSubmissions()).toEqual({ "own-chat": key });
      accepted = true;
      failRefresh = true;
      expect(await controller.reconcileSubmission(current.id)).toBe("unknown");
      expect(controller.uncertainSubmissions()).toEqual({ "own-chat": key });
      expect(await controller.saveDraft({ message: "Still locked" })).toBeNull();
      failRefresh = false;
      expect(await controller.reconcileSubmission(current.id)).toBe("accepted");
      expect(controller.uncertainSubmissions()).toEqual({});
      expect(posts).toBe(1);
      expect(saves).toBe(1);
      expect(reads).toBeGreaterThan(0);
    } finally {
      dispose();
    }
  });

  test.skipIf(isServer)("explicit recovery retries only the frozen submission without another draft save", async () => {
    const current = conversation("retry-chat");
    const bodies: string[] = [];
    let saves = 0;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (path.endsWith("/draft")) {
          if (init?.method !== "PUT") return Response.json({ content: [], revision: 10, updatedAt: null });
          saves++;
          return Response.json({ content: [{ type: "text", text: "Only once" }], revision: 9, updatedAt: null });
        }
        if (path.endsWith("/turns")) {
          bodies.push(String(init?.body));
          if (bodies.length === 1) throw new Error("network disconnected before acceptance");
          return Response.json({ message: { id: "saved" }, turn: { id: "turn1" } });
        }
        if (path.includes("/sends/")) return Response.json({ sent: null });
        if (path.endsWith("/retry-chat"))
          return Response.json({
            conversation: current,
            messages: [],
            activeTurn: null,
          });
        return Response.json([]);
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    try {
      expect(await controller.send({ message: "Only once", model: { id: "chosen" }, expectedDraftRevision: 0 })).toBe(false);
      expect(await controller.retrySubmission(current.id)).toBe("accepted");
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toBe(bodies[0]);
      expect(JSON.parse(bodies[1]!)).toEqual({ key: expect.any(String), draftRevision: 9, model: { id: "chosen" } });
      expect(saves).toBe(1);
      expect(controller.uncertainSubmissions()).toEqual({});
    } finally {
      dispose();
    }
  });

  // The page kept the message with its key, and nobody could say whether the first attempt had arrived.
  for (const [what, answer] of [
    ["waits in the queue", { queued: true, id: "queued1" }],
    ["was answered", { turn: { id: "turn1", completedAt: "2026-01-01T00:00:00Z" }, message: { id: "saved" } }],
    ["has left the chat", { turn: { id: "turn1", completedAt: null }, message: null }],
  ] as const)
    test.skipIf(isServer)(`a repeated key whose first message ${what} counts as sent and shows the chat as it is`, async () => {
      const current = conversation("repeated-chat");
      const keys: string[] = [];
      globalThis.fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const path = String(request);
          if (path.endsWith("/turns")) {
            keys.push(JSON.parse(String(init?.body)).key);
            return Response.json(answer);
          }
          if (path.endsWith("/repeated-chat"))
            return Response.json({ conversation: { ...current, title: "As the server has it" }, messages: [], activeTurn: null });
          return Response.json([]);
        },
        { preconnect: originalFetch.preconnect },
      );
      let dispose!: () => void;
      const controller = createRoot((cleanup) => {
        dispose = cleanup;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: noDraft,
          streamTransport: { subscribe: () => ({ close() {} }) },
        });
      });
      try {
        const key = crypto.randomUUID();
        expect(await controller.send({ content: [{ type: "text", text: "Once" }], besideDraft: true, sendKey: key })).toBe(true);
        expect(keys).toEqual([key]);
        expect(controller.uncertainSubmissions()).toEqual({});
        expect(controller.conversation()?.title).toBe("As the server has it");
        expect([controller.messages(), controller.running(), controller.error()]).toEqual([[], false, null]);
      } finally {
        dispose();
      }
    });

  test("submits a Cloud resource without leaking the draft discriminator into its marker", async () => {
    let savedContent: AiConversationDraft["content"] = [];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") {
          return new Response(new ReadableStream());
        }
        if (path.endsWith("/draft") && init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as { content: AiConversationDraft["content"] };
          savedContent = body.content;
          return Response.json({ content: body.content, revision: 1, updatedAt: null });
        }
        if (path.endsWith("/turns") && init?.method === "POST") {
          return Response.json({
            turn: {
              id: "turn-resource",
              shortId: "tRn234",
              conversationId: "resource-chat",
              status: "running",
              attempt: 0,
              modelId: null,
              createdAt: "2026-07-11T00:00:00.000Z",
              completedAt: null,
              error: null,
            },
            message: {
              id: "message-resource",
              shortId: "mSg234",
              conversationId: "resource-chat",
              seq: 1,
              kind: "message",
              message: { role: "user", content: [{ type: "text", text: "Resource attached" }] },
              loopId: null,
              modelId: null,
              providerModel: null,
              usage: null,
              stopReason: null,
              loopAggregate: null,
              loopDoneReason: null,
              compactedAt: null,
              meta: null,
              createdAt: "2026-07-11T00:00:00.000Z",
            },
          });
        }
        if (path.endsWith("/timeline")) return Response.json([]);
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );

    let dispose!: () => void;
    const current = conversation("resource-chat");
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
      });
    });

    expect(
      await controller.send({
        resources: [
          {
            ref: { type: "mail.draft", id: "qw273Q" },
            title: "Draft",
            icon: "ti ti-file-pencil",
            href: "/app/mail/5guDsC/compose/qw273Q",
          },
        ],
      }),
    ).toBe(true);
    expect(savedContent).toEqual([
      {
        type: "resource",
        ref: { type: "mail.draft", id: "qw273Q" },
        title: "Draft",
        icon: "ti ti-file-pencil",
        href: "/app/mail/5guDsC/compose/qw273Q",
      },
    ]);
    dispose();
  });
});

const noDraft: AiConversationDraft = { content: [], revision: 0, updatedAt: null };
const conversation = (id: string): AiConversation => ({
  id,
  shortId: "cNv234",
  title: id,
  titleSource: "default",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: "2026-09-14T00:00:00.000Z",
  archivedAt: null,
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  createdAt: "2026-07-11T00:00:00.000Z",
  updatedAt: "2026-07-11T00:00:00.000Z",
});

describe("AI controller text without a version", () => {
  /** A server with one draft that takes a text only over the version it is based on, or when it holds that text already. */
  const setup = (page: "loaded" | "not loaded" | "no chat" = "loaded") => {
    const current = conversation("Chat01");
    const words = (text: string): AiConversationDraft["content"] => (text ? [{ type: "text", text }] : []);
    let stored: AiConversationDraft = noDraft;
    const store = (content: AiConversationDraft["content"]) => {
      stored = { content, revision: stored.revision + 1, updatedAt: null };
    };
    const textOf = (content: AiConversationDraft["content"]) => content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const sent: string[] = [];
    const conflict = () => Response.json({ code: "draft_conflict", message: "The text changed on another device." }, { status: 409 });
    let slow: { asked: () => void; answer: Promise<void> } | undefined;
    let busy: (() => void) | undefined;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        if (path.endsWith("/draft") && init?.method === "PUT") {
          const same = textOf(body.content) === textOf(stored.content);
          const taken = same || body.expectedRevision === stored.revision;
          if (taken && !same) store(body.content);
          const response = taken ? Response.json(stored) : conflict();
          const held = slow;
          slow = undefined;
          held?.asked();
          await held?.answer;
          return response;
        }
        if (path.endsWith("/draft")) return Response.json(stored);
        if (path.endsWith("/conversations")) return Response.json(current, { status: 201 });
        if (path.endsWith("/turns")) {
          if (busy && !body.queue) {
            busy();
            return Response.json({ code: "queue_waiting", message: "Queued messages must be sent first." }, { status: 409 });
          }
          if (body.draftRevision !== stored.revision) return conflict();
          sent.push(textOf(stored.content));
          store([]);
          return Response.json({ queued: true });
        }
        if (path.endsWith("/timeline")) return Response.json([]);
        return Response.json({ conversation: current, messages: [], activeTurn: null });
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        ...(page === "no chat"
          ? {}
          : { initialConversationId: current.id, initialDetail: { conversation: current, messages: [], activeTurn: null } }),
        ...(page === "loaded" ? { initialDraft: noDraft } : {}),
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });
    return {
      controller,
      dispose,
      conversationId: current.id,
      sent,
      stored: () => textOf(stored.content),
      elsewhere: (text = "other device") => store(words(text)),
      /** The next save reaches the server at once; its answer waits for `release`. */
      slowSave: () => {
        const asked = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<void>();
        slow = { asked: asked.resolve, answer: answer.promise };
        return { asked: asked.promise, release: answer.resolve };
      },
      /** The chat has waiting messages, so it refuses a direct send. */
      busy: (meanwhile: () => void) => {
        busy = meanwhile;
      },
    };
  };
  const calls = ["saveDraft", "send", "queueMessage"] as const;

  for (const call of calls) {
    test(`${call} does not replace what another device stored while it waited for a slow save`, async () => {
      const { controller, dispose, conversationId, sent, stored, elsewhere, slowSave } = setup();
      try {
        const save = slowSave();
        const first = controller.saveDraft({ conversationId, message: "first" });
        await save.asked;
        const second = controller[call]({ conversationId, message: "first plus local words" });
        elsewhere();
        await controller.loadDraft(conversationId);
        save.release();
        expect(await first).not.toBeNull();
        expect(await second).toBeFalsy();
        expect(controller.draftSaveFailure(conversationId)).toBe("conflict");
        expect(controller.error()).toBe("The text changed on another device.");
        expect({ stored: stored(), sent }).toEqual({ stored: "other device", sent: [] });
      } finally {
        dispose();
      }
    });

    test(`${call} does not take over the version that the conflict of the save before it brought`, async () => {
      const { controller, dispose, conversationId, sent, stored, elsewhere, slowSave } = setup();
      try {
        elsewhere();
        const save = slowSave();
        const first = controller.saveDraft({ conversationId, message: "first" });
        await save.asked;
        const second = controller[call]({ conversationId, message: "first plus local words" });
        save.release();
        expect(await first).toBeNull();
        expect(await second).toBeFalsy();
        expect(controller.draftSaveFailure(conversationId)).toBe("conflict");
        expect(controller.error()).toBe("The text changed on another device.");
        expect({ stored: stored(), sent }).toEqual({ stored: "other device", sent: [] });
      } finally {
        dispose();
      }
    });

    test(`${call} follows the page's own saves and sends without a conflict`, async () => {
      const { controller, dispose, conversationId, sent, stored, slowSave } = setup();
      try {
        const save = slowSave();
        const first = controller.saveDraft({ conversationId, message: "first" });
        await save.asked;
        const second = controller[call]({ conversationId, message: "first plus local words" });
        const third = controller.saveDraft({ conversationId, message: "next" });
        save.release();
        expect(await first).not.toBeNull();
        expect(await second).toBeTruthy();
        expect(await third).not.toBeNull();
        expect({ stored: stored(), sent }).toEqual({ stored: "next", sent: call === "saveDraft" ? [] : ["first plus local words"] });
      } finally {
        dispose();
      }
    });

    test(`${call} does not replace a stored text that the page has not read yet`, async () => {
      const { controller, dispose, conversationId, sent, stored, elsewhere } = setup("not loaded");
      try {
        elsewhere();
        expect(await controller[call]({ conversationId, message: "local" })).toBeFalsy();
        expect(controller.draftSaveFailure(conversationId)).toBe("conflict");
        expect(controller.error()).toBe("The text changed on another device.");
        expect(controller.draftOf(conversationId)?.content).toEqual([{ type: "text", text: "other device" }]);
        expect({ stored: stored(), sent }).toEqual({ stored: "other device", sent: [] });
      } finally {
        dispose();
      }
    });

    for (const before of ["", "local"])
      test(`${call} goes out when the draft that the page has not read yet ${before ? "holds the same text" : "is empty in a later version"}`, async () => {
        const { controller, dispose, conversationId, sent, stored, elsewhere } = setup("not loaded");
        try {
          elsewhere();
          elsewhere(before);
          expect(await controller[call]({ conversationId, message: "local" })).toBeTruthy();
          expect(controller.error()).toBeNull();
          expect({ stored: stored(), sent }).toEqual(
            call === "saveDraft" ? { stored: "local", sent: [] } : { stored: "", sent: ["local"] },
          );
        } finally {
          dispose();
        }
      });
  }

  // `queueMessage` needs a chat; the other two create it.
  for (const call of ["saveDraft", "send"] as const)
    test(`${call} that creates its chat does not replace what another device wrote there while it waited`, async () => {
      const { controller, dispose, conversationId, sent, stored, elsewhere, slowSave } = setup("no chat");
      try {
        const save = slowSave();
        const before = controller.saveDraft({ conversationId: "Chat02", expectedDraftRevision: 0, message: "" });
        await save.asked;
        const waiting = controller[call]({ message: "local" });
        elsewhere();
        while (controller.activeConversationId() !== conversationId) await Promise.resolve();
        await controller.loadDraft(conversationId);
        save.release();
        await before;
        expect(await waiting).toBeFalsy();
        expect(controller.draftSaveFailure(conversationId)).toBe("conflict");
        expect(controller.error()).toBe("The text changed on another device.");
        expect({ stored: stored(), sent }).toEqual({ stored: "other device", sent: [] });
      } finally {
        dispose();
      }
    });

  for (const other of [false, true])
    test(`a send into a chat that turns out to be busy ${other ? "does not replace what another device stored meanwhile" : "joins the queue"}`, async () => {
      const { controller, dispose, conversationId, sent, stored, elsewhere, busy } = setup();
      try {
        busy(() => other && elsewhere());
        expect(await controller.send({ conversationId, message: "mine" })).toBe(!other);
        expect({ stored: stored(), sent }).toEqual(other ? { stored: "other device", sent: [] } : { stored: "", sent: ["mine"] });
      } finally {
        dispose();
      }
    });
});

describe("AI controller conversation transitions", () => {
  test.each(["queue_waiting", "CONFLICT", "quota_exhausted"])(
    "direct send queues only after the queue_waiting rejection (%s)",
    async (code) => {
      const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
      let revision = 0;
      globalThis.fetch = Object.assign(
        async (request: RequestInfo | URL, init?: RequestInit) => {
          const path = String(request);
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
          requests.push({ path, body });
          if (path.endsWith("/draft")) return Response.json({ content: body.content, revision: ++revision, updatedAt: null });
          if (path.endsWith("/turns"))
            return body.queue
              ? Response.json({ queued: true })
              : Response.json({ code, message: "Queued messages must be sent first." }, { status: 409 });
          return Response.json([]);
        },
        { preconnect: originalFetch.preconnect },
      );
      let dispose!: () => void;
      const current = conversation("held-chat");
      const controller = createRoot((cleanup) => {
        dispose = cleanup;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: noDraft,
        });
      });
      try {
        const content = [
          { type: "text" as const, text: "Please continue" },
          { type: "file" as const, path: "/note.txt", size: 4, mediaType: "text/plain", version: 1 },
        ];
        expect(await controller.send({ conversationId: current.id, draftContent: content, model: { id: "chosen" } })).toBe(
          code === "queue_waiting",
        );
        const posts = requests.filter(({ path }) => path.endsWith("/turns"));
        expect(posts).toHaveLength(code === "queue_waiting" ? 2 : 1);
        if (code === "queue_waiting") {
          expect(posts[1]!.body).toMatchObject({ queue: true, model: { id: "chosen" } });
          const drafts = requests.filter(({ path }) => path.endsWith("/draft"));
          expect(drafts.at(-1)!.body.content).toEqual(content);
          expect(controller.draft()?.content).toEqual([]);
          expect(controller.messages()).toEqual([]);
          expect(controller.error()).toBeNull();
          expect(controller.uncertainSubmissions()).toEqual({});
        }
      } finally {
        dispose();
      }
    },
  );

  test("queues full content during a run and reuses the receipt after a lost response", async () => {
    const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
    let fail = true;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        requests.push({ path, body });
        if (path.endsWith("/draft"))
          return init?.method === "PUT"
            ? Response.json({ content: body.content, revision: 1, updatedAt: null })
            : Response.json({ content: [], revision: 2, updatedAt: null });
        if (path.includes("/sends/")) return Response.json({ sent: null });
        if (path.endsWith("/turns")) {
          if (fail) {
            fail = false;
            throw new Error("lost response");
          }
          return Response.json({ queued: true });
        }
        if (path.endsWith("/queued-chat"))
          return Response.json({
            conversation: conversation("queued-chat"),
            messages: [],
            activeTurn: {
              turnId: "running",
              attempt: 1,
              seq: 1,
              status: "running",
              blocks: [],
              modelId: null,
              createdAt: "2026-09-14T00:00:00.000Z",
            },
          });
        return Response.json([]);
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const current = conversation("queued-chat");
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: {
          conversation: current,
          messages: [],
          activeTurn: {
            turnId: "running",
            attempt: 1,
            seq: 1,
            status: "running",
            blocks: [],
            modelId: null,
            createdAt: "2026-09-14T00:00:00.000Z",
          },
        },
      });
    });
    const input = {
      conversationId: current.id,
      message: "Follow up",
      storedFiles: [{ path: "/source.csv", mediaType: "text/csv", size: 12, version: 3 }],
    };
    expect(await controller.queueMessage(input)).toBe(false);
    expect(controller.uncertainSubmissions()).toEqual({ "queued-chat": expect.any(String) });
    expect(await controller.saveDraft({ ...input, message: "Later edit" })).toBeNull();
    expect(await controller.queueMessage({ ...input, message: "Later edit" })).toBe(false);
    expect(await controller.send(input)).toBe(false);
    expect(await controller.reconcileSubmission(current.id)).toBe("unknown");
    expect(await controller.queueMessage(input)).toBe(true);
    expect(controller.uncertainSubmissions()).toEqual({});
    expect(controller.error()).toBeNull();
    const submissions = requests.filter((request) => request.path.endsWith("/turns"));
    expect(submissions).toHaveLength(2);
    expect(submissions[0]!.body).toEqual(submissions[1]!.body);
    const drafts = requests.filter((request) => request.path.endsWith("/draft") && request.body.content);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.body.content).toEqual([
      { type: "text", text: "Follow up" },
      { type: "file", path: "/source.csv", mediaType: "text/csv", size: 12, version: 3 },
    ]);
    expect(controller.messages()).toHaveLength(0);
    expect(controller.activeTurn()?.turnId).toBe("running");
    dispose();
  });

  test("a text that was read late never replaces a newer one", async () => {
    const pending: Array<(response: Response) => void> = [];
    globalThis.fetch = Object.assign(
      (request: RequestInfo | URL) =>
        String(request).endsWith("/draft") ? new Promise<Response>((resolve) => pending.push(resolve)) : Promise.resolve(Response.json([])),
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const current = conversation("refresh-chat");
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
      });
    });
    const older = controller.loadDraft(current.id);
    const newer = controller.loadDraft(current.id);
    const reply = (revision: number) =>
      Response.json({ content: [{ type: "text", text: `Draft ${revision}` }], revision, updatedAt: null });
    pending[1]!(reply(2));
    await newer;
    pending[0]!(reply(1));
    await older;
    expect(controller.draft()?.revision).toBe(2);
    dispose();
  });

  test("does not report an idle controller without a conversation as loading", () => {
    expect(isActiveConversationLoading(null, null)).toBe(false);
    expect(isActiveConversationLoading("chat", null)).toBe(false);
    expect(isActiveConversationLoading("chat", "chat")).toBe(true);
  });

  test("never carries messages from the previous chat into an uncached target", () => {
    const target = conversation("target");
    expect(projectionForConversationOpen(undefined, target)).toEqual({ conversation: target, messages: [], activeTurn: null });
  });

  test("reuses an exact cached projection without an empty transition", () => {
    const cached: AiChatProjection = { conversation: conversation("cached"), messages: [], activeTurn: null };
    expect(projectionForConversationOpen(cached, cached.conversation)).toBe(cached);
  });

  test("retries a user message while its turn waits for an action", async () => {
    let retryCalls = 0;
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") {
          return new Response(new ReadableStream());
        }
        if (path.endsWith("/messages/message-ja/retry") && init?.method === "POST") {
          retryCalls += 1;
          return Response.json({
            turn: {
              id: "turn-retry",
              shortId: "tRn234",
              conversationId: "waiting",
              status: "queued",
              attempt: 0,
              modelId: null,
              createdAt: "2026-07-11T00:00:00.000Z",
              completedAt: null,
              error: null,
            },
            message: {
              id: "message-retry",
              shortId: "mSg234",
              conversationId: "waiting",
              seq: 1,
              kind: "message",
              message: { role: "user", content: [{ type: "text", text: "ja" }] },
              loopId: "turn-retry",
              modelId: null,
              providerModel: null,
              usage: null,
              stopReason: null,
              loopAggregate: null,
              loopDoneReason: null,
              compactedAt: null,
              meta: null,
              createdAt: "2026-07-11T00:00:00.000Z",
            },
          });
        }
        if (path.endsWith("/timeline")) return Response.json([]);
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );

    let dispose!: () => void;
    const current = conversation("waiting");
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: {
          conversation: current,
          messages: [],
          activeTurn: {
            turnId: "turn-waiting",
            attempt: 1,
            status: "waiting_for_action",
            seq: 1,
            blocks: [],
            modelId: null,
            createdAt: "2026-07-11T00:00:00.000Z",
          },
        },
      });
    });

    expect(await controller.retryUserMessage("message-ja")).toBe(true);
    expect(retryCalls).toBe(1);
    dispose();
  });
});

describe("what the server refused", () => {
  const controllerFor = (answer: (path: string) => Response) => {
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) =>
        init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream"
          ? new Response(new ReadableStream())
          : answer(String(request)),
      { preconnect: originalFetch.preconnect },
    );
    const current = conversation("refused-chat");
    return createRoot((dispose) => ({
      dispose,
      controller: createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
      }),
    }));
  };

  test("a retry keeps the server's reason, and never shows words for developers", async () => {
    const answers = [
      () => Response.json({ code: "queue_waiting", message: "Other messages are waiting." }, { status: 409 }),
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => Response.json({ message: "relation is locked" }, { status: 500 }),
      () => Response.json({ message: "Authentication required" }, { status: 401 }),
    ];
    const { controller, dispose } = controllerFor((path) => (path.endsWith("/retry") ? answers.shift()!() : Response.json([])));
    try {
      expect(await controller.retryUserMessage("question")).toBe(false);
      expect(controller.error()).toBe("Other messages are waiting.");
      for (const words of [
        "The request could not be sent. Try again.",
        "The request could not be sent. Try again.",
        "Your session has ended. Sign in again to continue this chat.",
      ]) {
        expect(await controller.retryUserMessage("question")).toBe(false);
        expect(controller.error()).toBe(words);
      }
    } finally {
      dispose();
    }
  });

  test("a retry names the newest message that the person knew; if the chat has gone on, the page shows it and keeps the reason", async () => {
    const message = (id: string, seq: number, meta: AiStoredMessage["meta"] = null): AiStoredMessage => ({
      id,
      shortId: id,
      conversationId: "refused-chat",
      seq,
      kind: "message",
      message: { role: "user", content: [{ type: "text", text: id }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta,
      createdAt: "2026-07-11T00:00:00.000Z",
    });
    const note = message("note", 3, { chatDone: { chatId: "other1", turnId: null, status: "completed", messageSeq: null } } as never);
    const reason = "This chat has newer messages.";
    const sent: unknown[] = [];
    let answered: AiStoredMessage | null = null;
    let messages = [message("question", 1), message("answer", 2), note];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        if (new Headers(init?.headers).get("Accept") === "text/event-stream") return new Response(new ReadableStream());
        if (String(request).endsWith("/retry")) {
          sent.push(JSON.parse(String(init?.body)).newestMessageId);
          if (answered) return Response.json({ turn: {}, message: answered }, { status: 201 });
          return Response.json({ code: "chat_changed", message: reason }, { status: 409 });
        }
        return Response.json({ conversation: conversation("refused-chat"), messages, activeTurn: null, hasMoreMessages: false });
      },
      { preconnect: originalFetch.preconnect },
    );
    const { controller, dispose } = createRoot((dispose) => ({
      dispose,
      controller: createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "refused-chat",
        initialDetail: { conversation: conversation("refused-chat"), messages, activeTurn: null },
      }),
    }));
    try {
      messages = [...messages, message("newer", 4)];
      expect(await controller.retryUserMessage("question")).toBe(false);
      expect(controller.error()).toBe(reason);
      // The notice takes the reason over; it goes with the button once the newer message is there.
      controller.setError(null);
      for (let n = 0; n < 50 && controller.error() === null; n++) await new Promise((resolve) => setTimeout(resolve, 1));
      expect(controller.messages().map(({ id }) => id)).toEqual(["question", "answer", "note", "newer"]);
      expect(controller.error()).toBe(reason);
      await controller.retryUserMessage("question");
      // The edit dialog opened before the newer message came.
      await controller.retryUserMessage("question", { newestMessageId: "answer" });
      expect(sent).toEqual(["answer", "newer", "answer"]);
      // Once it is answered again, the page shows what the server kept: the note, and the question once.
      answered = message("again", 5);
      expect(await controller.retryUserMessage("question")).toBe(true);
      expect(controller.messages().map(({ id }) => id)).toEqual(["note", "again"]);
    } finally {
      dispose();
    }
  });
});

describe("AI controller message feedback", () => {
  test("persists and clears feedback while updating the active transcript", async () => {
    const requests: Array<{ method: string; path: string; body: unknown }> = [];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const path = String(request);
        if (init?.headers && new Headers(init.headers).get("Accept") === "text/event-stream") {
          return new Response(new ReadableStream());
        }
        requests.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (init?.method === "PUT") {
          return Response.json({
            feedback: { rating: "down", reasons: ["incorrect"], comment: "Wrong date", updatedAt: "2026-08-23T10:00:00.000Z" },
          });
        }
        return Response.json({ deleted: true });
      },
      { preconnect: originalFetch.preconnect },
    );

    const current = conversation("feedback-chat");
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: {
          conversation: current,
          activeTurn: null,
          messages: [
            {
              id: "mSg234",
              shortId: "mSg234",
              conversationId: current.id,
              seq: 1,
              kind: "message",
              message: { role: "assistant", content: [{ type: "text", text: "It happened on Tuesday." }] },
              loopId: "turn-1",
              modelId: "fast",
              providerModel: "model-fast",
              usage: null,
              stopReason: "stop",
              loopAggregate: null,
              loopDoneReason: "stop",
              compactedAt: null,
              meta: null,
              feedback: null,
              createdAt: "2026-08-23T09:00:00.000Z",
            },
          ],
        },
      });
    });

    expect(await controller.setMessageFeedback("mSg234", { rating: "down", reasons: ["incorrect"], comment: "Wrong date" })).toBe(true);
    expect(controller.messages()[0]?.feedback?.rating).toBe("down");
    expect(await controller.clearMessageFeedback("mSg234")).toBe(true);
    expect(controller.messages()[0]?.feedback).toBeNull();
    expect(requests).toEqual([
      {
        method: "PUT",
        path: "/api/ai/conversations/feedback-chat/messages/mSg234/feedback",
        body: { rating: "down", reasons: ["incorrect"], comment: "Wrong date" },
      },
      { method: "DELETE", path: "/api/ai/conversations/feedback-chat/messages/mSg234/feedback", body: null },
    ]);
    dispose();
  });
});

describe("AI controller stream sessions", () => {
  test.skipIf(isServer)("only an active AI answer protects app updates, not the idle GET subscription", () => {
    const dom = createDomTestHarness();
    dom.window.history.replaceState(null, "", "/pwa/assistant");
    const current = conversation("Chat01");
    let emit!: Parameters<AiConversationStreamTransport["subscribe"]>[0]["onEvent"];
    let dispose = () => {};
    try {
      createRoot((cleanup) => {
        dispose = cleanup;
        createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: current.id,
          initialDetail: { conversation: current, messages: [], activeTurn: null },
          initialDraft: noDraft,
          streamTransport: {
            subscribe: (input) => {
              emit = input.onEvent;
              return { close() {} };
            },
          },
        });
      });
      expect(hasAppActions()).toBe(false);
      emit({
        type: "state",
        conversation: current,
        messages: [],
        activeTurn: {
          turnId: "running",
          attempt: 1,
          seq: 1,
          status: "running",
          blocks: [],
          modelId: null,
          createdAt: "2026-11-04T00:00:00.000Z",
        },
      });
      expect(hasAppActions()).toBe(true);
      emit({ type: "state", conversation: current, messages: [], activeTurn: null });
      expect(hasAppActions()).toBe(false);
      emit({
        type: "state",
        conversation: current,
        messages: [],
        activeTurn: {
          turnId: "again",
          attempt: 1,
          seq: 1,
          status: "running",
          blocks: [],
          modelId: null,
          createdAt: "2026-11-04T00:00:00.000Z",
        },
      });
      expect(hasAppActions()).toBe(true);
      dispose();
      expect(hasAppActions()).toBe(false);
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("uses an injected stream transport and closes it with the controller owner", () => {
    const calls: string[] = [];
    const transport: AiConversationStreamTransport = {
      subscribe: ({ conversationId }) => {
        calls.push(`subscribe:${conversationId}`);
        return { close: () => calls.push(`close:${conversationId}`) };
      },
    };
    const current = conversation("Chat01");
    let dispose!: () => void;
    createRoot((rootDispose) => {
      dispose = rootDispose;
      createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: transport,
      });
    });

    expect(calls).toEqual(["subscribe:Chat01"]);
    dispose();
    expect(calls).toEqual(["subscribe:Chat01", "close:Chat01"]);
  });

  test.each([
    ["en", 403, "You no longer have access to this chat."],
    ["de", 404, "Du hast keinen Zugriff mehr auf diesen Chat."],
    ["de", 401, "Die Sitzung ist abgelaufen. Zum Fortsetzen dieses Chats erneut anmelden."],
  ] as const)("in %s, a %d from the default stream stops it and shows the reason in the page's language", async (locale, status, text) => {
    const streamRequests: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const path = new URL(String(input), "http://cloud.test").pathname;
        if (path.endsWith("/stream")) {
          streamRequests.push(path);
          return Response.json({ message: "Conversation access changed" }, { status });
        }
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    const current = conversation("Chat01");
    let dispose!: () => void;
    let controller!: ReturnType<typeof createAiChatController>;
    // The server renders the request's locale into `<html lang>`.
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = locale;
    createRoot((rootDispose) => {
      dispose = rootDispose;
      controller = createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
      });
    });

    for (let i = 0; i < 20 && controller.error() === null; i++) await Bun.sleep(1);

    expect(controller.error()).toBe(text);
    expect(controller.streamStatus()).toBe("idle");
    await Bun.sleep(700);
    expect(streamRequests).toEqual(["/api/ai/conversations/Chat01/stream"]);
    dispose();
    dom.cleanup();
  });

  test("over the default SSE stream, a frontend tool runs once across a reconnect, and switching chats closes the old stream", async () => {
    const encoder = new TextEncoder();
    const streams: { path: string; signal: AbortSignal }[] = [];
    const actions: string[] = [];
    const waiting = {
      turnId: "turn-tool",
      attempt: 1,
      status: "waiting_for_action" as const,
      seq: 3,
      blocks: [
        {
          id: "tool-block",
          kind: "tool" as const,
          callId: "call-1",
          name: "browser_tool",
          args: { n: 1 },
          status: "awaiting_client" as const,
        },
      ],
      modelId: null,
      createdAt: "2026-10-05T10:00:00.000Z",
    };
    const sse = (event: unknown, end: boolean) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`event: state\ndata: ${JSON.stringify(event)}\n\n`));
            if (end) controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), "http://cloud.test").pathname;
        if (path.endsWith("/stream")) {
          streams.push({ path, signal: init?.signal as AbortSignal });
          const id = path.split("/").at(-2) as string;
          // The first stream of Chat01 ends, as when a server restarts; its reconnect gets the same snapshot.
          const first = streams.filter((stream) => stream.path === path).length === 1;
          return sse({ type: "state", conversation: conversation(id), messages: [], activeTurn: id === "Chat01" ? waiting : null }, first);
        }
        if (path.includes("/actions/")) {
          actions.push(path);
          return Response.json({});
        }
        if (path === "/api/ai/conversations/Chat02")
          return Response.json({ conversation: conversation("Chat02"), messages: [], activeTurn: null });
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    const runs: unknown[] = [];
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "Chat01",
        initialDetail: { conversation: conversation("Chat01"), messages: [], activeTurn: null },
        frontendTools: {
          browser_tool: async ({ args }) => {
            runs.push(args);
            return { ok: true };
          },
        },
      });
    });

    for (let i = 0; i < 200 && streams.length < 2; i++) await Bun.sleep(10);
    await Bun.sleep(20);
    expect(streams.map((stream) => stream.path)).toEqual(["/api/ai/conversations/Chat01/stream", "/api/ai/conversations/Chat01/stream"]);
    expect(runs).toEqual([{ n: 1 }]);
    expect(actions).toEqual(["/api/ai/conversations/Chat01/turns/turn-tool/actions/call-1"]);

    expect(await controller.openConversation("Chat02")).toBe("opened");
    expect(streams[1]?.signal.aborted).toBe(true);
    expect(streams.at(-1)?.path).toBe("/api/ai/conversations/Chat02/stream");
    expect(streams.at(-1)?.signal.aborted).toBe(false);
    dispose();
    expect(streams.at(-1)?.signal.aborted).toBe(true);
  });

  test("refreshing a chat that is gone ends it with the reason instead of failing", async () => {
    const calls: string[] = [];
    const transport: AiConversationStreamTransport = {
      subscribe: ({ conversationId }) => {
        calls.push(`subscribe:${conversationId}`);
        return { close: () => calls.push(`close:${conversationId}`) };
      },
    };
    let status = 200;
    globalThis.fetch = Object.assign(
      async () =>
        status === 200
          ? Response.json({ conversation: conversation("Chat01"), messages: [], activeTurn: null })
          : Response.json({ message: "Not found" }, { status }),
      { preconnect: originalFetch.preconnect },
    );
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "Chat01",
        initialDetail: { conversation: conversation("Chat01"), messages: [], activeTurn: null },
        streamTransport: transport,
      });
    });

    expect(await controller.refreshActiveConversation()).toBe(true);
    expect(controller.error()).toBeNull();
    status = 404;
    expect(await controller.refreshActiveConversation()).toBe(false);
    expect(controller.error()).toBe("You no longer have access to this chat.");
    expect(controller.streamStatus()).toBe("idle");
    expect(calls).toEqual(["subscribe:Chat01", "close:Chat01"]);

    // Any other failure may heal: it rejects, and the caller retries.
    status = 503;
    await expect(controller.refreshActiveConversation()).rejects.toThrow("Not found");
    dispose();
    dom.cleanup();
  });

  test.each([
    ["a newer refresh", (controller: ReturnType<typeof createAiChatController>) => controller.refreshActiveConversation()],
    [
      "leaving and reopening the chat",
      async (controller: ReturnType<typeof createAiChatController>) => {
        await controller.openConversation("Chat02");
        await controller.openConversation("Chat01");
      },
    ],
  ])("a refresh that fails late after %s does not end the chat", async (_case, overtake) => {
    const calls: string[] = [];
    const transport: AiConversationStreamTransport = {
      subscribe: ({ conversationId }) => {
        calls.push(`subscribe:${conversationId}`);
        return { close: () => calls.push(`close:${conversationId}`) };
      },
    };
    // The first load of Chat01 waits; every later load finds the chat.
    let failLate!: () => void;
    let chat01Loads = 0;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const id = /^\/api\/ai\/conversations\/(Chat0\d)$/.exec(new URL(String(input), "http://cloud.test").pathname)?.[1];
        if (!id) return Response.json({});
        if (id === "Chat01" && ++chat01Loads === 1)
          return new Promise<Response>((resolve) => {
            failLate = () => resolve(Response.json({ message: "Not found" }, { status: 404 }));
          });
        return Response.json({ conversation: conversation(id), messages: [], activeTurn: null });
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "Chat01",
        initialDetail: { conversation: conversation("Chat01"), messages: [], activeTurn: null },
        streamTransport: transport,
      });
    });

    const late = controller.refreshActiveConversation();
    await overtake(controller);
    failLate();

    expect(await late).toBe(true);
    expect(controller.error()).toBeNull();
    expect(calls.at(-1)).toBe("subscribe:Chat01");
    dispose();
  });

  test("opening a chat that is gone shows the reason in the page's language", async () => {
    globalThis.fetch = Object.assign(async () => Response.json({ message: "Conversation not found" }, { status: 404 }), {
      preconnect: originalFetch.preconnect,
    });
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "de";
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "Chat01",
        initialDetail: { conversation: conversation("Chat01"), messages: [], activeTurn: null },
        streamTransport: { subscribe: () => ({ close() {} }) },
      });
    });

    expect(await controller.openConversation("Chat02")).toBe("failed");
    expect(controller.error()).toBe("Du hast keinen Zugriff mehr auf diesen Chat.");
    dispose();
    dom.cleanup();
  });

  describe("a chat that its reader lost", () => {
    const text = (id: string, seq: number): AiStoredMessage => ({
      id,
      shortId: id,
      conversationId: "Chat01",
      seq,
      kind: "message",
      message: { role: "user", content: [{ type: "text", text: id }] },
      loopId: null,
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: null,
      createdAt: "2026-10-07T10:00:00Z",
    });
    const entry = (id: string, seq: number): AiConversationTimelineEntry => ({
      id,
      seq,
      loopId: null,
      userPreview: id,
      assistantPreview: "",
      isSteer: false,
      inputFileCount: 0,
      outputFileCount: 0,
      toolCount: 0,
      createdAt: "2026-10-07T10:00:00Z",
    });
    const running: AiTurnSnapshot = {
      turnId: "turn-1",
      attempt: 1,
      status: "running",
      seq: 1,
      blocks: [{ id: "answer", kind: "text", text: "The first half of an answer" }],
      modelId: null,
      createdAt: "2026-10-07T10:00:00Z",
    };
    /**
     * An open chat with its messages and a running answer. `hold` keeps every answer about it back from then on, and
     * `release` gives them all, as the server had written them before the chat was lost.
     */
    type Initial = { conversationId: "Chat01" | "Chat02"; activeTurn: AiTurnSnapshot | null };
    const answering: Initial = { conversationId: "Chat01", activeTurn: running };
    const open = (initial = answering) => {
      type Subscription = Parameters<AiConversationStreamTransport["subscribe"]>[0];
      const subscriptions: Subscription[] = [];
      let messages = [text("m5", 5), text("m6", 6)];
      let holding = false;
      const held: { path: string; answer: () => void }[] = [];
      const answer = (path: string, method: string): Response => {
        if (path.endsWith("/messages")) return Response.json({ messages: [text("m4", 4)], hasMore: false });
        if (path.endsWith("/timeline")) return Response.json([entry("m6", 6)]);
        if (path.endsWith("/draft"))
          return Response.json({ content: [], revision: method === "PUT" ? 1 : 0, updatedAt: "2026-10-07T10:00:00Z" });
        if (path.endsWith("/turns"))
          return Response.json({ turn: { id: "turn-2", modelId: "model", completedAt: null }, message: text("m8", 8) });
        if (path.endsWith("/retry")) return Response.json({ turn: { id: "turn-2" }, message: text("m8", 8) });
        if (path === "/api/ai/conversations" && method === "POST") return Response.json(conversation("Chat02"));
        if (path === "/api/ai/conversations/Chat01")
          return Response.json({ conversation: conversation("Chat01"), messages, activeTurn: null, timeline: [entry("m6", 6)] });
        if (path === "/api/ai/conversations/Chat02")
          return Response.json({ conversation: conversation("Chat02"), messages: [], activeTurn: null });
        return Response.json({});
      };
      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input), "http://cloud.test").pathname;
          const response = answer(path, init?.method ?? "GET");
          return holding && path.startsWith("/api/ai/conversations/Chat01")
            ? new Promise<Response>((resolve) => held.push({ path, answer: () => resolve(response) }))
            : response;
        },
        { preconnect: originalFetch.preconnect },
      );
      const dom = createDomTestHarness();
      dom.document.documentElement.lang = "en";
      let dispose!: () => void;
      const controller = createRoot((rootDispose) => {
        dispose = rootDispose;
        return createAiChatController({
          baseUrl: "/api/ai",
          initialConversationId: initial.conversationId,
          initialDetail:
            initial.conversationId === "Chat01"
              ? // A copy, as over the network: the page changes its messages in place.
                {
                  conversation: conversation("Chat01"),
                  messages: structuredClone(messages),
                  activeTurn: initial.activeTurn,
                  hasMoreMessages: true,
                }
              : { conversation: conversation("Chat02"), messages: [], activeTurn: null },
          initialTimeline: initial.conversationId === "Chat01" ? [entry("m5", 5)] : [],
          initialDraft: noDraft,
          streamTransport: {
            subscribe: (input) => {
              subscriptions.push(input);
              return { close() {} };
            },
          },
        });
      });
      subscriptions[0]!.onStatus?.("open");
      return {
        controller,
        subscriptions,
        hold: () => {
          holding = true;
        },
        /** Waits until the page asked for `path`, which then is under way. */
        underWay: async (path: string) => {
          const deadline = performance.now() + 2_000;
          while (!held.some((one) => one.path.endsWith(path))) {
            if (performance.now() > deadline) throw new Error(`Nobody asked for ${path}`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        },
        release: () => {
          holding = false;
          for (const one of held.splice(0)) one.answer();
        },
        write: (message: AiStoredMessage) => {
          messages = [...messages, message];
        },
        /** What the page can still show of the chat. */
        shown: () => ({
          conversation: controller.conversation(),
          messages: controller.usageMessages().length,
          turn: controller.activeTurn(),
          timeline: controller.timeline().length,
          more: controller.hasMoreHistory(),
          running: controller.running(),
        }),
        close: async () => {
          dispose();
          await dom.cleanup();
        },
      };
    };
    const nothing = { conversation: null, messages: 0, turn: null, timeline: 0, more: false, running: false };

    test.each([
      ["access_denied", false, "You no longer have access to this chat."],
      ["not_found", false, "You no longer have access to this chat."],
      ["login_required", true, "Your session has ended. Sign in again to continue this chat."],
    ] as const)("%s in the middle of an answer leaves nothing of it on the page", async (code, signedOut, reason) => {
      const page = open();
      expect(page.shown()).toMatchObject({ messages: 2, timeline: 1, more: true, running: true });
      expect(page.controller.ended()).toBeNull();

      page.subscriptions[0]!.onError?.(new AiStreamError(code, "Conversation access changed"));

      expect(page.controller.ended()).toEqual({ id: "Chat01", reason, signedOut });
      expect(page.shown()).toEqual(nothing);
      await page.close();
    });

    type Page = ReturnType<typeof open>;
    const idle: Initial = { conversationId: "Chat01", activeTurn: null };
    test.each<[name: string, path: string, ask: (page: Page) => Promise<unknown>, initial: Initial]>([
      ["a page of older messages", "/messages", (page) => page.controller.loadOlderMessages(), answering],
      ["the timeline", "/timeline", (page) => page.controller.refreshTimeline(), answering],
      ["a refresh", "/Chat01", (page) => page.controller.refreshActiveConversation(), answering],
      [
        "the chat that is opening",
        "/Chat01",
        (page) => page.controller.openConversation("Chat01"),
        { conversationId: "Chat02", activeTurn: null },
      ],
      ["a message that was just sent", "/turns", (page) => page.controller.send({ message: "One more thing" }), idle],
      ["a message that is tried again", "/retry", (page) => page.controller.retryUserMessage("m6"), idle],
    ])("%s that was under way does not bring it back", async (_, path, ask, initial) => {
      const page = open(initial);
      page.hold();
      const asked = ask(page);
      if (path === "/turns") {
        // The text is stored first. Only the message itself is under way when the chat ends.
        await page.underWay("/draft");
        page.release();
        page.hold();
      }
      await page.underWay(path);
      const streams = page.subscriptions.length;
      page.subscriptions.at(-1)!.onError?.(new AiStreamError("not_found", "Not found"));
      expect(page.shown()).toEqual(nothing);

      page.release();
      await asked;

      expect(page.shown()).toEqual(nothing);
      expect(page.controller.messages()).toEqual([]);
      expect(page.controller.ended()).toMatchObject({ id: "Chat01" });
      expect(page.controller.error()).toBe("You no longer have access to this chat.");
      expect(page.controller.loadingConversation()).toBe(false);
      // No second stream asks for the chat, and no copy of it waits for the next visit.
      expect(page.subscriptions).toHaveLength(streams);
      await page.controller.openConversation("Chat02");
      page.hold();
      const again = page.controller.openConversation("Chat01");
      expect(page.controller.usageMessages()).toEqual([]);
      page.release();
      await again;
      await page.close();
    });

    test("whoever gets their access back sees everything that was written in between", async () => {
      const page = open();
      page.subscriptions[0]!.onError?.(new AiStreamError("not_found", "Not found"));
      page.write(text("m7", 7));

      expect(await page.controller.refreshActiveConversation()).toBe(true);
      page.subscriptions.at(-1)!.onStatus?.("open");

      expect(page.controller.ended()).toBeNull();
      expect(page.controller.hasEnded("Chat01")).toBe(false);
      expect(page.controller.error()).toBeNull();
      expect(page.controller.usageMessages().map((message) => message.id)).toEqual(["m5", "m6", "m7"]);
      expect(page.controller.timeline().map((one) => one.id)).toEqual(["m6"]);
      await page.close();
    });

    test("another chat is not ended by it, and the page still knows which one is", async () => {
      const page = open();
      page.subscriptions[0]!.onError?.(new AiStreamError("not_found", "Not found"));
      await page.controller.openConversation("Chat02");
      expect(page.controller.ended()).toBeNull();
      expect(["Chat01", "Chat02"].map(page.controller.hasEnded)).toEqual([true, false]);
      await page.close();
    });

    test("a new chat does not say why the chat before it ended", async () => {
      const page = open();
      page.subscriptions[0]!.onError?.(new AiStreamError("not_found", "Not found"));

      const creating = page.controller.createConversation();
      // The next action asks for the lost chat once more, and the server refuses it before the new one is there.
      expect(page.subscriptions.map((one) => one.conversationId)).toEqual(["Chat01", "Chat01"]);
      page.subscriptions[1]!.onError?.(new AiStreamError("not_found", "Not found"));
      expect(page.controller.error()).toBe("You no longer have access to this chat.");
      await creating;

      // The stream of the new chat has not answered yet.
      expect(page.subscriptions.at(-1)!.conversationId).toBe("Chat02");
      expect(page.controller.activeConversationId()).toBe("Chat02");
      expect(page.controller.error()).toBeNull();
      expect(["Chat01", "Chat02"].map(page.controller.hasEnded)).toEqual([true, false]);
      await page.close();
    });
  });

  test("subscribes again after a stream ended with an error once the person returns to the chat", async () => {
    type Subscription = Parameters<AiConversationStreamTransport["subscribe"]>[0];
    const subscriptions: Subscription[] = [];
    const transport: AiConversationStreamTransport = {
      subscribe: (input) => {
        subscriptions.push(input);
        return { close: () => undefined };
      },
    };
    const current = conversation("Chat01");
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) =>
        new URL(String(input), "http://cloud.test").pathname === "/api/ai/conversations/Chat01"
          ? Response.json({ conversation: current, messages: [], activeTurn: null })
          : Response.json({}),
      { preconnect: originalFetch.preconnect },
    );
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: null },
        initialDraft: noDraft,
        streamTransport: transport,
      });
    });
    const endStream = (index: number) => {
      subscriptions[index]!.onStatus?.("open");
      subscriptions[index]!.onError?.(new Error("Authentication required"));
      expect(controller.error()).toBe("Authentication required");
      expect(controller.streamStatus()).toBe("idle");
    };

    endStream(0);
    expect(await controller.openConversation("Chat01")).toBe("current");
    expect(subscriptions).toHaveLength(2);
    // Opening the same chat again keeps the live stream.
    await controller.openConversation("Chat01");
    expect(subscriptions).toHaveLength(2);
    // The new stream connecting resolves the error its predecessor left; the old one stays ignored.
    subscriptions[1]!.onStatus?.("open");
    expect(controller.error()).toBeNull();
    expect(controller.streamStatus()).toBe("open");
    subscriptions[0]!.onError?.(new Error("stale"));
    expect(controller.error()).toBeNull();

    endStream(1);
    await controller.refreshActiveConversation();
    expect(subscriptions).toHaveLength(3);

    endStream(2);
    expect(await controller.compactConversation()).toBe(true);
    expect(subscriptions.map((subscription) => subscription.conversationId)).toEqual(["Chat01", "Chat01", "Chat01", "Chat01"]);
    dispose();
  });

  test("rejects an earlier session after leaving and reopening the same conversation", () => {
    const firstA = { conversationId: "a", generation: 1 };
    const b = { conversationId: "b", generation: 2 };
    const secondA = { conversationId: "a", generation: 3 };

    expect(isCurrentStreamSession(firstA, firstA)).toBe(true);
    expect(isCurrentStreamSession(b, firstA)).toBe(false);
    expect(isCurrentStreamSession(secondA, firstA)).toBe(false);
    expect(isCurrentStreamSession(secondA, secondA)).toBe(true);
  });
});

describe("AI controller turn failures", () => {
  test("restores the durable latest-turn error from a state snapshot", () => {
    const failed = { ...conversation("failed"), runStatus: "failed" as const, runError: "Provider unavailable" };
    const event: AiStreamSseEvent = { type: "state", conversation: failed, messages: [], activeTurn: null };

    expect(conversationRunError(failed)).toEqual({ message: "Provider unavailable", turnId: null });
    expect(runErrorFromEvent(event, null)).toEqual({ message: "Provider unavailable", turnId: null });
    expect(conversationRunError({ ...failed, runTurnId: "tRn234" })).toEqual({ message: "Provider unavailable", turnId: "tRn234" });
  });

  test("uses the current finished turn and ignores stale turn events", () => {
    const failed: AiStreamSseEvent = {
      v: 1,
      type: "turn_finished",
      conversationId: "chat",
      turnId: "turn-1",
      attempt: 1,
      seq: 2,
      status: "failed",
      error: "Unauthorized",
    };

    expect(runErrorFromEvent(failed, "turn-1")).toEqual({ message: "Unauthorized", turnId: "turn-1" });
    expect(runErrorFromEvent(failed, "older-turn")).toBeUndefined();
    expect(runErrorFromEvent({ ...failed, status: "completed", error: null }, "turn-1")).toBeNull();
  });

  test.skipIf(isServer)("a failure the failed turn shows in its notice stays out of the composer; one it cannot show reaches it", () => {
    const failedMessage: AiStoredMessage = {
      id: "m1",
      shortId: "m1",
      conversationId: "chat",
      seq: 1,
      kind: "message",
      message: { role: "user", content: [{ type: "text", text: "Hi" }] },
      loopId: "turn-1",
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason: null,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: { turnError: { code: "model_unavailable" } },
      createdAt: "2026-10-07T10:00:00.000Z",
    };
    const failedChat = (runTurnId: string | undefined, runError: string): AiConversation => ({
      ...conversation("chat"),
      runStatus: "failed",
      runError,
      ...(runTurnId ? { runTurnId } : {}),
    });
    let emit!: Parameters<AiConversationStreamTransport["subscribe"]>[0]["onEvent"];
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: "chat",
        initialDetail: {
          conversation: failedChat("turn-1", "The model service did not answer."),
          messages: [failedMessage],
          activeTurn: null,
        },
        streamTransport: {
          subscribe: (input) => {
            emit = input.onEvent;
            return { close() {} };
          },
        },
      });
    });
    try {
      // The turn's notice says it; the composer does not repeat it.
      expect(controller.error()).toBeNull();
      // A compaction that failed afterwards stores no message, so only the composer can say it.
      emit({ type: "state", conversation: failedChat("cMp234", "Something went wrong."), messages: [failedMessage], activeTurn: null });
      expect(controller.error()).toBe("Something went wrong.");
      // Without the failed turn's ID, as from an earlier release, the composer keeps the error.
      emit({ type: "state", conversation: failedChat(undefined, "Provider unavailable"), messages: [failedMessage], activeTurn: null });
      expect(controller.error()).toBe("Provider unavailable");
      expect(turnShowsError([failedMessage], "turn-1")).toBe(true);
      expect(turnShowsError([failedMessage], null)).toBe(false);
    } finally {
      dispose();
    }
  });

  test("falls back to stable user-facing copy when no error was persisted", () => {
    const failed = { ...conversation("failed"), runStatus: "failed" as const, runError: null };
    expect(conversationRunError(failed)?.message).toBe("Assistant response failed.");
  });
});

describe("AI controller frontend tool deduplication", () => {
  test("does not start the same call twice while it is in flight", () => {
    const handled = new Set<string>();
    const inFlight = new Set<string>();

    expect(claimFrontendCall(handled, inFlight, "turn:call")).toBe(true);
    expect(claimFrontendCall(handled, inFlight, "turn:call")).toBe(false);
  });

  test("keeps submitted calls handled and releases failed submissions for retry", () => {
    const handled = new Set<string>();
    const inFlight = new Set<string>();

    claimFrontendCall(handled, inFlight, "turn:success");
    settleFrontendCall(handled, inFlight, "turn:success", true);
    expect(claimFrontendCall(handled, inFlight, "turn:success")).toBe(false);

    claimFrontendCall(handled, inFlight, "turn:retry");
    settleFrontendCall(handled, inFlight, "turn:retry", false);
    expect(claimFrontendCall(handled, inFlight, "turn:retry")).toBe(true);
  });

  test("keeps an accepted survey answer visible while the assistant continues", () => {
    const result = { submitted: true, answers: { timing: "tomorrow" } };
    expect(
      __aiControllerTest.completeFrontendToolBlock(
        [
          {
            id: "survey-call",
            kind: "tool",
            callId: "call-1",
            name: "survey",
            args: { title: "When?" },
            status: "awaiting_client",
            frontendMode: "client_interaction",
          },
        ],
        "call-1",
        result,
      ),
    ).toEqual([
      {
        id: "survey-call",
        kind: "tool",
        callId: "call-1",
        name: "survey",
        args: { title: "When?" },
        status: "completed",
        frontendMode: "client_interaction",
        result,
      },
    ]);
  });
});

describe("AI controller steering reconciliation", () => {
  test("replaces an optimistic block with the durable steer id", () => {
    const blocks: AiTurnBlock[] = [
      { id: "text", kind: "text", text: "working" },
      { id: "local", kind: "steer_message", steerId: "request-1", text: "change", status: "pending" },
    ];
    expect(
      reconcileSteerBlocks(blocks, "local", {
        id: "steer-1",
        conversationId: "conversation-1",
        turnId: "turn-1",
        seq: 1,
        clientRequestId: "request-1",
        text: "change",
        status: "pending",
        messageId: null,
        createdAt: "2026-07-11T00:00:00.000Z",
        consumedAt: null,
      }),
    ).toEqual([
      { id: "text", kind: "text", text: "working" },
      { id: "steer-message-steer-1", kind: "steer_message", steerId: "steer-1", text: "change", status: "pending" },
    ]);
  });

  test("keeps the bubble and exposes a retry state when the request fails", () => {
    const blocks: AiTurnBlock[] = [{ id: "local", kind: "steer_message", steerId: "request-1", text: "change", status: "pending" }];
    expect(failSteerBlock(blocks, "local")).toEqual([
      { id: "local", kind: "steer_message", steerId: "request-1", text: "change", status: "failed" },
    ]);
  });
});

for (const recovery of ["snapshot", "refresh"] as const)
  test.skipIf(isServer)(`unlocks the composer after abort completes through ${recovery}`, async () => {
    const current = conversation("Chat01");
    const runningTurn: AiTurnSnapshot = {
      turnId: "running",
      attempt: 1,
      seq: 1,
      status: "waiting_for_action",
      blocks: [],
      modelId: null,
      createdAt: "2026-09-20T00:00:00Z",
    };
    let emit!: Parameters<AiConversationStreamTransport["subscribe"]>[0]["onEvent"];
    globalThis.fetch = Object.assign(async () => Response.json({ conversation: current, messages: [], activeTurn: null }), {
      preconnect: originalFetch.preconnect,
    });
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn: runningTurn },
        streamTransport: {
          subscribe: (input) => {
            emit = input.onEvent;
            return { close() {} };
          },
        },
      });
    });
    try {
      expect(await controller.abort()).toBe(true);
      expect(controller.runStatus()).toBe("stopping");
      emit({ type: "state", conversation: current, messages: [], activeTurn: runningTurn });
      expect(controller.runStatus()).toBe("stopping");
      if (recovery === "snapshot") emit({ type: "state", conversation: current, messages: [], activeTurn: null });
      else await controller.refreshActiveConversation();
      expect(controller.activeTurn()).toBeNull();
      expect(controller.runStatus()).toBe("idle");
      expect(controller.running()).toBe(false);
    } finally {
      dispose();
    }
  });

describe("AI controller silence", () => {
  const turn = (status: AiTurnSnapshot["status"], blocks: AiTurnBlock[] = []): AiTurnSnapshot => ({
    turnId: "turn",
    attempt: 1,
    seq: 3,
    status,
    blocks,
    modelId: null,
    createdAt: "2026-10-07T00:00:00Z",
  });
  const delta = (seq: number): AiStreamSseEvent => ({
    v: 1,
    type: "block_delta",
    conversationId: "Chat01",
    turnId: "turn",
    attempt: 1,
    seq,
    blockId: "t",
    blockKind: "text",
    delta: "Hi",
  });
  const state = (activeTurn: AiTurnSnapshot): AiStreamSseEvent => ({
    type: "state",
    conversation: conversation("Chat01"),
    messages: [],
    activeTurn,
  });

  const follow = (activeTurn: AiTurnSnapshot, options: Pick<Parameters<typeof createAiChatController>[0], "frontendTools"> = {}) => {
    const current = conversation("Chat01");
    const calls: string[] = [];
    let input!: Parameters<AiConversationStreamTransport["subscribe"]>[0];
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createAiChatController({
        baseUrl: "/api/ai",
        initialConversationId: current.id,
        initialDetail: { conversation: current, messages: [], activeTurn },
        ...options,
        streamTransport: {
          subscribe: (subscription) => {
            calls.push("subscribe");
            input = subscription;
            return { close: () => calls.push("close") };
          },
        },
      });
    });
    return {
      calls,
      controller,
      emit: (event: AiStreamSseEvent) => input.onEvent(event),
      status: (status: "connecting" | "open" | "reconnecting") => input.onStatus?.(status),
      dispose,
    };
  };

  (isServer ? test.skip : test)("a running turn that sends nothing for a worker lease starts the stream again from its saved state", () => {
    jest.useFakeTimers();
    const stream = follow(turn("running"));
    try {
      stream.status("open");
      stream.emit(state(turn("running")));
      // Each event restarts the wait.
      jest.advanceTimersByTime(AI_TURN_LEASE_MS - 1);
      stream.emit(delta(4));
      jest.advanceTimersByTime(AI_TURN_LEASE_MS - 1);
      expect(stream.calls).toEqual(["subscribe"]);
      jest.advanceTimersByTime(1);
      expect(stream.calls).toEqual(["subscribe", "close", "subscribe"]);
    } finally {
      stream.dispose();
      jest.useRealTimers();
    }
  });

  (isServer ? test.skip : test)("a stream that reconnects keeps saying so, and a slow first state is not cut off", () => {
    jest.useFakeTimers();
    const stream = follow(turn("running"));
    try {
      // The first state takes longer than a lease to arrive.
      stream.status("connecting");
      jest.advanceTimersByTime(AI_TURN_LEASE_MS * 2);
      expect(stream.calls).toEqual(["subscribe"]);
      stream.status("open");
      stream.emit(state(turn("running")));

      // The connection drops: the transport reconnects and brings a fresh state once it is back.
      stream.status("reconnecting");
      jest.advanceTimersByTime(AI_TURN_LEASE_MS * 3);
      expect(stream.calls).toEqual(["subscribe"]);
      expect(stream.controller.streamStatus()).toBe("reconnecting");
      stream.status("open");
      stream.emit(state(turn("running")));
      jest.advanceTimersByTime(AI_TURN_LEASE_MS);
      expect(stream.calls).toEqual(["subscribe", "close", "subscribe"]);
    } finally {
      stream.dispose();
      jest.useRealTimers();
    }
  });

  (isServer ? test.skip : test)("a turn that waits for the person is not silent, and a turn that runs again is watched again", () => {
    const approval: AiTurnBlock = {
      id: "tool-send",
      kind: "tool",
      callId: "send",
      name: "mail_send",
      args: {},
      status: "awaiting_approval",
      approval: { allowAlways: false },
    };
    jest.useFakeTimers();
    const stream = follow(turn("waiting_for_action", [approval]));
    try {
      stream.status("open");
      stream.emit(state(turn("waiting_for_action", [approval])));
      jest.advanceTimersByTime(AI_TURN_LEASE_MS * 3);
      expect(stream.calls).toEqual(["subscribe"]);
      stream.emit(state({ ...turn("running"), attempt: 2, seq: 1 }));
      jest.advanceTimersByTime(AI_TURN_LEASE_MS);
      expect(stream.calls).toEqual(["subscribe", "close", "subscribe"]);
    } finally {
      stream.dispose();
      jest.useRealTimers();
    }
  });

  (isServer ? test.skip : test)("a browser tool the controller ran is watched again once the server accepts its result", async () => {
    const actions: string[] = [];
    globalThis.fetch = Object.assign(
      async (request: RequestInfo | URL) => {
        actions.push(new URL(String(request), "http://cloud.test").pathname);
        return Response.json({});
      },
      { preconnect: originalFetch.preconnect },
    );
    const tool: AiTurnBlock = {
      id: "tool-run",
      kind: "tool",
      callId: "run",
      name: "code_run",
      args: { title: "Report" },
      status: "awaiting_client",
      frontendMode: "client",
    };
    jest.useFakeTimers();
    const stream = follow(turn("waiting_for_action", [tool]), { frontendTools: { code_run: async () => ({ ok: true }) } });
    try {
      stream.status("open");
      stream.emit(state(turn("waiting_for_action", [tool])));
      for (
        let i = 0;
        i < 20 && !stream.controller.activeTurn()?.blocks.some((block) => block.kind === "tool" && block.status === "completed");
        i++
      )
        await Promise.resolve();
      expect(actions).toEqual(["/api/ai/conversations/Chat01/turns/turn/actions/run"]);
      expect(JSON.parse(JSON.stringify(stream.controller.activeTurn()))).toMatchObject({
        status: "running",
        blocks: [{ status: "completed", result: { ok: true } }],
      });

      // The turn's next events never arrive.
      jest.advanceTimersByTime(AI_TURN_LEASE_MS);
      expect(stream.calls).toEqual(["subscribe", "close", "subscribe"]);
    } finally {
      stream.dispose();
      jest.useRealTimers();
    }
  });
});

test("conversation creation exposes HTTP refusal separately from an unknown network outcome", async () => {
  let response: () => Promise<Response> = async () => Response.json({ message: "Unavailable" }, { status: 404 });
  globalThis.fetch = Object.assign(async () => response(), { preconnect: originalFetch.preconnect });
  let dispose!: () => void;
  const controller = createRoot((cleanup) => {
    dispose = cleanup;
    return createAiChatController({ baseUrl: "/api/ai" });
  });
  try {
    expect(await controller.createConversation({ requestId: "11111111-1111-4111-8111-111111111111" })).toBeNull();
    expect(controller.creationErrorStatus()).toBe(404);
    response = async () => {
      throw new TypeError("Connection lost");
    };
    expect(await controller.createConversation({ requestId: "22222222-2222-4222-8222-222222222222" })).toBeNull();
    expect(controller.creationErrorStatus()).toBeNull();
  } finally {
    dispose();
  }
});
