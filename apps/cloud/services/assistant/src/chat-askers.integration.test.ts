import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as ai from "@k2b/cloud/ai";
import * as capabilityClient from "@k2b/cloud/capabilities/server";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { type CapabilityExecutionContext, type CloudRuntime, defineCapabilities } from "@k2b/cloud/contracts";
import { type AuthContext, type RequestAuthority, userFromActor } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { z } from "zod";
import { defaultAgentId, prepareAgents } from "../../../../../scripts/fixtures/agents";
import { aiConfigRequestScope } from "../../../../../scripts/fixtures/ai-config-scope";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { asAccount, inBrowser, inEveryWay, WAYS, type Way } from "../../../../../scripts/fixtures/chat-askers";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { prepareAssistantPage } from "./frontend/page.test-fixture";

// The pages need the compiler of the fixture above, so everything that may load one of them comes after it.
const { default: page } = await import("./frontend/page");
const { chatPage } = await import("./pwa/page");
const { default: api } = await import("./api");
const { assistantCapabilities } = await import("./capabilities");
const { agentHost } = await import("./chat-code/agent-host");
const { chatCodeToolRoutes } = await import("./chat-code/code-tool-routes");
const { chatFiles } = await import("./chat-code/file-transfer");
const { hostFetch } = await import("./chat-code/host-fetch");
const { encodePdfRequest } = await import("./chat-code/pdf-contracts");
const { chatPdf } = await import("./chat-code/pdf-service");
const runnerHost = await import("./chat-code/runner-code-host");
const { loadAssistantChatContextSnapshot } = await import("./chat-context");

const CHATS = ["own", "personal", "team", "private", "otherTeam", "foreign"] as const;
type Kind = (typeof CHATS)[number];
type Chat = { id: string; shortId: string };
/** The chats in which Anna may read, and those that something else than she herself may use for her. */
const READS: Kind[] = ["own", "personal", "team", "private"];
const USES: Kind[] = ["own", "personal", "team"];
/** The lists show the chats of her default agent only. */
const LISTED: Kind[] = ["own"];
/** What a program of the person hears that wants to write in their private chat. */
const ONLY_IN_PERSON = {
  en: "Only you can write in this chat. Open it in the browser.",
  de: "Nur du kannst in diesem Chat schreiben. Öffne ihn im Browser.",
};

/** What came back, and whether the chat was open to the one who asks. */
type Answer = { open: boolean; said?: unknown };
type Row = {
  /** `listed` shows a list. `read` looks into the chat. `use` writes, answers, starts or stops something there. */
  needs: "listed" | "read" | "use";
  /** It is there for a person only, and not for an account that acts for them. */
  noAccounts?: true;
  ask: (authority: RequestAuthority, chat: Chat) => Promise<Answer>;
};

/** A place in the Assistant that asks for a chat, each for its person and for everybody else (#7541). */
suiteFor("database", "valkey")("who reaches a chat through the Assistant", () => {
  useTestAppRegistry(["core", "assistant", "mail"]);
  const agents = prepareAgents();
  const bytes = new TextEncoder().encode("Example");
  const view = { path: "/views/rows-12345678.view.json", view: "table", title: "Rows", rows: 1, columns: 1, footer: false } as const;
  const spies: { mockRestore(): void }[] = [];
  /** What the Runner was told to do since the last call began. */
  const executed: unknown[] = [];
  const coreOrigin = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let shell: ReturnType<typeof prepareAssistantPage>;
  let routes: Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>;
  let anna: string;
  let ben: string;
  let clara: string;
  let annasAgent: string;
  let teamAgent: string;
  let teamAccount: string;
  /**
   * By the kind of the chat: of Anna's default agent, of a further agent of hers, of a team in which she has "Use", her
   * private chat, of a team in which she has nothing, and the chat of Ben. Clara has "Manage" in the team and at the agent
   * of the private chat.
   */
  const chats = {} as Record<Kind, Chat>;
  const missing: Chat = { id: crypto.randomUUID(), shortId: ai.createAiShortId() };
  let ordinal = 0;

  const addChat = async (agentId: string, privateTo: string | null = null): Promise<Chat> => {
    const shortId = ai.createAiShortId();
    const [chat] = await sql<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id, private_to, is_main)
      VALUES (${shortId}, 'Example chat', ${agentId}::uuid, ${privateTo}::uuid, ${privateTo !== null}) RETURNING id`;
    if (!chat) throw new Error("The prepared chat is missing");
    await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
      VALUES (${chat.id}::uuid, '/example.txt', ${bytes}, 'text/plain', ${bytes.byteLength}, 'assistant')`;
    return { id: chat.id, shortId };
  };

  beforeAll(async () => {
    // The host of Code names it to the Runner. Nothing here calls it.
    process.env.CLOUD_CORE_INTERNAL_ORIGIN = "http://core.test";
    database = await useMigratedDatabase("assistant_chat_askers");
    [anna, ben, clara] = [
      await agents.addPerson("Anna Example"),
      await agents.addPerson("Ben Example"),
      await agents.addPerson("Clara Example"),
    ];
    const grants = [
      { principal: { type: "user" as const, userId: anna }, level: "read" as const },
      { principal: { type: "user" as const, userId: clara }, level: "admin" as const },
    ];
    const team = await agents.addTeam({ grants });
    chats.own = await addChat(await defaultAgentId(anna));
    const personal = await agents.addPersonal(anna);
    [annasAgent, teamAgent, teamAccount] = [personal.accountId, team.id, team.accountId];
    chats.personal = await addChat(personal.id);
    chats.team = await addChat(team.id);
    chats.private = await addChat((await agents.addPrivateChats({ grants })).id, anna);
    chats.otherTeam = await addChat((await agents.addTeam()).id);
    chats.foreign = await addChat(await defaultAgentId(ben));

    shell = prepareAssistantPage();
    const manifest = compileCapabilityManifest(
      "example",
      defineCapabilities({
        protocolVersion: 2,
        queries: {
          read: {
            title: "Read",
            description: "Read an example",
            openWorld: false,
            input: z.object({}).strict(),
            data: z.unknown(),
            run: async () => ok({ data: {} }),
          },
        },
      }),
    );
    // Everything behind the question for the chat that leaves this process.
    spies.push(
      spyOn(ai, "listAssistantAiModels").mockResolvedValue([]),
      spyOn(ai, "readWebPageForPerson").mockResolvedValue({ status: "confirm", url: "https://example.com/" }),
      spyOn(ai, "createAiConversationView").mockResolvedValue(view),
      spyOn(ai, "selectAssistantAiModel").mockResolvedValue({ id: "example" }),
      spyOn(ai, "executeAiTask").mockResolvedValue({ output: "Example", usage: null }),
      spyOn(ai.aiToolAudit, "noteToolStarted").mockResolvedValue(true),
      spyOn(runnerHost, "createRunnerCodeHost").mockImplementation(() => ({
        has: () => false,
        execute: async (call) => ({ failed: true, error: `Execution ${executed.push(call)}` }),
        health: async () => {},
        close: async () => {},
      })),
      spyOn(chatPdf, "execute").mockResolvedValue({ pdf: bytes, contentType: "application/pdf" }),
      spyOn(services, "requestPublicHttps").mockImplementation(async () => ({ status: 200, headers: {}, body: bytes })),
      spyOn(capabilityClient, "getCapabilityCatalogApp").mockResolvedValue({
        ok: true,
        data: { appId: "example", appName: "Example", appDescription: "", appIcon: "", manifest },
      }),
      spyOn(capabilityClient, "invokeCapability").mockResolvedValue({ ok: true, data: { data: {} } }),
      spyOn(capabilityClient, "transferCapabilityStream").mockImplementation(async () => new Response("Example")),
    );

    // The sign-in has tests of its own. Here each request is signed in already, in every way that Cloud knows: in place of
    // the limit, the sign-in and the demand for a person, the first three handlers of the API, stands only the last one.
    for (const [index, route] of api.routes.slice(0, 3).entries()) {
      expect(route.method).toBe("ALL");
      spies.push(
        spyOn(route, "handler").mockImplementation(async (c, next) =>
          index === 2 && !c.get("user") ? c.json({ code: "FORBIDDEN", message: "A person is required" }, 403) : next(),
        ),
      );
    }
    for (const path of new Set(chatCodeToolRoutes.routes.filter((route) => route.method === "POST").map((route) => route.path))) {
      const signed = chatCodeToolRoutes.routes.filter((route) => route.path === path)[1];
      if (!signed) throw new Error("The handler for signed calls is missing");
      spies.push(spyOn(signed, "handler").mockImplementation(async (_c, next) => next()));
    }
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", aiConfigRequestScope);
    app.use("*", async (c, next) => {
      const { actor, accessSubject, credentialKind, credentialProof, scopes } = signedIn;
      c.set("actor", actor);
      c.set("accessSubject", accessSubject);
      c.set("credentialKind", credentialKind);
      c.set("credentialScopes", scopes);
      if (credentialProof) c.set("credentialProof", credentialProof);
      const user = userFromActor(actor);
      if (user) c.set("user", user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.route("/api/assistant", api);
    app.route("/tools", chatCodeToolRoutes);
    // The router asks for a person before both pages too.
    for (const path of ["/app/*", "/pwa/*"])
      app.use(path, async (c, next) => (c.get("user") ? next() : c.json({ code: "FORBIDDEN", message: "A person is required" }, 403)));
    app.get("/app/assistant", ...page);
    app.get("/pwa/assistant/c/:chat", ...chatPage);
    routes = app;
  }, 120_000);
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    shell?.restore();
    if (coreOrigin === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    else process.env.CLOUD_CORE_INTERNAL_ORIGIN = coreOrigin;
    await sql.close();
    await database?.drop();
  }, 60_000);

  /** Who sends the next request. */
  let signedIn: RequestAuthority;
  const send = async (authority: RequestAuthority, method: string, path: string, body?: unknown, locale = "en"): Promise<Response> => {
    signedIn = authority;
    return routes.request(`https://cloud.example.test${path}`, {
      method,
      headers: {
        "accept-language": locale,
        ...(body === undefined || body instanceof FormData ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
  };
  /** Open is only a real answer, and closed only a refusal. Everything else is a mistake of this test. */
  const answerOf = async (response: Response): Promise<Answer> => {
    const text = await response.text();
    if (response.status === 200) return { open: true };
    if (response.status === 403 || response.status === 404) return { open: false, said: { status: response.status, text } };
    throw new Error(`${response.status} ${text}`);
  };
  const callApi =
    (method: string, path: (chat: Chat) => string, body?: (chat: Chat) => unknown): Row["ask"] =>
    async (authority, chat) =>
      answerOf(await send(authority, method, `/api/assistant${path(chat)}`, body?.(chat)));
  const personOf = ({ accessSubject }: RequestAuthority) => (accessSubject.type === "user" ? accessSubject.userId : anna);

  const secret = { name: "API", origin: "https://api.example.com", header: "authorization", prefix: "" };
  const secretCall = { operation: "secret" as const, ...secret };
  /** Runs `ask` while a turn of this person waits for a secret in the chat. A chat that does not exist has no turn. */
  const inTurn = async <T>(authority: RequestAuthority, chat: Chat, ask: (turnId: string) => Promise<T>): Promise<T> => {
    const turnId = crypto.randomUUID();
    if (chat === missing) return ask(turnId);
    const block = { id: "block", kind: "tool", callId: "call", name: "code_secret", args: secret, status: "awaiting_client" };
    // Started in the app, so that the app may answer it too.
    const actor = { kind: "user", user: { id: personOf(authority) }, sessionKind: "app" };
    const config = { kind: "chat", input: "Example", actor };
    await sql`INSERT INTO ai.turns (id, short_id, conversation_id, status, run_config, live_blocks)
      VALUES (${turnId}::uuid, ${ai.createAiShortId()}, ${chat.id}::uuid, 'waiting_for_action', ${JSON.stringify(config)}::text::jsonb,
        ${JSON.stringify([{ ...block, frontendMode: "client" }])}::text::jsonb)`;
    try {
      return await ask(turnId);
    } finally {
      await sql`DELETE FROM ai.turns WHERE id = ${turnId}::uuid`;
    }
  };
  const clientCall = (chat: Chat, turnId: string) => ({
    conversationId: chat.shortId,
    turnId,
    callId: "call",
    clientId: "11111111-1111-4111-8111-111111111111",
    input: secretCall,
  });
  /** A request that waits for the answer of this person, as a run of Code left it behind. */
  const storedRequest = async (authority: RequestAuthority, chat: Chat): Promise<string> => {
    const id = crypto.randomUUID();
    const request = { url: "https://example.com/", method: "GET", headers: {} };
    const encrypted = await services.secrets.encrypt({ id, createdAt: Date.now(), scope: { conversationId: chat.id }, request, used: {} });
    await sql`DELETE FROM assistant.code_http_calls`;
    await sql`INSERT INTO assistant.code_http_calls (id, user_id, hash, encrypted)
      VALUES (${id}::uuid, ${personOf(authority)}::uuid, 'example', ${encrypted})`;
    return id;
  };
  /** A finished call of another app, whose bytes may still be fetched. */
  const storedCall = async (authority: RequestAuthority, chat: Chat): Promise<string> => {
    const id = crypto.randomUUID();
    const request = { id, name: "example.read", input: {}, conversationId: chat.id };
    const prepared = {
      appId: "example",
      localId: "read",
      kind: "query",
      schemaHash: "example",
      approval: null,
      title: "Read",
      review: null,
    };
    const stream = { id: "example", direction: "read", mediaType: "text/plain", size: 7, expiresAt: "2099-01-01T00:00:00.000Z" };
    await sql`DELETE FROM assistant.code_capability_calls`;
    await sql`INSERT INTO assistant.code_capability_calls (id, user_id, conversation_id, request, prepared, status, result)
      VALUES (${id}::uuid, ${personOf(authority)}::uuid, ${chat.id}, ${JSON.stringify(request)}::text::jsonb,
        ${JSON.stringify({ ...prepared, allowAlways: false, scope: null })}::text::jsonb, 'completed',
        ${JSON.stringify({ ok: true, data: { data: {}, stream } })}::text::jsonb)`;
    return id;
  };

  const callOf = (authority: RequestAuthority): CapabilityExecutionContext => ({
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: userFromActor(authority.actor),
    locale: "en",
    requestId: "chat-askers",
    origin: "http",
    signal: AbortSignal.timeout(20_000),
  });
  const search = (name: "chat.search" | "place.search", scoped = false): Row["ask"] => {
    const query = assistantCapabilities.queries[name];
    return async (authority, chat) => {
      const scope = scoped ? { scope: { type: "assistant.chat", id: chat.shortId } } : {};
      const found = await query.run(query.input.parse({ query: "Example", tags: [], limit: 20, ...scope }), callOf(authority));
      if (!found.ok) return { open: false, said: found.error };
      return { open: scoped || found.data.data.some(({ ref }) => ref.id === chat.shortId) };
    };
  };
  const atPlace =
    (ask: Row["ask"]): Row["ask"] =>
    async (authority, chat) => {
      await sql`UPDATE ai.conversations SET place_type = 'example.item', place_id = ${chat.shortId}, place_title = 'Example'
        WHERE id = ${chat.id}::uuid`;
      try {
        return await ask(authority, chat);
      } finally {
        await sql`UPDATE ai.conversations SET place_type = NULL, place_id = NULL, place_title = NULL WHERE id = ${chat.id}::uuid`;
      }
    };

  /** A tool says in its answer why it refuses. */
  const tool = async (authority: RequestAuthority, name: string, chat: Chat, input: unknown): Promise<Answer & { data?: unknown }> => {
    const response = await send(authority, "POST", `/tools/${name}`, { conversationId: chat.shortId, input });
    if (response.status !== 200) return answerOf(response);
    const answer = z
      .union([
        z.object({ ok: z.literal(true), data: z.unknown() }),
        z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
      ])
      .parse(await response.json());
    if (answer.ok) return { open: true, data: answer.data };
    if (answer.error.code === "ACCESS_DENIED" || answer.error.code === "ONLY_IN_PERSON") return { open: false, said: answer.error };
    throw new Error(JSON.stringify(answer.error));
  };
  const fileIn = (chat: Chat, path = "/example.txt") => ({ scope: "chat" as const, id: chat.shortId, path });
  /** The first call reaches the Runner. Everybody who asks for it again gets the answer of that one execution. */
  const runTool =
    (name: "code_run" | "code_inspect" | "code_stop" | "code_export", args: Record<string, unknown>): Row["ask"] =>
    (authority, chat) =>
      inTurn(authority, chat, async (turnId) => {
        executed.length = 0;
        const call = { turnId, callId: "call", name, args };
        const first = await tool(authority, name, chat, call);
        if (!first.open) {
          expect(executed).toEqual([]);
          return first;
        }
        try {
          expect(first.data).toMatchObject({ status: "running" });
          const again = async () =>
            z.looseObject({ status: z.string(), result: z.unknown() }).parse((await tool(authority, name, chat, call)).data);
          let answer = await again();
          while (answer.status === "running") answer = await again();
          expect(answer).toMatchObject({ status: "done", result: { error: "Execution 1" } });
          expect(await again()).toEqual(answer);
          expect(executed).toEqual([{ ...call, conversationId: chat.id }]);
          return { open: true };
        } finally {
          // The next one who asks starts without the host of this one.
          await agentHost.close();
        }
      });
  /** What Code that runs in a chat asks its host for. */
  const askHost = (authority: RequestAuthority, chat: Chat, path: string, init?: RequestInit, locale = "en"): Promise<Response> =>
    inTurn(authority, chat, async (turnId) => {
      const { signal } = new AbortController();
      const context = { ...callOf(authority), authority, conversationId: chat.id, locale, timeZone: "UTC", signal };
      const session: Parameters<typeof hostFetch>[1] = {
        phase: "running",
        id: crypto.randomUUID(),
        key: chat.id,
        conversationId: chat.id,
        turnId,
        context,
        lastUsed: 0,
        busy: new Set(["call"]),
        decisions: new Map(),
        capabilityTransport: async () => new Response(null, { status: 500 }),
        host: Promise.resolve({ execute: async () => null, health: async () => {}, close: async () => {} }),
      };
      return hostFetch(context, session, path, init);
    });
  const askHostForFiles = (authority: RequestAuthority, chat: Chat, path: string, init?: RequestInit, locale?: string) =>
    askHost(authority, chat, `/api/ai/conversations/${chat.id}/files${path}`, init, locale);
  const handOver = (): RequestInit => {
    const body = new FormData();
    body.append("file", new File([bytes], `example-${++ordinal}.txt`, { type: "text/plain" }));
    return { method: "POST", body };
  };
  const fromHost =
    (path: string, init?: () => RequestInit): Row["ask"] =>
    async (authority, chat) => {
      try {
        return await answerOf(await askHostForFiles(authority, chat, path, init?.()));
      } catch (error) {
        const said = error instanceof Error ? error.message : "";
        if (["ACCESS_DENIED", "Code execution is no longer authorized", ONLY_IN_PERSON.en].includes(said)) return { open: false, said };
        throw error;
      }
    };

  const ROUTES: Record<string, Row> = {
    "GET /workspace/sidebar": {
      needs: "listed",
      ask: async (authority, chat) => {
        const response = await send(authority, "GET", "/api/assistant/workspace/sidebar");
        if (response.status !== 200) return answerOf(response);
        const { conversations } = z.object({ conversations: z.array(z.object({ shortId: z.string() })) }).parse(await response.json());
        return { open: conversations.some(({ shortId }) => shortId === chat.shortId) };
      },
    },
    "GET /workspace/conversations/:conversationId/preview": {
      needs: "read",
      ask: callApi("GET", ({ shortId }) => `/workspace/conversations/${shortId}/preview`),
    },
    "GET /workspace/conversations/:conversationId/context": {
      needs: "read",
      ask: callApi("GET", ({ shortId }) => `/workspace/conversations/${shortId}/context`),
    },
    "GET /workspace/conversations/:conversationId/tabs": {
      needs: "read",
      ask: callApi("GET", ({ shortId }) => `/workspace/conversations/${shortId}/tabs`),
    },
    "PUT /workspace/conversations/:conversationId/tabs": {
      needs: "use",
      ask: callApi(
        "PUT",
        ({ shortId }) => `/workspace/conversations/${shortId}/tabs`,
        () => ({ state: { tabs: [], layout: null, front: null }, revision: 0 }),
      ),
    },
    "GET /workspace/conversations/:conversationId/sources": {
      needs: "read",
      ask: callApi("GET", ({ shortId }) => `/workspace/conversations/${shortId}/sources`),
    },
    "POST /workspace/conversations/:conversationId/web-reader": {
      needs: "use",
      ask: callApi(
        "POST",
        ({ shortId }) => `/workspace/conversations/${shortId}/web-reader`,
        () => ({ url: "https://example.com/" }),
      ),
    },
    "POST /chat-code/runtime/views": {
      needs: "use",
      noAccounts: true,
      ask: callApi(
        "POST",
        () => "/chat-code/runtime/views",
        ({ shortId }) => ({ conversationId: shortId, turnId: "turn", runId: "run", index: 0, view: {} }),
      ),
    },
    "POST /chat-code/runtime/ai": {
      needs: "use",
      ask: callApi(
        "POST",
        () => "/chat-code/runtime/ai",
        ({ shortId }) => ({ scope: { conversationId: shortId }, request: { kind: "generate_text", prompt: "Example" } }),
      ),
    },
    "POST /chat-code/runtime/pdf": {
      needs: "use",
      ask: callApi(
        "POST",
        ({ shortId }) => `/chat-code/runtime/pdf?conversationId=${shortId}`,
        () => encodePdfRequest({ operation: "render", html: "<p>Example</p>" }),
      ),
    },
    "POST /chat-code/runtime/secrets/list": {
      needs: "use",
      ask: callApi(
        "POST",
        () => "/chat-code/runtime/secrets/list",
        ({ shortId }) => ({ conversationId: shortId }),
      ),
    },
    "PUT /chat-code/runtime/secrets": {
      needs: "use",
      ask: async (authority, chat) => {
        await sql`DELETE FROM assistant.http_secrets`;
        return callApi(
          "PUT",
          () => "/chat-code/runtime/secrets",
          ({ shortId }) => ({
            scope: { conversationId: shortId },
            secret: { ...secret, value: "made-up-value", expectedRevision: null },
          }),
        )(authority, chat);
      },
    },
    "POST /chat-code/runtime/secrets/remove": {
      needs: "use",
      ask: async (authority, chat) => {
        const revision = crypto.randomUUID();
        await sql`DELETE FROM assistant.http_secrets`;
        await sql`INSERT INTO assistant.http_secrets (user_id, scope, name, origin, header, prefix, encrypted, revision)
          VALUES (${personOf(authority)}::uuid, ${`chat:${chat.id}`}, ${secret.name}, ${secret.origin}, ${secret.header}, '', 'example', ${revision}::uuid)`;
        const answer = await callApi(
          "POST",
          () => "/chat-code/runtime/secrets/remove",
          ({ shortId }) => ({ scope: { conversationId: shortId }, name: secret.name, revision }),
        )(authority, chat);
        expect(await sql`SELECT 1 FROM assistant.http_secrets`).toHaveLength(answer.open ? 0 : 1);
        return answer;
      },
    },
    "POST /chat-code/runtime/http": {
      needs: "use",
      ask: async (authority, chat) => {
        await sql`DELETE FROM assistant.code_http_calls`;
        return callApi(
          "POST",
          () => "/chat-code/runtime/http",
          ({ shortId }) => ({
            id: crypto.randomUUID(),
            createdAt: Date.now(),
            scope: { conversationId: shortId },
            request: { url: "https://example.com/" },
          }),
        )(authority, chat);
      },
    },
    "POST /chat-code/runtime/http/:id": {
      needs: "use",
      ask: async (authority, chat) => {
        const id = await storedRequest(authority, chat);
        return callApi(
          "POST",
          () => `/chat-code/runtime/http/${id}`,
          () => ({ approved: true }),
        )(authority, chat);
      },
    },
    "POST /chat-code/runtime/capabilities": {
      needs: "use",
      noAccounts: true,
      ask: callApi(
        "POST",
        () => "/chat-code/runtime/capabilities",
        ({ shortId }) => ({ id: crypto.randomUUID(), name: "example.read", input: {}, conversationId: shortId }),
      ),
    },
    "POST /chat-code/runtime/capabilities/:id/resolve": {
      needs: "use",
      noAccounts: true,
      ask: async (authority, chat) => {
        const id = await storedCall(authority, chat);
        return callApi(
          "POST",
          () => `/chat-code/runtime/capabilities/${id}/resolve`,
          () => ({ approved: true }),
        )(authority, chat);
      },
    },
    "POST /chat-code/runtime/capabilities/:id/stream/:verb": {
      needs: "use",
      noAccounts: true,
      ask: async (authority, chat) => {
        const id = await storedCall(authority, chat);
        return callApi("POST", () => `/chat-code/runtime/capabilities/${id}/stream/read`)(authority, chat);
      },
    },
    "POST /chat-code/runtime/claim": {
      needs: "use",
      ask: (authority, chat) =>
        inTurn(authority, chat, (turnId) =>
          callApi(
            "POST",
            () => "/chat-code/runtime/claim",
            () => clientCall(chat, turnId),
          )(authority, chat),
        ),
    },
    "POST /chat-code/runtime/complete": {
      needs: "use",
      ask: (authority, chat) =>
        inTurn(authority, chat, async (turnId) => {
          const call = clientCall(chat, turnId);
          await sql`INSERT INTO assistant.code_client_calls (user_id, turn_id, call_id, client_id, input)
            VALUES (${personOf(authority)}::uuid, ${turnId}::uuid, ${call.callId}, ${call.clientId}::uuid,
              ${JSON.stringify(ai.CodeRuntimeInput.parse(call.input))}::text::jsonb)`;
          return callApi(
            "POST",
            () => "/chat-code/runtime/complete",
            () => ({ ...call, result: { configured: true, name: secret.name } }),
          )(authority, chat);
        }),
    },
  };
  /** These lead to no chat. */
  const WITHOUT_CHAT = [
    "GET /chat-code/runtime/chunks/:name",
    "GET /code-list/managed",
    "GET /workspace/web-reader",
    "POST /code-list/stats",
  ];
  const TOOLS: Record<string, Row> = {
    code_files: {
      needs: "read",
      noAccounts: true,
      ask: (authority, chat) => tool(authority, "code_files", chat, { scope: "chat", id: chat.shortId }),
    },
    code_file_stat: {
      needs: "read",
      noAccounts: true,
      ask: (authority, chat) => tool(authority, "code_file_stat", chat, { file: fileIn(chat) }),
    },
    code_file_copy: {
      needs: "use",
      noAccounts: true,
      ask: async (authority, chat) => {
        const source = await tool(authority, "code_file_stat", chat, { file: fileIn(chat) });
        const reference = source.open
          ? z.object({ data: z.object({ reference: z.object({ version: z.string() }) }) }).parse(source.data).data.reference
          : { version: "unknown" };
        return tool(authority, "code_file_copy", chat, {
          source: { ...fileIn(chat), version: reference.version },
          destination: fileIn(chat, `/copy-${++ordinal}.txt`),
          expectedVersion: null,
        });
      },
    },
    code_run: { needs: "read", noAccounts: true, ask: runTool("code_run", { code: "export default () => 1" }) },
    code_inspect: { needs: "read", noAccounts: true, ask: runTool("code_inspect", { runId: "run" }) },
    code_stop: { needs: "read", noAccounts: true, ask: runTool("code_stop", { runId: "run" }) },
    code_export: { needs: "read", noAccounts: true, ask: runTool("code_export", { runId: "run", name: "example.csv" }) },
  };
  const QUERIES: Record<string, Row> = {
    "chat.file.read.v1": {
      needs: "read",
      noAccounts: true,
      ask: async (authority, chat) => {
        const { run, stream, input } = assistantCapabilities.queries["chat.file.read.v1"];
        try {
          const issued = await run(input.parse({ chatId: chat.shortId, path: "/example.txt" }), callOf(authority));
          return answerOf(await stream.read(issued.data.stream, callOf(authority)));
        } catch (error) {
          const refused = z.object({ code: z.literal("FORBIDDEN"), message: z.string() }).safeParse(error);
          if (refused.success) return { open: false, said: refused.data };
          throw error;
        }
      },
    },
    "chat.read": {
      needs: "read",
      ask: async (authority, chat) => {
        const query = assistantCapabilities.queries["chat.read"];
        const found = await query.run(query.input.parse({ id: chat.shortId }), callOf(authority));
        return found.ok ? { open: true } : { open: false, said: found.error };
      },
    },
    "chat.search": { needs: "listed", ask: search("chat.search") },
    "place.search": { needs: "listed", ask: atPlace(search("place.search")) },
  };
  const OTHER: Record<string, Row> = {
    "the search for messages in one chat": { needs: "read", ask: search("chat.search", true) },
    "the page in the browser": {
      needs: "read",
      ask: async (authority, { shortId }) => {
        const { open } = await answerOf(await send(authority, "GET", `/app/assistant?conversation=${shortId}`));
        return { open };
      },
    },
    "the page in the app": {
      needs: "read",
      ask: async (authority, { shortId }) => {
        const { open } = await answerOf(await send(authority, "GET", `/pwa/assistant/c/${shortId}`));
        return { open };
      },
    },
    // These three ask the host of Code directly. In Cloud no account gets this far: a turn that an account started has no
    // tools, and `requireToolChat()` refuses an account at every tool of Code.
    "the host of Code, asked directly for the list of files": { needs: "read", ask: fromHost("") },
    "the host of Code, asked directly for the bytes of a file": { needs: "read", ask: fromHost("/content?path=/example.txt") },
    "the host of Code, asked directly to keep a file": { needs: "use", ask: fromHost("", handOver) },
  };

  const whileAnnaIs = async <T>(state: "locked" | "expired", ask: () => Promise<T>): Promise<T> => {
    await (state === "locked"
      ? sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna}::uuid`
      : sql`UPDATE auth.users SET account_expires = '2020-01-01T00:00:00Z' WHERE id = ${anna}::uuid`);
    try {
      return await ask();
    } finally {
      await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${anna}::uuid`;
    }
  };
  const openFor = async ({ ask }: Row, authority: RequestAuthority) => {
    const found: Kind[] = [];
    for (const kind of CHATS) if ((await ask(authority, chats[kind])).open) found.push(kind);
    return found;
  };
  const expected = ({ needs, noAccounts }: Row, way: Way, authority: RequestAuthority) => {
    if (noAccounts && authority.actor.kind !== "user") return [];
    if (needs === "listed") return LISTED;
    return needs === "read" || WAYS[way].inPerson ? READS : USES;
  };

  test.each(Object.entries({ ...ROUTES, ...TOOLS, ...QUERIES, ...OTHER }))(
    "%s",
    async (_name, row) => {
      const browser = await inBrowser(anna);
      for (const [way, authority] of Object.entries(await inEveryWay(anna, annasAgent)) as [Way, RequestAuthority][])
        expect([way, await openFor(row, authority)]).toEqual([way, expected(row, way, authority)]);
      // The sign-in would stop a locked person before this. The chat does not rely on it.
      for (const state of ["locked", "expired"] as const)
        expect([state, await whileAnnaIs(state, () => openFor(row, browser))]).toEqual([state, []]);
      expect(["an account of its own", await openFor(row, await asAccount(teamAccount))]).toEqual(["an account of its own", []]);

      const stranger = await inBrowser(ben);
      expect(["a stranger", await openFor(row, stranger)]).toEqual(["a stranger", ["foreign"]]);
      // Nothing tells a stranger whether the chat exists.
      const nowhere = await row.ask(stranger, missing);
      expect(nowhere.open).toBe(false);
      for (const kind of USES) expect([kind, await row.ask(stranger, chats[kind])]).toEqual([kind, nowhere]);
      // Who manages an agent uses the chats of its team. A private chat there is one that does not exist.
      const manager = await inBrowser(clara);
      expect(["who manages", await openFor(row, manager)]).toEqual(["who manages", row.needs === "listed" ? [] : ["team"]]);
      expect(["who manages", await row.ask(manager, chats.private)]).toEqual(["who manages", await row.ask(manager, missing)]);
    },
    60_000,
  );

  test("every route, tool, query and action of the Assistant stands above", () => {
    const routesOf = (from: { routes: { method: string; path: string }[] }) =>
      [...new Set(from.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`))].sort();
    expect(routesOf(api)).toEqual([...Object.keys(ROUTES), ...WITHOUT_CHAT].sort());
    expect(routesOf(chatCodeToolRoutes)).toEqual(
      Object.keys(TOOLS)
        .map((name) => `POST /${name}`)
        .sort(),
    );
    expect(Object.keys(assistantCapabilities.queries).sort()).toEqual(Object.keys(QUERIES).sort());
    expect("actions" in assistantCapabilities).toBe(false);
  });

  test("a program learns why it may not write in a private chat and where to go on, and a stranger learns nothing", async () => {
    const program = (await inEveryWay(anna, annasAgent))["OAuth program"];
    const stranger = await inBrowser(ben);
    const { shortId } = chats.private;
    const tabs = `/api/assistant/workspace/conversations/${shortId}/tabs`;
    const empty = { state: { tabs: [], layout: null, front: null }, revision: 0 };
    const list = (authority: RequestAuthority, locale: string) =>
      send(authority, "POST", "/api/assistant/chat-code/runtime/secrets/list", { conversationId: shortId }, locale);
    const copyInto = async (authority: RequestAuthority, from: Chat, to: Chat, review: boolean, locale: string) => {
      const input = { source: { ...fileIn(from), version: "unknown" }, destination: fileIn(to, "/refused.txt"), expectedVersion: null };
      return (await send(authority, "POST", "/tools/code_file_copy", { conversationId: from.shortId, input, review }, locale)).json();
    };
    // Code names only the type of what it sends. The host knows in which language the person reads the answer.
    const storeView = (authority: RequestAuthority, chat: Chat, locale: string) =>
      askHost(
        authority,
        chat,
        "/api/assistant/chat-code/runtime/views",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ conversationId: chat.id, turnId: "turn", runId: "run", index: 0, view: {} }),
        },
        locale,
      );
    for (const [locale, message] of Object.entries(ONLY_IN_PERSON)) {
      const [saved, listed] = [await send(program, "PUT", tabs, empty, locale), await list(program, locale)];
      expect([saved.status, await saved.json()]).toMatchObject([403, { code: "FORBIDDEN", message }]);
      expect([listed.status, await listed.json()]).toEqual([403, { code: "ONLY_IN_PERSON", message }]);
      // A tool answers for the model and for the card before the approval. Both need the sentence, not its code.
      for (const review of [true, false])
        expect(await copyInto(program, chats.own, chats.private, review, locale)).toEqual({
          ok: false,
          error: { code: "ONLY_IN_PERSON", message, status: 403 },
        });
      await expect(askHostForFiles(program, chats.private, "", handOver(), locale)).rejects.toThrow(message);
      const view = await storeView(program, chats.private, locale);
      expect([view.status, await view.json()]).toEqual([403, { code: "ONLY_IN_PERSON", message }]);
    }
    for (const chat of [chats.private, missing]) {
      await expect(askHostForFiles(stranger, chat, "", handOver())).rejects.toThrow("Code execution is no longer authorized");
      await expect(storeView(stranger, chat, "en")).rejects.toThrow("Code execution is no longer authorized");
    }
    expect(await copyInto(stranger, chats.foreign, chats.private, false, "en")).toEqual(
      await copyInto(stranger, chats.foreign, missing, false, "en"),
    );
    expect((await send(stranger, "PUT", tabs, empty)).status).toBe(404);
    expect(await (await list(stranger, "en")).json()).toMatchObject({ code: "HTTP_DENIED" });
  });

  test("the details of a chat name five files, first what the person brought, and count the others", async () => {
    const chat = await addChat(await defaultAgentId(anna));
    try {
      await sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
        SELECT ${chat.id}::uuid, path, ${bytes}, 'text/plain', ${bytes.byteLength}, 'assistant', at FROM (
          SELECT '/brought-' || n || '.txt', TIMESTAMPTZ '2026-01-01' + n * INTERVAL '1 day' FROM generate_series(1, 3) n
          UNION ALL SELECT '/temp/run/step-' || n || '.txt', TIMESTAMPTZ '2030-01-01' + n * INTERVAL '1 day' FROM generate_series(1, 200) n
        ) file(path, at)`;
      const response = await send(await inBrowser(anna), "GET", `/api/assistant/workspace/conversations/${chat.shortId}/preview`);
      const { files, fileCount } = z
        .object({ files: z.array(z.object({ path: z.string() })), fileCount: z.number() })
        .parse(await response.json());
      expect(files.map(({ path }) => path)).toEqual([
        "/example.txt",
        "/brought-3.txt",
        "/brought-2.txt",
        "/brought-1.txt",
        "/temp/run/step-200.txt",
      ]);
      expect(fileCount).toBe(204);
    } finally {
      await sql`DELETE FROM ai.conversations WHERE id = ${chat.id}::uuid`;
    }
  });

  test("a file goes only from a chat that the person reads into one that the request may use", async () => {
    const ways = await inEveryWay(anna, annasAgent);
    const copy = async (authority: RequestAuthority, from: Chat, to: Chat) => {
      // Anna herself reads the version, so that only the copy decides.
      const identity = { authority: ways.browser, actor: ways.browser.actor, accessSubject: ways.browser.accessSubject };
      const version = from === chats.foreign ? "unknown" : ((await chatFiles.read(fileIn(from), identity))?.reference.version ?? "unknown");
      const destination = fileIn(to, `/copy-${++ordinal}.txt`);
      const { open } = await tool(authority, "code_file_copy", chats.own, {
        source: { ...fileIn(from), version },
        destination,
        expectedVersion: null,
      });
      const [stored] = await sql`SELECT 1 FROM ai.files WHERE conversation_id = ${to.id}::uuid AND path = ${destination.path}`;
      expect(Boolean(stored)).toBe(open);
      return open;
    };
    expect(await copy(ways["OAuth program"], chats.private, chats.own)).toBe(true);
    expect(await copy(ways["OAuth program"], chats.own, chats.private)).toBe(false);
    expect(await copy(ways.browser, chats.own, chats.private)).toBe(true);
    expect(await copy(ways.browser, chats.own, chats.foreign)).toBe(false);
    expect(await copy(ways.browser, chats.foreign, chats.own)).toBe(false);
  });

  test("bytes, requests and calls that were granted ask for the chat again when they leave", async () => {
    const browser = await inBrowser(anna);
    const { run, stream, input } = assistantCapabilities.queries["chat.file.read.v1"];
    /** Takes what Anna was given in the chat of the team and uses it after `change`. */
    const after = async (change: string, lose: () => Promise<unknown>, back: () => Promise<unknown>) => {
      const issued = await run(input.parse({ chatId: chats.team.shortId, path: "/example.txt" }), callOf(browser));
      const [request, call] = [await storedRequest(browser, chats.team), await storedCall(browser, chats.team)];
      const late = async () => [
        await stream.read(issued.data.stream, callOf(browser)).then(
          () => "open",
          () => "closed",
        ),
        (await send(browser, "POST", `/api/assistant/chat-code/runtime/http/${request}`, { approved: true })).status,
        (await send(browser, "POST", `/api/assistant/chat-code/runtime/capabilities/${call}/stream/read`)).status,
      ];
      await lose();
      try {
        expect([change, await late()]).toEqual([change, ["closed", 403, 403]]);
      } finally {
        await back();
      }
      // The refusal took nothing away: with the access back, each of them still works once.
      expect([change, await late()]).toEqual([change, ["open", 200, 200]]);
    };
    const grantTo = (personId: string) => sql`UPDATE auth.access SET user_id = ${personId}::uuid
      WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${teamAgent}::uuid)`;
    await after(
      "Ben got the place of Anna in the team",
      () => grantTo(ben),
      () => grantTo(anna),
    );
    const archive = (at: Date | null) => sql`UPDATE ai.conversations SET archived_at = ${at} WHERE id = ${chats.team.id}::uuid`;
    await after(
      "the chat went into the archive",
      () => archive(new Date("2026-01-01T00:00:00Z")),
      () => archive(null),
    );
    const status = (value: string) => sql`UPDATE auth.users SET status = ${value} WHERE id = ${anna}::uuid`;
    await after(
      "Anna was locked",
      () => status("locked"),
      () => status("active"),
    );
  });

  test("the context of a chat names what an agent knows about the reader, and never what it knows about somebody else", async () => {
    const caller = { transport: async () => Response.json({ recordings: [] }) };
    for (const [person, content] of [
      [anna, "Anna likes linen"],
      [ben, "Ben likes velvet"],
    ] as const) {
      const agent = await ai.ensureDefaultAgent({ userId: person });
      if (!agent.ok) throw new Error(agent.error.message);
      await sql`INSERT INTO ai.memories (short_id, agent_id, user_id, kind, content, source_conversation_id)
        VALUES (${ai.createAiShortId()}, ${agent.data.id}::uuid, ${person}::uuid, 'fact', ${content}, ${chats.own.id}::uuid)`;
    }
    const memoriesFor = async (person: string) =>
      (await loadAssistantChatContextSnapshot(await inBrowser(person), chats.own.shortId, { timeZone: "UTC", caller }))?.memories.map(
        (memory) => memory.content,
      );
    expect(await memoriesFor(anna)).toEqual(["Anna likes linen"]);
    expect(await memoriesFor(ben)).toBeUndefined();
  });
});
