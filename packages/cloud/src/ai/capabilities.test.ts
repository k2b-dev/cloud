import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { defineTool, memoryStore, nessi, type ProviderRequest, type StoreEntry, toolToSpec } from "@k2b/nessi";
import type { Provider } from "@k2b/nessi/ai";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { type CapabilityActionReviewData, CapabilityActionReviewSchema, defineCapabilities } from "../contracts/capabilities";
import { geoMapContract } from "../contracts/geo-map";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import { coreSettings } from "../services";
import { aiChatAccessSubject } from "./assistant-models";
import {
  aiCapabilityInputSchema,
  aiCapabilityToolName,
  buildAiCapabilityAppCatalog,
  buildAiCapabilityCatalog,
  buildAiToolCatalog,
  createAiToolResolver as buildAiToolResolver,
  createAiResourceReaderTool,
  createAiToolMetaTools,
  createLoadedAiCapabilityTools,
  createRunToolStore,
  listAiCapabilityApps,
  reduceAiCapabilityInputSchema,
  searchAiTools,
} from "./capabilities";
import * as credentials from "./credentials";
import type { AiBoundView } from "./current-view";
import { createConfiguredDefaultCloudAiTools } from "./default-tools";
import { aiModelAccess } from "./model-access";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { createAiProvider } from "./provider";
import * as connections from "./provider-connections";
import { inferenceProvider } from "./quota-provider";
import { userResourceContext } from "./resource-context.test-fixture";
import * as settings from "./settings";
import { createCloudAiLoadSkillTool } from "./skill-tool";
import { aiSkills } from "./skills";
import { composeAiSystemPrompt } from "./system-prompt";
import { prepareAiTools } from "./tools";
import { applyAiTurnPolicy } from "./turn-policy";
import type { AiModelProfile } from "./types";

const createAiToolResolver = (input: Parameters<typeof buildAiToolResolver>[0]) => {
  let entries: CapabilityRegistryEntry[] = [];
  return buildAiToolResolver({
    ...input,
    ...(input.listRegistry
      ? {
          listRegistry: async () => {
            entries = await input.listRegistry!();
            return entries;
          },
        }
      : {}),
    listApps:
      input.listApps ??
      (async () =>
        entries.map(
          (entry): AppRegistryEntry => ({
            id: entry.appId,
            name: entry.appName,
            description: entry.appDescription,
            icon: entry.appIcon,
            routes: [],
            baseUrl: "http://test.invalid",
          }),
        )),
  });
};

afterEach(() => mock.restore());

const configureAudio = async (audioModelId = "speech") => {
  const audio: AiModelProfile = {
    modelId: "speech",
    providerId: "speech",
    variantLabel: "Standard",
    description: "",
    icon: { kind: "provider" },
    showInPicker: true,
    id: "speech",
    label: "Speech",
    provider: "openai-compatible",
    model: "whisper",
    baseURL: "https://example.invalid/v1",
    enabled: true,
    capabilities: ["transcription"],
    dataBoundary: "private",
  };
  const chat: AiModelProfile = { ...audio, id: "chat", capabilities: ["tools"] };
  const state = aiSettingsFixture({
    enabled: true,
    assignments: [aiAssignmentFixture("balanced", chat.id), aiAssignmentFixture("audio", audioModelId)],
    profiles: [chat, audio],
  });
  spyOn(settings, "readAiSettingsState").mockResolvedValue(state);
  spyOn(coreSettings, "get").mockResolvedValue(audioModelId);
  spyOn(credentials, "getAiCredential").mockResolvedValue(null);
  spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
};

describe("capability action review details", () => {
  test("validates semantic date formats without changing ordinary text", () => {
    expect(
      CapabilityActionReviewSchema.parse({
        message: "Schedule the event.",
        details: [
          { label: "Day", value: "2026-08-20", format: "date" },
          { label: "Local day", value: "2026-08-20T00:00:00+02:00", format: "date" },
          { label: "Starts", value: "2026-08-20T09:00:00+02:00", format: "date-time" },
          { label: "Window", value: "After approval" },
        ],
      }).details,
    ).toEqual([
      { label: "Day", value: "2026-08-20", format: "date" },
      { label: "Local day", value: "2026-08-20T00:00:00+02:00", format: "date" },
      { label: "Starts", value: "2026-08-20T09:00:00+02:00", format: "date-time" },
      { label: "Window", value: "After approval" },
    ]);
    expect(
      CapabilityActionReviewSchema.safeParse({
        message: "Schedule the event.",
        details: [{ label: "Starts", value: "tomorrow morning", format: "date-time" }],
      }).success,
    ).toBeFalse();
  });
});

const capabilityApp = (
  appId: string,
  appName = appId,
  query = { title: "List items", description: "List the items this user can read." },
  appDescription = "",
): CapabilityRegistryEntry => {
  const compiled = compileCapabilities(
    appId,
    defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "One item." } },
      queries: {
        list: {
          title: query.title,
          description: query.description,
          input: z
            .object({
              query: z.string().min(2).max(80).describe("Optional title text.").optional(),
              status: z.enum(["open", "done"]).describe("Optional status filter.").optional(),
            })
            .strict(),
          data: z.array(z.object({ id: z.string() }).strict()),
          openWorld: false,
          run: async () => ok({ data: [] }),
        },
      },
      actions: {
        create: {
          title: "Create item",
          description: "Create an item in an accessible collection.",
          input: z.object({ title: z.string().min(1).max(120).describe("Item title.") }).strict(),
          data: z.object({ id: z.string() }).strict(),
          destructive: false,
          openWorld: false,
          idempotency: "none",
          approval: "rememberable",
          review: async ({ title }) => ok({ message: `Create ${title}.`, approvalScope: "collection:default" }),
          run: async () => ok({ data: { id: "created" } }),
        },
      },
    }),
  );
  return {
    appId,
    appName,
    appIcon: "ti ti-box",
    appAccent: "#0f766e",
    appDescription,
    endpoint: `http://${appId}:3000/api/_internal/capabilities/v1`,
    manifest: compiled.manifest,
  };
};

const actor = {
  kind: "user" as const,
  user: {
    id: "11111111-1111-4111-8111-111111111111",
    uid: "ai-user",
    provider: "local" as const,
    profile: "user" as const,
    displayName: "AI User",
    mail: "ai@example.test",
    givenname: "AI",
    sn: "User",
    roles: ["user" as const],
    accountExpires: null,
    avatarHash: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  },
};

const mailWithReader = (): CapabilityRegistryEntry => {
  const compiled = compileCapabilities(
    "mail",
    defineCapabilities({
      protocolVersion: 2,
      types: { conversation: { title: "Conversation", description: "A conversation.", reader: "conversation.read" } },
      queries: {
        "conversation.read": {
          title: "Read conversation",
          description: "Read a conversation.",
          input: z.object({ id: z.string().describe("Conversation id.") }).strict(),
          data: z.object({ id: z.string() }).strict(),
          openWorld: false,
          run: async ({ id }) => ok({ data: { id } }),
        },
      },
    }),
  );
  return { ...capabilityApp("mail", "Mail"), manifest: compiled.manifest };
};

test("Mail requests keep the shared prompt prefix and expose only the current tool schemas", async () => {
  const shape = z.object({
    messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
    tools: z.array(z.object({ function: z.object({ name: z.string() }).passthrough() }).passthrough()),
  });
  const requests: string[] = [];
  const observed: (number | undefined)[] = [];
  const responses = [undefined, 0, 500, 700, 780, 0, 250, 400, 500, 550] as const;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const cached = responses[requests.length];
      requests.push(await request.text());
      const event = {
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 3,
          ...(cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: cached } }),
        },
      };
      return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: ' + JSON.stringify(event) + "\n\ndata: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  const status = spyOn(connections, "recordAiProviderStatus").mockResolvedValue(undefined);
  try {
    const profile = aiModelFixture({ provider: "openai-compatible", baseURL: "http://127.0.0.1:" + server.port + "/v1" });
    const provider = inferenceProvider(
      createAiProvider(profile, "fixture"),
      profile,
      { kind: "chat", task: "chat" },
      {
        begin: async () => ({ id: "12345678-0000-4000-8000-000000000001", maxOutputTokens: undefined }),
        finish: async (_id, usage) => {
          observed.push(usage?.cacheRead);
        },
        heartbeat: async () => {},
      },
    );
    let apps = [capabilityApp("mail", "Mail", { title: "List conversations", description: "Search email conversations." })];
    const store = createRunToolStore([]);
    const conversationId = "chat";
    let hint = "";
    const resolver = (currentView?: AiBoundView) =>
      createAiToolResolver({
        conversationId,
        actor,
        authority: { actor, accessSubject: aiChatAccessSubject(actor)!, credentialKind: "session", scopes: [] },
        currentView,
        staticTools: [],
        store,
        listRegistry: async () => apps,
        onPrepared: (snapshot) => {
          hint = snapshot.discoveryHint;
        },
        execute: async () => ({ data: [] }),
      });
    const history = memoryStore();
    const resolve = resolver();
    const turn = async (minute: number, options: { view?: AiBoundView; instructions?: string; hint?: string } = {}) => {
      const policy = applyAiTurnPolicy({
        provider,
        tools: options.view ? resolver(options.view) : resolve,
        discoveryHint: () => hint,
        issuedToolRounds: 0,
        completedToolRounds: 0,
        deadline: null,
        runBudgetMs: null,
      });
      const systemPrompt = composeAiSystemPrompt({
        globalInstructions: options.instructions ?? "Use plain language.",
        user: actor.user,
        chatId: conversationId,
        timeZone: "UTC",
        locale: "en",
        now: new Date(Date.UTC(2026, 6, 8, 10, minute)),
        toolDiscoveryEnabled: true,
        appToolsEnabled: true,
        toolHints: [
          { name: "calculate", hint: options.hint ?? "Calculate." },
          { name: "present", hint: "Deliver files." },
        ],
      });
      const run = nessi({ provider: policy.provider, store: history, tools: policy.tools, systemPrompt, input: "Read my email." });
      for await (const event of run) if (event.type === "loop_end") expect(event.reason).toBe("stop");
      const last = shape.parse(JSON.parse(requests.at(-1)!));
      const prompt = last.messages.find((m) => m.role === "system")?.content;
      if (typeof prompt !== "string") throw new Error("Missing serialized system prompt");
      return { prompt, tools: last.tools };
    };
    const first = await turn(30);
    const second = await turn(31);
    expect(second.tools).toEqual(first.tools);
    expect(first.prompt.replace("10:30", "10:31")).toBe(second.prompt);
    expect(first.prompt.indexOf("10:30")).toBeGreaterThan(first.prompt.length * 0.95);
    expect(first.prompt).toContain("Live capability apps: mail (Mail)");
    const loader = (await resolve()).find((t) => t.def.name === "load_tools");
    if (loader?.kind !== "server") throw new Error("No loader");
    const result = await loader.execute(
      { names: ["mail.list", "mail.missing"] },
      {
        signal: new AbortController().signal,
        requestApproval: async () => true,
        requestClientTool: async <T>() => undefined as T,
      },
    );
    expect(result).toMatchObject({
      loaded: [{ name: "mail.list", call: "mail__query__list" }],
      unavailable: [{ name: "mail.missing", reason: "unknown" }],
    });
    const loaded = await turn(32);
    expect(loaded.tools.slice(0, first.tools.length)).toEqual(first.tools);
    expect(loaded.tools.at(-1)?.function.name).toBe("mail__query__list");
    const warm = await turn(33);
    expect(warm.tools).toEqual(loaded.tools);
    expect(warm.prompt).toBe(loaded.prompt.replace("10:32", "10:33"));
    apps = [capabilityApp("mail", "Mail", { title: "List conversations", description: "Search the current mailbox." })];
    const changed = await turn(34);
    expect(changed.tools.slice(0, -1)).toEqual(warm.tools.slice(0, -1));
    expect(JSON.stringify(changed.tools.at(-1))).toContain("Search the current mailbox.");
    expect(changed.prompt).toBe(warm.prompt.replace("10:33", "10:34"));
    apps = [];
    const revoked = await turn(35);
    expect(revoked.tools).toEqual(first.tools);
    expect(revoked.prompt).toContain("Previously loaded tools that are not available now: mail.list");
    apps = [mailWithReader()];
    const view = (id: string): AiBoundView => ({
      userId: actor.user.id,
      consentRevision: 1,
      view: { app: "mail", open: [{ type: "mail.conversation", id }] },
    });
    const a = await turn(36, { view: view("ThreadA") });
    const b = await turn(37, { view: view("ThreadB") });
    expect(a.tools.map((tool) => tool.function.name)).toContain("current_view");
    expect(b.tools).toEqual(a.tools);
    expect(b.prompt).toBe(a.prompt.replace("10:36", "10:37"));
    const organization = await turn(38, { view: view("ThreadB"), instructions: "Office time {{ time }}" });
    expect(organization.tools).toEqual(b.tools);
    expect(organization.prompt).toContain("Office time 10:38");
    expect(organization.prompt.split("# Organization instructions")[0]).toBe(b.prompt.split("# Organization instructions")[0]);
    const guided = await turn(39, { view: view("ThreadB"), hint: "Use exact arithmetic." });
    expect(guided.tools).toEqual(b.tools);
    expect(guided.prompt).toContain("Use exact arithmetic.");
    expect(guided.prompt).toBe(b.prompt.replace("10:37", "10:39").replace("Calculate.", "Use exact arithmetic."));
    // The provider must ask current_view before a private ref enters the conversation.
    expect(requests.join("\n")).not.toMatch(/ThreadA|ThreadB/);
    expect(observed).toEqual([...responses]);
  } finally {
    status.mockRestore();
    server.stop(true);
  }
});

test("a panel turn offers only its bound references while consent and readers are current", async () => {
  const { panelContextConsent } = await import("../services/panel-context-consent");
  const { bindAiCurrentView, AiCurrentViewSchema } = await import("./current-view");
  const { AiSendMessageInputSchema } = await import("./http");
  const ref = { type: "mail.conversation", id: "Thread1" };
  const snapshot = { app: "mail", open: [ref] };
  expect(AiSendMessageInputSchema.safeParse({ key: crypto.randomUUID(), currentView: snapshot, draftRevision: 1 }).success).toBe(true);
  for (const forged of [
    { ...snapshot, app: "other" },
    { ...snapshot, title: "secret" },
    { ...snapshot, scope: { type: "chat.channel", id: "abc" } },
    { ...snapshot, open: [{ ...ref, title: "secret" }] },
    { ...snapshot, open: [] },
  ])
    expect(AiCurrentViewSchema.safeParse(forged).success).toBe(false);
  const mail = mailWithReader();
  const consent = spyOn(panelContextConsent, "get").mockResolvedValue(null);
  expect(await bindAiCurrentView(actor.user.id, snapshot)).toBeNull();
  consent.mockResolvedValue({ allowed: true, revision: 1 });
  const bound = await bindAiCurrentView(actor.user.id, snapshot);
  if (!bound) throw new Error("Missing binding");
  const execute = mock(async () => ({ data: { id: ref.id } }));
  const resolve = (options: { view?: typeof bound; allowedTools?: string[]; apps?: CapabilityRegistryEntry[] } = {}) =>
    createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      authority: { actor, accessSubject: aiChatAccessSubject(actor)!, credentialKind: "session", scopes: [] },
      staticTools: [],
      store: createRunToolStore([]),
      listRegistry: async () => options.apps ?? [mail],
      currentView: options.view,
      allowedTools: options.allowedTools,
      execute,
    })();
  for (const tools of [
    await resolve(),
    await resolve({ view: bound, apps: [] }),
    await resolve({ view: { ...bound, userId: "someone-else" } }),
    await resolve({ view: bound, allowedTools: ["current_view", "read_cloud_resource"] }),
    await resolve({ view: bound, allowedTools: ["read_cloud_resource", "mail.conversation.read"] }),
  ])
    expect(tools.some((tool) => tool.def.name === "current_view")).toBe(false);
  const tools = await resolve({ view: bound });
  const tool = tools.find((tool) => tool.def.name === "current_view");
  if (tool?.kind !== "server") throw new Error("Missing current_view");
  const run = () =>
    tool.execute(
      {},
      { signal: AbortSignal.timeout(2000), requestApproval: async () => false, requestClientTool: async <T>() => undefined as T },
    );
  expect(await run()).toEqual(snapshot);
  expect(execute).not.toHaveBeenCalled();
  expect(JSON.stringify(toolToSpec(tool))).not.toContain(ref.id);
  consent.mockResolvedValue({ allowed: false, revision: 2 });
  expect(await run()).toBeNull();
  consent.mockResolvedValue({ allowed: true, revision: 3 });
  expect(await run()).toBeNull();
  expect(consent).toHaveBeenLastCalledWith(actor.user.id, "assistant");
});

describe("AI capability catalog", () => {
  test.each([false, true])("resolves a ref (enriched: %s) to its canonical reader with only id", async (enriched) => {
    const compiled = compileCapabilities(
      "contacts",
      defineCapabilities({
        protocolVersion: 2,
        types: { contact: { title: "Contact", description: "One contact.", reader: "contact.read" } },
        queries: {
          "contact.read": {
            title: "Read contact",
            description: "Read one contact.",
            input: z.object({ id: z.string().describe("Stable contact id.") }).strict(),
            data: z.object({ id: z.string() }).strict(),
            openWorld: false,
            run: async ({ id }) => ok({ data: { id } }),
          },
        },
      }),
    );
    const app: CapabilityRegistryEntry = {
      appId: "contacts",
      appName: "Contacts",
      appIcon: "ti ti-address-book",
      appAccent: "#000000",
      appDescription: "Contacts",
      endpoint: "http://contacts/api/_internal/capabilities/v1",
      manifest: compiled.manifest,
    };
    const catalog = buildAiCapabilityCatalog([app]);
    let invocation: unknown;
    const readerTool = createAiResourceReaderTool({
      apps: [app],
      catalog,
      execute: async (entry, args) => {
        invocation = { localId: entry.operation.localId, args };
        return { data: { id: "contact-1" }, refs: [{ type: "contacts.contact", id: "contact-1", title: "Ada" }] };
      },
    });
    const prepared = prepareAiTools({
      tools: [readerTool],
      actor,
      conversationId: "conversation-1",
    });
    const tool = prepared.tools[0];
    if (!tool || tool.kind !== "server") throw new Error("resource reader missing");
    const result = await tool.execute(
      readerTool.def.inputSchema.parse({
        type: "contacts.contact",
        id: "contact-1",
        ...(enriched ? { title: "Ada", href: "https://cloud.test/open/contacts.contact/~contact-1" } : {}),
      }),
      { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
    );
    expect(result).toEqual({
      data: { id: "contact-1" },
      refs: [{ type: "contacts.contact", id: "contact-1", title: "Ada", href: "/open/contacts.contact/~contact-1" }],
    });
    const loaded = prepareAiTools({
      tools: createLoadedAiCapabilityTools({
        apps: [app],
        catalog,
        loadedNames: ["contacts.contact.read"],
        actor,
        execute: async () => ({ data: {}, refs: [{ type: "contacts.contact", id: "contact-2" }] }),
      }),
      actor,
      conversationId: "conversation-1",
    }).tools[0];
    if (!loaded || loaded.kind !== "server") throw new Error("loaded reader missing");
    expect(
      await loaded.execute(
        { id: "contact-2" },
        {
          signal: AbortSignal.timeout(1_000),
          requestApproval: async () => true,
          requestClientTool: async () => {
            throw new Error("Unused");
          },
        },
      ),
    ).toEqual({ data: {}, refs: [{ type: "contacts.contact", id: "contact-2", href: "/open/contacts.contact/~contact-2" }] });
    expect(invocation).toEqual({ localId: "contact.read", args: { id: "contact-1" } });
  });

  test("rejects unknown and non-readable resource Types before execution", async () => {
    const app = capabilityApp("contacts");
    let executions = 0;
    const prepared = prepareAiTools({
      tools: [
        createAiResourceReaderTool({
          apps: [app],
          catalog: buildAiCapabilityCatalog([app]),
          execute: async () => {
            executions += 1;
            return {};
          },
        }),
      ],
      actor,
      conversationId: "conversation-1",
    });
    const tool = prepared.tools[0];
    if (!tool || tool.kind !== "server") throw new Error("resource reader missing");
    const context = {
      signal: AbortSignal.timeout(1_000),
      requestApproval: async () => true,
      requestClientTool: async <T>() => undefined as T,
    };

    await expect(tool.execute({ type: "missing.item", id: "item-1" }, context)).rejects.toThrow("unknown or has no reader");
    await expect(tool.execute({ type: "contacts.item", id: "item-1" }, context)).rejects.toThrow("unknown or has no reader");
    expect(executions).toBe(0);
  });

  test("uses readable provider-safe names without dot or underscore collisions", () => {
    expect(aiCapabilityToolName("contacts", "query", "contact.list")).toBe("contacts__query__contact_dot_list");
    expect(aiCapabilityToolName("contacts", "query", "contact_list")).toBe("contacts__query__contact__list");
    expect(aiCapabilityToolName("custom/app", "query", "list items")).toBe("custom_u2f_app__query__list_u20_items");
    const longName = aiCapabilityToolName("contacts", "query", `contact.${"nested-".repeat(20)}list`);
    expect(longName).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(longName).toHaveLength(64);
  });

  test("omits every query marked app-only from the AI catalog", () => {
    const app = capabilityApp("spaces");
    app.manifest.queries.push(
      { ...app.manifest.queries[0]!, localId: "readable", appOnly: true as const },
      { ...app.manifest.queries[0]!, localId: "disabled", appOnly: true as const },
    );
    expect(buildAiCapabilityCatalog([app]).map((entry) => entry.name)).toEqual(["spaces.create", "spaces.list"]);
  });

  test("searches deterministic compact entries with an optional app filter", () => {
    const first = capabilityApp("contacts", "Contacts");
    const second = capabilityApp("spaces", "Spaces");
    const catalog = buildAiCapabilityCatalog([second, first, first]);

    expect(catalog.map((entry) => entry.name)).toEqual(["contacts.create", "contacts.list", "spaces.create", "spaces.list"]);
    const result = searchAiTools(buildAiToolCatalog([], catalog), { query: "create", appId: "spaces" });
    expect(result.tools).toEqual([expect.objectContaining({ name: "spaces.create", title: "Create item" })]);
    expect(JSON.stringify(result)).not.toContain("inputSchema");
    expect(JSON.stringify(result)).not.toContain("appIcon");
  });

  test("builds and pages a deterministic live app directory", () => {
    const apps = buildAiCapabilityAppCatalog([
      capabilityApp("spaces", "Spaces", undefined, "Team spaces and kanban boards."),
      capabilityApp("contacts", "Contacts", undefined, "Address books and people."),
      capabilityApp("contacts", "Duplicate", undefined, "Ignored duplicate."),
    ]);

    expect(apps).toEqual([
      { appId: "contacts", appName: "Contacts", description: "Address books and people." },
      { appId: "spaces", appName: "Spaces", description: "Team spaces and kanban boards." },
    ]);
    expect(listAiCapabilityApps(apps, { limit: 1 })).toEqual({
      apps: [{ appId: "contacts", appName: "Contacts", description: "Address books and people." }],
      page: { hasMore: true, nextCursor: "contacts" },
    });
    expect(listAiCapabilityApps(apps, { cursor: "contacts" }).apps).toEqual([
      { appId: "spaces", appName: "Spaces", description: "Team spaces and kanban boards." },
    ]);
  });

  test("bounds the live app directory in provider tool context", () => {
    const apps = Array.from({ length: 25 }, (_, index) =>
      capabilityApp(`app-${index}`, `App ${index} ${"long-name ".repeat(20)}`, undefined, `Description ${index}`),
    );
    const capabilityCatalog = buildAiCapabilityCatalog(apps);
    const tools = createAiToolMetaTools({
      apps,
      catalog: buildAiToolCatalog([], capabilityCatalog),
      eagerNames: new Set(),
      conversationId: "conversation-1",
      store: {
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
    });
    const description = tools.find((tool) => tool.def.name === "search_tools")?.def.promptHint ?? "";

    expect(description).toContain("Live capability apps:");
    expect(description).toContain("more");
    expect(description.length).toBeLessThan(3_000);
  });

  test("lists apps as an id-to-description map", async () => {
    const app = capabilityApp("mail", "Mail", undefined, "Read, search, organize, draft, and send email.");
    const tools = createAiToolMetaTools({
      apps: [app],
      catalog: buildAiToolCatalog([], buildAiCapabilityCatalog([app])),
      eagerNames: new Set(),
      conversationId: "conversation-1",
      store: { loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }) },
    });
    const prepared = prepareAiTools({ tools, actor, conversationId: "conversation-1" });
    const list = prepared.tools.find((tool) => tool.def.name === "list_apps");
    if (!list || list.kind !== "server") throw new Error("list_apps missing");
    await expect(
      list.execute(
        {},
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).resolves.toEqual({ apps: { mail: "Read, search, organize, draft, and send email." } });
  });

  test("keeps only the eager baseline loaded and discovers deferred built-ins", async () => {
    await configureAudio();
    const allBuiltIns = await createConfiguredDefaultCloudAiTools({ firecrawlApiKey: "", accessSubject: aiChatAccessSubject(actor) });
    let loaded: string[] = [];
    const resolver = createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      staticTools: allBuiltIns,
      store: {
        getLoadedTools: async () => [...loaded],
        loadTools: async ({ names }) => {
          loaded = [...new Set([...loaded, ...names])];
          return { loaded: names, alreadyLoaded: [], evicted: [] };
        },
      },
    });

    const first = await resolver();
    expect(first.map((tool) => tool.def.name)).toEqual([
      "search_tools",
      "load_tools",
      "list_apps",
      "todo_write",
      "read_file",
      "fetch_file",
      "calculate",
      "view_image",
      "transcribe_audio",
    ]);
    const search = first.find((tool) => tool.def.name === "search_tools");
    if (!search || search.kind !== "server") throw new Error("search_tools missing");
    const found = z
      .object({ tools: z.array(z.object({ name: z.string(), kind: z.string() }).passthrough()) })
      .parse(
        await search.execute(
          { query: "edit a long markdown email" },
          { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
        ),
      );
    expect(found.tools).toContainEqual(expect.objectContaining({ name: "text_editor", kind: "builtin" }));

    const load = first.find((tool) => tool.def.name === "load_tools");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    await load.execute(
      { names: ["text_editor"] },
      { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
    );
    expect((await resolver()).map((tool) => tool.def.name)).toContain("text_editor");
  });

  test("keeps configured web search and extraction eager together", async () => {
    await configureAudio();
    const resolver = createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      staticTools: await createConfiguredDefaultCloudAiTools({ firecrawlApiKey: "test-key", accessSubject: aiChatAccessSubject(actor) }),
      store: {
        getLoadedTools: async () => [],
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
    });

    const names = (await resolver()).map((tool) => tool.def.name);
    expect(names).toContain("web_search");
    expect(names).toContain("web_extract");
  });

  test("Mail discovery shares twenty results fairly between distinct searches, preserving app fallback", async () => {
    const mail = capabilityApp("mail", "Mail", { title: "List conversations", description: "List email threads" });
    const contacts = capabilityApp("contacts", "Contacts");
    const catalog = buildAiToolCatalog([], buildAiCapabilityCatalog([contacts, mail]));
    const source = catalog.find((entry) => entry.name === "mail.list")!;
    const many = Array.from({ length: 25 }, (_, i) => ({ ...source, name: "mail.conversation." + i }));
    const full = [...many, ...catalog, { ...source, name: "mail.draft.create", title: "Draft", description: "Compose a draft" }];
    const query = ["conversation", "draft", "contacts", "DRAFT", "missing"];
    const { tools } = searchAiTools(full, { query, appId: "mail" });
    expect(tools).toHaveLength(20);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(20);
    expect(tools.slice(0, 3).map((tool) => tool.name)).toEqual(["mail.conversation.0", "mail.draft.create", "contacts.create"]);
    const meta = createAiToolMetaTools({
      apps: [mail, contacts],
      catalog: full,
      eagerNames: new Set(),
      conversationId: "test",
      store: createRunToolStore([]),
    });
    const search = meta.find((tool) => tool.def.name === "search_tools");
    if (!search) throw new Error("Missing search");
    const schema = search.def.inputSchema;
    for (const invalid of [[], [""], ["ok", " "], Array(11).fill("mail"), ["x".repeat(201)]])
      expect(schema.safeParse({ query: invalid }).success).toBe(false);
    expect(schema.safeParse({ query: Array(10).fill("mail") }).success).toBe(true);
    expect(schema.safeParse({ query: "draft" }).success).toBe(true);
  });

  test("ranks natural-language task terms without requiring one contiguous phrase", () => {
    const mail = capabilityApp("mail", "Mail", {
      title: "List conversations",
      description: "List bounded conversations and emails for a mailbox, inbox, folder, work view, or unread state.",
    });
    const contacts = capabilityApp("contacts", "Contacts");
    const catalog = buildAiToolCatalog([], buildAiCapabilityCatalog([contacts, mail]));

    expect(searchAiTools(catalog, { query: "unread emails inbox" }).tools[0]).toMatchObject({
      name: "mail.list",
      appId: "mail",
      title: "List conversations",
    });
    expect(searchAiTools(catalog, { query: "read email messages", appId: "mail" }).tools).toEqual([
      expect.objectContaining({ name: "mail.list" }),
    ]);
    expect(searchAiTools(catalog, { query: "read", appId: "mail" }).tools).toEqual([expect.objectContaining({ name: "contacts.list" })]);
    // Fallback must still match words: "read" is not a match for "unread".
    expect(
      searchAiTools(
        catalog.filter((entry) => entry.appId === "mail"),
        { query: "read" },
      ).tools,
    ).toEqual([]);
    expect(searchAiTools(catalog, { query: "missing phrase" }).tools).toEqual([]);
    expect(searchAiTools(catalog, { query: "create items", appId: "contacts" }).tools).toContainEqual(
      expect.objectContaining({ name: "contacts.create" }),
    );
  });

  test("recovers a wrong app hint through discovery, loading and execution", async () => {
    const core = capabilityApp("core", "Cloud");
    const query = core.manifest.queries[0]!;
    core.manifest.queries = [
      {
        ...query,
        localId: "map.style",
        title: "Show a map",
        description: "Return a Cloud map style URL.",
        inputSchema: z.toJSONSchema(geoMapContract.style.input),
        dataSchema: z.toJSONSchema(geoMapContract.style.data),
      },
      { ...query, localId: "address.geocode", title: "Find an address", description: "Resolve an address to coordinates." },
      { ...query, localId: "route.calculate", title: "Calculate a route", description: "Calculate stops by car, bike or on foot." },
    ];
    core.presentation = {
      baseLocale: "en",
      translations: {
        de: {
          queries: {
            "map.style": { title: "Karte anzeigen" },
            "address.geocode": { title: "Adresse finden" },
            "route.calculate": { title: "Route berechnen" },
          },
        },
      },
    };
    const venue = capabilityApp("venue", "Venue");
    const result = { data: { styleUrl: "/api/geo/style?theme=light&locale=de", attribution: [] } };
    const execute = mock(async () => result);
    const resolver = createAiToolResolver({
      conversationId: "geo-discovery",
      actor,
      locale: "de",
      staticTools: [],
      store: createRunToolStore([]),
      listRegistry: async () => [core, venue],
      execute,
    });
    const context = {
      signal: new AbortController().signal,
      requestApproval: async () => false,
      requestClientTool: async () => {
        throw new Error("Unexpected client tool");
      },
    };
    const tools = await resolver();
    const search = tools.find((tool) => tool.def.name === "search_tools")!;
    for (const [query, name] of [
      ["map location", "core.map.style"],
      ["Karte", "core.map.style"],
      ["address", "core.address.geocode"],
      ["Adresse", "core.address.geocode"],
      ["route", "core.route.calculate"],
    ]) {
      for (const appId of ["venue", "unknown-app", undefined]) {
        expect(await search.execute({ query, appId }, context)).toMatchObject({
          tools: expect.arrayContaining([expect.objectContaining({ name })]),
        });
      }
    }
    // A successful scoped search stays scoped, even when other apps match.
    expect(await search.execute({ query: "create", appId: "venue" }, context)).toMatchObject({
      tools: [expect.objectContaining({ name: "venue.create" })],
    });
    const load = tools.find((tool) => tool.def.name === "load_tools")!;
    expect(await load.execute({ names: ["core.map.style"] }, context)).toMatchObject({
      loaded: [{ name: "core.map.style", call: "core__query__map_dot_style" }],
    });
    const map = (await resolver()).find((tool) => tool.def.name === "core__query__map_dot_style")!;
    expect(await map.execute({ theme: "light" }, context)).toEqual(result);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("load_skill loads the tools its Skill lists through the same checks as load_tools", async () => {
    const venue = capabilityApp("venue", "Venue");
    const other = capabilityApp("other", "Other");
    spyOn(aiSkills, "loadForTurn").mockResolvedValue({
      name: "venue-booking",
      description: "Book venues.",
      revision: 1,
      instructions: "List venues first.",
      files: [],
      loadTools: ["venue.list", "venue.create", "other.list", "calculate", "missing.list"],
      loadedAt: "2026-10-31T12:00:00.000Z",
    });
    const execute = mock(async () => ({ data: [] }));
    const resolver = createAiToolResolver({
      conversationId: "skill-tools",
      actor,
      staticTools: [createCloudAiLoadSkillTool(userResourceContext({ type: "user", userId: "11111111-1111-4111-8111-111111111111" }))],
      // The chat's fixed scope excludes other.list; a Skill cannot widen it.
      allowedTools: ["load_skill", "venue.list", "venue.create"],
      runtimeContext: { turnId: "22222222-2222-4222-8222-222222222222" },
      store: createRunToolStore([]),
      listRegistry: async () => [venue, other],
      execute,
    });
    const context = {
      signal: new AbortController().signal,
      requestApproval: async () => false,
      requestClientTool: async () => {
        throw new Error("Unexpected client tool");
      },
    };
    const first = await resolver();
    expect(first.map((tool) => tool.def.name)).not.toContain("venue__query__list");
    const loadSkill = first.find((tool) => tool.def.name === "load_skill")!;
    expect(await loadSkill.execute({ name: "venue-booking" }, context)).toMatchObject({
      name: "venue-booking",
      tools: {
        loaded: [
          { name: "venue.list", call: "venue__query__list" },
          { name: "venue.create", call: "venue__action__create" },
        ],
        alreadyLoaded: [],
        unavailable: [
          { name: "other.list", reason: "not_allowed" },
          { name: "calculate", reason: "unknown" },
          { name: "missing.list", reason: "unknown" },
        ],
        evicted: [],
      },
    });
    const next = (await resolver()).map((tool) => tool.def.name);
    expect(next).toContain("venue__query__list");
    expect(next).toContain("venue__action__create");
    expect(next).not.toContain("other__query__list");
    // Loading the tools runs nothing; every later call is still authorized by its app.
    expect(execute).not.toHaveBeenCalled();
  });

  test.each(["scope", "hidden", "offline"] as const)("search fallback preserves %s exclusions", async (exclusion) => {
    const core = capabilityApp("core", "Cloud", { title: "Show a map", description: "Return a Cloud map style URL." });
    const venue = capabilityApp("venue", "Venue");
    const tools = await createAiToolResolver({
      conversationId: "restricted-discovery",
      actor,
      staticTools: [],
      store: createRunToolStore([]),
      listRegistry: async () => (exclusion === "offline" ? [venue] : [core, venue]),
      ...(exclusion === "scope" ? { allowedTools: ["venue.list"] } : {}),
      ...(exclusion === "hidden"
        ? {
            listApps: async () => [
              {
                id: "venue",
                name: "Venue",
                description: "Venues",
                icon: "ti ti-box",
                routes: [],
                baseUrl: "http://test.invalid",
              },
            ],
          }
        : {}),
    })();
    const search = tools.find((tool) => tool.def.name === "search_tools")!;
    expect(
      await search.execute(
        { query: "map location", appId: "venue" },
        {
          signal: new AbortController().signal,
          requestApproval: async () => false,
          requestClientTool: async () => {
            throw new Error("Unexpected client tool");
          },
        },
      ),
    ).toEqual({ tools: [] });
  });

  test("does not let a scoped app description make every operation match", () => {
    const mail = capabilityApp(
      "mail",
      "Mail",
      { title: "Search mail", description: "Search email messages across accessible mailboxes." },
      "Read, search, and organize email messages and mailboxes.",
    );
    const tools = searchAiTools(buildAiToolCatalog([], buildAiCapabilityCatalog([mail])), {
      query: "search email messages",
      appId: "mail",
    }).tools;

    expect(tools.map((tool) => tool.name)).toEqual(["mail.list"]);
  });

  test("searches and returns the owning app description", () => {
    const catalog = buildAiToolCatalog(
      [],
      buildAiCapabilityCatalog([
        capabilityApp(
          "mail",
          "Mail",
          { title: "Browse records", description: "Return accessible records." },
          "Read and organize email communication, mailboxes, and inboxes.",
        ),
      ]),
    );

    expect(searchAiTools(catalog, { query: "email communication" }).tools).toContainEqual(
      expect.objectContaining({
        appId: "mail",
        name: "mail.list",
      }),
    );
  });

  test("preserves actionable input constraints and round-trips through Zod", () => {
    const source = capabilityApp("contacts").manifest.queries[0]!.inputSchema;
    source.properties = {
      ...(source.properties as Record<string, unknown>),
      options: { const: { exact: true }, description: "Fixed options." },
    };
    const reduced = reduceAiCapabilityInputSchema(source);
    const serialized = JSON.stringify(reduced);
    expect(serialized).toContain("minLength");
    expect(serialized).toContain("maxLength");
    expect(serialized).toContain("Optional title text.");
    expect(serialized).toContain('"enum":["open","done"]');
    expect(reduced).toHaveProperty("properties.options.const", { exact: true });

    const schema = aiCapabilityInputSchema(source);
    expect(schema.safeParse({ status: "open" }).success).toBe(true);
    expect(schema.safeParse({ status: "invalid" }).success).toBe(false);
    expect(z.toJSONSchema(schema)).toHaveProperty("properties.query.minLength", 2);
  });

  test("reduces tuples to provider-safe arrays and round-trips through Nessi", () => {
    const setContent = {
      type: "object",
      properties: { kind: { type: "string", const: "set-content" }, content: { type: "string" } },
      required: ["kind", "content"],
      additionalProperties: false,
    };
    const structural = {
      type: "object",
      properties: { kind: { type: "string", const: "append" }, content: { type: "string" } },
      required: ["kind", "content"],
      additionalProperties: false,
    };
    const string = { type: "string" };
    const number = { type: "number" };
    const tuple = { type: "array", prefixItems: [string, number], items: false };
    const A = { type: "object", properties: { a: { type: "string", default: "A" } }, additionalProperties: false };
    const B = { type: "object", properties: { b: { type: "string", default: "B" } }, additionalProperties: false };
    const Node = {
      type: "object",
      properties: {
        children: { type: "array", items: { $ref: "#/$defs/Node" } },
        label: { type: "string", default: "x" },
      },
    };
    const source = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        operations: {
          anyOf: [
            { type: "array", prefixItems: [setContent], items: false, minItems: 1, maxItems: 1, description: "Replace content." },
            { type: "array", items: structural, minItems: 1, maxItems: 20 },
          ],
        },
        mixed: { ...tuple, minItems: 1 },
        defaultedTuple: {
          type: "array",
          prefixItems: [
            {
              type: "object",
              properties: { a: { type: "string", default: "A" }, default: { type: "string", default: "kept property" } },
              additionalProperties: false,
            },
            { type: "object", properties: { b: { type: "string", default: "B" } }, additionalProperties: false },
          ],
          items: false,
        },
        referencedTuple: { type: "array", prefixItems: [{ $ref: "#/$defs/A" }, { $ref: "#/$defs/B" }], items: false },
        directA: { $ref: "#/$defs/A" },
        singleReferenced: { type: "array", prefixItems: [{ $ref: "#/$defs/A" }], items: false },
        recursiveTuple: { type: "array", prefixItems: [{ $ref: "#/$defs/Node" }, string], items: false },
        repeated: { type: "array", prefixItems: [string, string], items: false },
        closedMax: { type: "array", prefixItems: [string], items: false, maxItems: 5 },
        value: { oneOf: [tuple, { ...tuple, prefixItems: [number, string] }] },
        bothUnions: { anyOf: [string, number], oneOf: [string, { type: "boolean" }], allOf: [{ type: "string", maxLength: 3 }] },
        rest: { type: "array", prefixItems: [string, string], items: setContent, minItems: 2 },
        boundedRest: { type: "array", prefixItems: [string], items: setContent, maxItems: 10 },
        sameRest: { type: "array", prefixItems: [string], items: string },
        empty: { type: "array", prefixItems: [], items: false },
        referenced: { $ref: "#/$defs/tuple" },
        legacy: { type: "array", items: [string, number, string], additionalItems: false, minItems: 3, maxItems: 3 },
        legacyRest: { type: "array", items: [string], additionalItems: number },
        open: { type: "array", prefixItems: [string] },
        openTrue: { type: "array", prefixItems: [string], items: true },
        legacyOpen: { type: "array", items: [string], additionalItems: true },
        closedItems: { type: "array", items: false },
        openItems: { type: "array", items: true },
        nested: { type: "array", items: { oneOf: [{ allOf: [tuple] }] } },
        withDefault: { type: "object", default: { note: "kept" } },
      },
      required: ["operations"],
      additionalProperties: false,
      $defs: { tuple, A, B, Node },
      definitions: { tuple },
    };
    const reduced = reduceAiCapabilityInputSchema(source);
    const closedSetContent = { type: "array", items: setContent, minItems: 1, maxItems: 1, description: "Replace content." };
    expect(reduced).toHaveProperty("properties.operations.anyOf.0", closedSetContent);
    expect(reduced).toHaveProperty("properties.operations.anyOf.1", source.properties.operations.anyOf[1]);
    expect(reduced).toHaveProperty("properties.mixed", { type: "array", items: { anyOf: [string, number] }, minItems: 1, maxItems: 2 });
    expect(reduced).toHaveProperty("properties.repeated", { type: "array", items: string, maxItems: 2 });
    expect(reduced).toHaveProperty("properties.closedMax", { type: "array", items: string, maxItems: 1 });
    expect(reduced).toHaveProperty("properties.rest", { type: "array", items: { anyOf: [string, setContent] }, minItems: 2 });
    expect(reduced).toHaveProperty("properties.boundedRest", { type: "array", items: { anyOf: [string, setContent] }, maxItems: 10 });
    expect(reduced).toHaveProperty("properties.sameRest", { type: "array", items: string });
    expect(reduced).toHaveProperty("properties.empty", { type: "array", items: {}, maxItems: 0 });
    expect(reduced).toHaveProperty("properties.referenced", { $ref: "#/$defs/tuple" });
    const mixedArray = { type: "array", items: { anyOf: [string, number] }, maxItems: 2 };
    expect(reduced).toHaveProperty("properties.value.anyOf", [mixedArray, { ...mixedArray, items: { anyOf: [number, string] } }]);
    expect(reduced).toHaveProperty("properties.bothUnions", {
      allOf: [{ type: "string", maxLength: 3 }, { anyOf: [string, number] }, { anyOf: [string, { type: "boolean" }] }],
    });
    expect(reduced).toHaveProperty("$defs.tuple", mixedArray);
    expect(reduced).toHaveProperty("definitions.tuple", mixedArray);
    expect(reduced).toHaveProperty("properties.legacy", { ...mixedArray, minItems: 3, maxItems: 3 });
    expect(reduced).toHaveProperty("properties.legacyRest", { type: "array", items: { anyOf: [string, number] } });
    for (const field of ["open", "openTrue", "legacyOpen"]) {
      expect(reduced).toHaveProperty(`properties.${field}`, { type: "array", items: {} });
    }
    expect(reduced).toHaveProperty("properties.closedItems", { type: "array", items: {}, maxItems: 0 });
    expect(reduced).toHaveProperty("properties.openItems", { type: "array", items: {} });
    expect(reduced).toHaveProperty("properties.nested.items.anyOf.0.allOf.0", mixedArray);
    expect(reduced).toHaveProperty("properties.withDefault.default", { note: "kept" });
    expect(JSON.stringify(reduced)).not.toContain("prefixItems");
    expect(JSON.stringify(reduced)).not.toContain("additionalItems");
    expect(JSON.stringify(reduced)).not.toContain("oneOf");

    const schema = aiCapabilityInputSchema(source);
    const operation = { kind: "set-content", content: "New content." };
    expect(schema.parse({ operations: [operation], referencedTuple: [{}, {}], directA: {}, singleReferenced: [{}] })).toEqual({
      operations: [operation],
      referencedTuple: [{}, {}],
      directA: { a: "A" },
      singleReferenced: [{ a: "A" }],
      withDefault: { note: "kept" },
    });
    expect(reduced).toHaveProperty("properties.referencedTuple.items.anyOf", [{ $ref: "#/$defs/A.ai" }, { $ref: "#/$defs/B.ai" }]);
    expect(reduced).toHaveProperty("$defs.A", A);
    expect(reduced).toHaveProperty("$defs.B", B);
    expect(reduced).toHaveProperty("$defs.Node", Node);
    expect(reduced).toHaveProperty(["$defs", "A.ai"], { ...A, properties: { a: string } });
    expect(reduced).toHaveProperty(["$defs", "B.ai"], { ...B, properties: { b: string } });
    expect(reduced).toHaveProperty("properties.directA", { $ref: "#/$defs/A" });
    expect(reduced).toHaveProperty("properties.singleReferenced.items", { $ref: "#/$defs/A" });
    expect(reduced).toHaveProperty("properties.recursiveTuple.items.anyOf.0", { $ref: "#/$defs/Node.ai" });
    expect(reduced).toHaveProperty(["$defs", "Node.ai"], {
      ...Node,
      properties: { children: { type: "array", items: { $ref: "#/$defs/Node.ai" } }, label: string },
    });
    expect(schema.parse({ operations: [operation], defaultedTuple: [{}, {}] })).toHaveProperty("defaultedTuple", [{}, {}]);
    expect(reduced).toHaveProperty("properties.defaultedTuple.items.anyOf", [
      { type: "object", properties: { a: string, default: string }, additionalProperties: false },
      { type: "object", properties: { b: string }, additionalProperties: false },
    ]);
    expect(schema.safeParse({ operations: [operation] }).success).toBe(true);
    expect(schema.safeParse({ operations: [] }).success).toBe(false);
    expect(schema.safeParse({ operations: [operation, operation] }).success).toBe(false);
    expect(schema.safeParse({ operations: operation }).success).toBe(false);
    expect(schema.safeParse({ operations: [operation], empty: ["extra"] }).success).toBe(false);
    expect(schema.safeParse({ operations: [operation], closedMax: ["a"] }).success).toBe(true);
    expect(schema.safeParse({ operations: [operation], closedMax: ["a", "b"] }).success).toBe(false);
    expect(schema.safeParse({ operations: [operation], value: ["x", 1] }).success).toBe(true);
    expect(
      aiCapabilityInputSchema({ type: "object", properties: { value: source.properties.value } }).safeParse({ value: ["x", 1] }).success,
    ).toBe(true);
    expect(schema.safeParse({ operations: [operation], bothUnions: "yes" }).success).toBe(true);
    for (const bothUnions of [1, true, "long"]) {
      expect(schema.safeParse({ operations: [operation], bothUnions }).success).toBe(false);
    }
    const tool = defineTool({ name: "note_edit", description: "Edit note.", inputSchema: schema }).server(async () => ({}));
    const spec = toolToSpec(tool).inputSchema;
    expect(spec).toHaveProperty("properties.operations.anyOf.0", closedSetContent);
    const serialized = JSON.stringify(spec);
    expect(serialized).not.toContain('"items":[');
    expect(serialized).not.toContain("additionalItems");
    expect(serialized).not.toContain("prefixItems");
    expect(serialized).not.toContain("oneOf");
    expect(serialized).not.toContain('"items":false');
    expect(serialized).not.toContain('"items":true');
  });

  test.each(["oneOf", "anyOf"])("leaves defaults to the app when tuple widening overlaps surrounding %s branches", (keyword) => {
    const branch = (types: string[], label: string) => ({
      type: "object",
      properties: {
        pair: { type: "array", prefixItems: types.map((type) => ({ type })), items: false, minItems: 2 },
        label: { type: "string", default: label },
      },
      required: ["pair"],
      additionalProperties: false,
    });
    const source = {
      type: "object",
      properties: { value: { [keyword]: [branch(["string", "number"], "A"), branch(["number", "string"], "B")] } },
    };
    expect(aiCapabilityInputSchema(source).parse({ value: { pair: [1, "x"] } })).toEqual({ value: { pair: [1, "x"] } });
  });

  test.each(["oneOf", "anyOf"])("keeps defaults in tuple-free %s branches", (keyword) => {
    const source = {
      type: "object",
      properties: {
        value: {
          [keyword]: ["A", "B"].map((kind) => ({
            type: "object",
            properties: { kind: { type: "string", const: kind }, label: { type: "string", default: kind } },
            required: ["kind"],
            additionalProperties: false,
          })),
        },
      },
    };
    expect(aiCapabilityInputSchema(source).parse({ value: { kind: "B" } })).toEqual({ value: { kind: "B", label: "B" } });
  });

  test("visits each shared definition once when looking for tuples in union branches", () => {
    // Every level references the next twice; following each edge again would take 2^40 steps.
    const depth = 40;
    const $defs = Object.fromEntries(
      Array.from({ length: depth }, (_, level) => [
        `D${level}`,
        level === depth - 1
          ? { type: "string", default: "leaf" }
          : {
              type: "object",
              properties: { left: { $ref: `#/$defs/D${level + 1}` }, right: { $ref: `#/$defs/D${level + 1}` } },
            },
      ]),
    );
    const source = {
      type: "object",
      properties: { value: { anyOf: [{ $ref: "#/$defs/D0" }, { type: "number" }] } },
      $defs,
    };
    const reduced = reduceAiCapabilityInputSchema(source);
    expect(reduced).toHaveProperty("properties.value.anyOf", [{ $ref: "#/$defs/D0" }, { type: "number" }]);
    expect(reduced).toHaveProperty(`$defs.D${depth - 1}.default`, "leaf");
  });

  test("mirrors a root reference in merged tuple branches", () => {
    type Node = { label?: string; pair?: [Node, { label?: string }] };
    const Root: z.ZodType<Node> = z.lazy(() =>
      z.object({ label: z.string().default("A"), pair: z.tuple([Root, z.object({ label: z.string().default("B") })]).optional() }),
    );
    const source = z.toJSONSchema(Root, { io: "input" }) as Record<string, unknown>;
    expect(source).toHaveProperty("properties.pair.prefixItems.0", { $ref: "#" });
    const reduced = reduceAiCapabilityInputSchema(source);
    expect(reduced).toHaveProperty("properties.label.default", "A");
    expect(reduced).toHaveProperty("properties.pair.items.anyOf.0", { $ref: "#/$defs/root.ai" });
    expect(reduced).toHaveProperty(["$defs", "root.ai", "properties", "label"], { type: "string" });
    expect(aiCapabilityInputSchema(source).parse({ pair: [{}, {}] })).toEqual({ label: "A", pair: [{}, {}] });
  });

  test.each(["$defs", "definitions"])("detects tuples through transitive escaped %s references in union branches", (keyword) => {
    const branch = (name: string) => ({
      type: "object",
      properties: { pair: { $ref: `#/${keyword}/${name}` }, label: { type: "string", default: name } },
      required: ["pair"],
      additionalProperties: false,
    });
    const source = {
      type: "object",
      properties: { value: { oneOf: [branch("Alias"), branch("B")] } },
      [keyword]: {
        Alias: { $ref: `#/${keyword}/A~1~01` },
        "A/~1": { type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false, minItems: 2 },
        B: { type: "array", items: [{ type: "number" }, { type: "string" }], additionalItems: false, minItems: 2 },
      },
    };
    const schema =
      keyword === "$defs"
        ? aiCapabilityInputSchema(source)
        : z.fromJSONSchema(reduceAiCapabilityInputSchema(source), { defaultTarget: "draft-7" });
    expect(schema.parse({ value: { pair: [1, "x"] } })).toEqual({ value: { pair: [1, "x"] } });
  });

  test("drops defaults from every union branch even when only one contains a single-position tuple", () => {
    const source = {
      type: "object",
      properties: {
        value: {
          anyOf: [
            { type: "object", properties: { label: { type: "string", default: "A" } } },
            { type: "array", prefixItems: [{ type: "string" }], items: false },
          ],
        },
      },
    };
    expect(aiCapabilityInputSchema(source).parse({ value: {} })).toEqual({ value: {} });
  });

  test("ignores tuple-like data and schema map names while checking cyclic union references", () => {
    const tupleData = { prefixItems: [], items: [] };
    const source = {
      type: "object",
      properties: { value: { anyOf: [{ $ref: "#/$defs/A" }, { type: "string", default: "kept" }] } },
      $defs: {
        A: {
          $ref: "#/definitions/B",
          properties: {
            prefixItems: { type: "string" },
            items: { type: "string" },
            const: { type: "string" },
            $defs: { type: "string" },
          },
          $defs: { prefixItems: {}, items: {} },
          definitions: { prefixItems: {}, items: {} },
          const: tupleData,
          enum: [tupleData],
          default: tupleData,
          required: ["prefixItems"],
          type: ["object", "null"],
        },
      },
      definitions: { B: { $ref: "#/$defs/A" } },
    };
    expect(reduceAiCapabilityInputSchema(source)).toHaveProperty("properties.value.anyOf.1.default", "kept");
    const nestedTuple = structuredClone(source);
    Object.assign(nestedTuple.$defs.A.properties.const, { type: "array", prefixItems: [] });
    expect(reduceAiCapabilityInputSchema(nestedTuple)).not.toHaveProperty("properties.value.anyOf.1.default");
    const sharedCycle = {
      ...nestedTuple,
      properties: {
        ...nestedTuple.properties,
        other: { anyOf: [{ $ref: "#/definitions/B" }, { type: "string", default: "kept" }] },
      },
    };
    expect(reduceAiCapabilityInputSchema(sharedCycle)).not.toHaveProperty("properties.other.anyOf.1.default");
  });

  test("keeps recursive defaults out of merged tuple branches", () => {
    const recursiveDefinition = (name: string) => ({
      type: "object",
      properties: { child: { $ref: `#/$defs/${name}` }, label: { type: "string", default: name } },
    });
    const source = {
      type: "array",
      prefixItems: [{ $ref: "#/$defs/A" }, { $ref: "#/$defs/B" }],
      items: false,
      $defs: { A: recursiveDefinition("A"), B: recursiveDefinition("B") },
    };
    const input = [{ child: {} }, { child: {} }];
    const reduced = reduceAiCapabilityInputSchema(source);
    expect(aiCapabilityInputSchema(source).parse(input)).toEqual(input);
    expect(reduced).toHaveProperty("items.anyOf", [{ $ref: "#/$defs/A.ai" }, { $ref: "#/$defs/B.ai" }]);
    for (const name of ["A", "B"] as const) {
      expect(reduced).toHaveProperty(["$defs", name], source.$defs[name]);
      expect(reduced).toHaveProperty(["$defs", `${name}.ai`], {
        type: "object",
        properties: { child: { $ref: `#/$defs/${name}.ai` }, label: { type: "string" } },
      });
    }
    expect(reduceAiCapabilityInputSchema(source)).toEqual(reduced);
    const schema = z.fromJSONSchema(reduced);
    expect(schema.parse(input)).toEqual(input);
    expect(z.fromJSONSchema(z.toJSONSchema(schema)).parse(input)).toEqual(input);
    const tool = defineTool({ name: "recursive_tuple", description: "Parse recursive items.", inputSchema: schema }).server(
      async () => ({}),
    );
    const serialized = JSON.stringify(toolToSpec(tool).inputSchema);
    expect(serialized).not.toContain("prefixItems");
    expect(serialized).not.toContain("additionalItems");
    expect(serialized).not.toContain('"items":[');
    expect(serialized).not.toContain("oneOf");
  });

  test.each(["$defs", "definitions"])("mirrors transitive escaped %s references only in merged tuple branches", (keyword) => {
    const reference = `#/${keyword}/A~1~01`;
    const definitions = {
      Alias: { $ref: reference, description: "Alias definition." },
      "Alias.ai": { type: "boolean" },
      "Alias.ai1": { type: "null" },
      "A/~1.ai": { type: "number" },
      "A/~1": {
        type: "object",
        properties: {
          label: { type: "string", default: "x" },
          child: { $ref: `#/${keyword}/Alias` },
          unknown: { $ref: `#/${keyword}/Missing` },
          external: { $ref: "https://example.test/schema" },
          otherLocal: { $ref: "#/properties/label" },
        },
      },
    };
    const source = {
      type: "array",
      prefixItems: [{ $ref: `#/${keyword}/Alias`, description: "Alias item." }, { type: "number" }],
      items: false,
      [keyword]: definitions,
    };
    const reduced = reduceAiCapabilityInputSchema(source);
    expect(reduced).toHaveProperty("items.anyOf.0", { $ref: `#/${keyword}/Alias.ai2`, description: "Alias item." });
    expect(reduced[keyword]).toEqual({
      ...definitions,
      "Alias.ai2": { $ref: `#/${keyword}/A~1~01.ai1`, description: "Alias definition." },
      "A/~1.ai1": {
        type: "object",
        properties: {
          label: { type: "string" },
          child: { $ref: `#/${keyword}/Alias.ai2` },
          unknown: { $ref: `#/${keyword}/Missing` },
          external: { $ref: "https://example.test/schema" },
          otherLocal: { $ref: "#/properties/label" },
        },
      },
    });
  });

  test("loads exact live names and exposes loaded app operations as ordinary tools", async () => {
    const catalog = buildAiCapabilityCatalog([capabilityApp("contacts", "Contacts")]);
    const updates: Array<{ names: string[]; maxLoadedTools?: number }> = [];
    const tools = createAiToolMetaTools({
      apps: [capabilityApp("contacts", "Contacts")],
      catalog: buildAiToolCatalog([], catalog),
      eagerNames: new Set(),
      conversationId: "conversation-1",
      maxLoadedTools: 2,
      store: {
        loadTools: async ({ names, maxLoadedTools }) => {
          updates.push({ names, maxLoadedTools });
          return { loaded: names, alreadyLoaded: [], evicted: [] };
        },
      },
    });
    const prepared = prepareAiTools({ tools, actor, conversationId: "conversation-1" });
    const load = prepared.tools.find((tool) => tool.def.name === "load_tools");
    expect(load?.kind).toBe("server");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    const result = await load.execute(
      { names: ["contacts.list", "contacts__query__list", "contacts.lists"] },
      { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
    );
    // The provider name the model may have seen in an earlier call loads the same operation.
    expect(result).toEqual({
      loaded: [{ name: "contacts.list", call: "contacts__query__list" }],
      alreadyLoaded: [],
      unavailable: [{ name: "contacts.lists", reason: "unknown" }],
      evicted: [],
      titles: { "contacts.list": "List items" },
    });
    expect(updates).toEqual([{ names: ["contacts.list"], maxLoadedTools: 2 }]);

    let called = "";
    const loaded = createLoadedAiCapabilityTools({
      apps: [],
      catalog,
      actor,
      loadedNames: ["contacts.list", "removed.list"],
      execute: async (entry) => {
        called = entry.name;
        return { data: [] };
      },
    });
    const loadedPrepared = prepareAiTools({ tools: loaded, actor, conversationId: "conversation-1" });
    expect(loadedPrepared.tools.map((tool) => tool.def.name)).toEqual(["contacts__query__list"]);
    expect(loadedPrepared.canonicalNames.get("contacts__query__list")).toBe("contacts.list");
    expect(loadedPrepared.approvalPolicies.get("contacts__query__list")).toBe("never");
    const tool = loadedPrepared.tools[0];
    if (!tool || tool.kind !== "server") throw new Error("loaded tool missing");
    expect(
      await tool.execute(
        {},
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).toEqual({
      data: [],
    });
    expect(called).toBe("contacts.list");

    const approvalMessages: string[] = [];
    const actionReviews: Array<{ callId: string; review: CapabilityActionReviewData }> = [];
    let actionExecutions = 0;
    const actionPrepared = prepareAiTools({
      tools: createLoadedAiCapabilityTools({
        apps: [],
        catalog,
        actor,
        loadedNames: ["contacts.create"],
        review: async () => ({
          message: "Create a contact.",
          approvalScope: "book:default",
          details: [
            { label: "Name", value: "Ada" },
            { label: "Notes", value: "Long notes", display: "block" },
          ],
          links: [{ rel: "open", href: "/app/contacts" }],
        }),
        onReview: (callId, review) => {
          actionReviews.push({ callId, review });
        },
        execute: async () => {
          actionExecutions += 1;
          return { data: { id: "created" } };
        },
      }),
      actor,
      conversationId: "conversation-1",
    });
    expect(actionPrepared.approvalPolicies.get("contacts__action__create")).toBe("never");
    const action = actionPrepared.tools[0];
    if (!action || action.kind !== "server") throw new Error("loaded Action missing");
    await action.execute(
      { title: "Ada" },
      {
        callId: "call-create",
        signal: AbortSignal.timeout(1_000),
        requestApproval: async (message) => {
          approvalMessages.push(message);
          return true;
        },
        requestClientTool: async <T>() => undefined as T,
      },
    );
    // Text-only readers such as the CLI get the app and what the call does, then the app's live review of this call.
    expect(approvalMessages).toEqual(["Contacts: Create item · Item title: Ada\nCreate a contact."]);
    expect(actionReviews).toEqual([
      {
        callId: "call-create",
        review: {
          message: "Create a contact.",
          approvalScope: "book:default",
          details: [
            { label: "Name", value: "Ada" },
            { label: "Notes", value: "Long notes", display: "block" },
          ],
          links: [{ rel: "open", href: "/app/contacts" }],
        },
      },
    ]);
    expect(actionExecutions).toBe(1);

    await expect(
      action.execute(
        { title: "Rejected" },
        {
          callId: "call-rejected",
          signal: AbortSignal.timeout(1_000),
          requestApproval: async () => false,
          requestClientTool: async <T>() => undefined as T,
        },
      ),
    ).rejects.toThrow("rejected by the user");
    expect(actionExecutions).toBe(1);
  });

  test("background discovery keeps loaded tool names isolated with the existing eviction contract", async () => {
    const seed = ["mail.list"];
    const store = createRunToolStore(seed);
    expect(await store.loadTools({ conversationId: "chat", names: ["mail.list", "notes.read", "notes.edit"], maxLoadedTools: 2 })).toEqual({
      loaded: ["notes.read", "notes.edit"],
      alreadyLoaded: ["mail.list"],
      evicted: ["mail.list"],
    });
    expect(seed).toEqual(["mail.list"]);
    expect(await store.getLoadedTools({ conversationId: "chat" })).toEqual(["notes.read", "notes.edit"]);
    const snapshot = await store.getLoadedTools({ conversationId: "chat" });
    snapshot.push("other");
    expect(await store.getLoadedTools({ conversationId: "chat" })).toEqual(["notes.read", "notes.edit"]);
  });

  test("explicit no-approval actions execute without review or a user prompt", async () => {
    const app = capabilityApp("contacts");
    app.manifest.actions[0]!.approval = "none";
    const catalog = buildAiCapabilityCatalog([app]);
    let calls = 0;
    const prepared = prepareAiTools({
      tools: createLoadedAiCapabilityTools({
        apps: [],
        catalog,
        actor,
        loadedNames: ["contacts.create"],
        review: async () => {
          throw new Error("Unexpected review");
        },
        execute: async () => {
          calls++;
          return { data: { id: "created" } };
        },
      }),
      actor,
      conversationId: "conversation-1",
    });
    const action = prepared.tools[0];
    if (!action || action.kind !== "server") throw new Error("Missing action");
    await action.execute(
      { title: "Example" },
      {
        callId: "no-approval",
        signal: AbortSignal.timeout(1000),
        requestApproval: async () => {
          throw new Error("Unexpected approval");
        },
        requestClientTool: async <T>() => undefined as T,
      },
    );
    expect(calls).toBe(1);
  });

  test("resolves a fresh immutable registry and loaded-tool snapshot for every provider turn", async () => {
    const contacts = capabilityApp("contacts", "Contacts");
    const spaces = capabilityApp("spaces", "Spaces");
    let registry = [contacts];
    let loaded = ["contacts.list"];
    let discoveryHint = "";
    const resolver = createAiToolResolver({
      onPrepared: (snapshot) => {
        discoveryHint = snapshot.discoveryHint;
      },
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      store: {
        getLoadedTools: async () => [...loaded],
        loadTools: async ({ names }) => {
          loaded = [...new Set([...loaded, ...names])];
          return { loaded: names, alreadyLoaded: [], evicted: [] };
        },
      },
      listRegistry: async () => [...registry],
      execute: async () => ({ data: [] }),
    });

    const first = await resolver();
    expect(first.map((tool) => tool.def.name)).toEqual(["search_tools", "load_tools", "list_apps", "contacts__query__list"]);
    expect(discoveryHint).not.toContain("Previously loaded tools that are not available now");

    loaded.push("spaces.create");
    registry = [spaces];
    expect(first.map((tool) => tool.def.name)).toContain("contacts__query__list");
    const second = await resolver();
    expect(second.map((tool) => tool.def.name)).toEqual(["search_tools", "load_tools", "list_apps", "spaces__action__create"]);
    const searchDescription = discoveryHint;
    expect(second.slice(0, 3).map((tool) => tool.def.description)).toEqual(first.slice(0, 3).map((tool) => tool.def.description));
    expect(searchDescription).toContain("Previously loaded tools that are not available now: contacts.list");
    expect(searchDescription).toContain("Do not search for them again in this turn");
    expect(searchDescription).not.toContain("temporarily");
    expect(searchDescription).not.toContain("spaces.create");
    const load = second.find((tool) => tool.def.name === "load_tools");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    // The provider name the model called it by earlier names the offline operation, too.
    expect(
      await load.execute(
        { names: ["contacts__query__list", "contacts.list"] },
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).toMatchObject({
      loaded: [],
      unavailable: [
        { name: "contacts__query__list", reason: "app_offline" },
        { name: "contacts.list", reason: "app_offline" },
      ],
    });
  });

  test("restricted conversations cannot discover or load excluded tools, including persisted names", async () => {
    let persisted = ["contacts.list", "contacts.create", "spaces.create"];
    const resolver = createAiToolResolver({
      conversationId: "scoped",
      actor,
      staticTools: [],
      allowedTools: ["contacts.list"],
      // The executor passes the built-ins that the fixed scope removed.
      unofferedTools: ["local_bash", "write_file"],
      store: {
        getLoadedTools: async () => persisted,
        loadTools: async ({ names }) => {
          persisted = [...persisted, ...names];
          return { loaded: names, alreadyLoaded: [], evicted: [] };
        },
      },
      listRegistry: async () => [capabilityApp("contacts"), capabilityApp("spaces")],
      execute: async () => ({ data: [] }),
    });
    const tools = await resolver();
    expect(tools.map((tool) => tool.def.name)).toEqual(["search_tools", "load_tools", "list_apps", "contacts__query__list"]);
    const load = tools.find((tool) => tool.def.name === "load_tools")!;
    expect(
      await load.execute(
        { names: ["contacts.create", "spaces.create", "contacts__action__create", "local_bash", "write_file", "made_up"] },
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => false, requestClientTool: async <T>() => undefined as T },
      ),
    ).toMatchObject({
      unavailable: [
        { name: "contacts.create", reason: "not_allowed" },
        { name: "spaces.create", reason: "not_allowed" },
        { name: "contacts__action__create", reason: "not_allowed" },
        { name: "local_bash", reason: "not_allowed" },
        { name: "write_file", reason: "not_allowed" },
        { name: "made_up", reason: "unknown" },
      ],
      loaded: [],
    });
    expect((await resolver()).map((tool) => tool.def.name)).not.toContain("contacts__action__create");
  });

  test("snapshots presentation and remembered-approval scope for a loaded capability", async () => {
    let presentation: unknown;
    let approvalScope: string | undefined;
    const resolver = createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      store: {
        getLoadedTools: async () => ["contacts.create"],
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
      listRegistry: async () => [capabilityApp("contacts", "Contacts")],
      execute: async () => ({ data: [] }),
      onPrepared: ({ presentations, rememberableApprovals }) => {
        presentation = presentations.get("contacts__action__create");
        approvalScope = rememberableApprovals.get("contacts__action__create");
      },
    });

    await resolver();
    expect(presentation).toMatchObject({
      kind: "capability",
      appId: "contacts",
      appAccent: "#0f766e",
    });
    expect(approvalScope).toBeUndefined();
  });

  test("presents capabilities in the reader's language while the model keeps the base prompt text", async () => {
    const compiled = compileCapabilities(
      "mail",
      defineCapabilities({
        protocolVersion: 2,
        presentation: {
          baseLocale: "en",
          sentences: { "draft.create": { approval: "Create the draft “{input.subject}”" } },
          translations: {
            de: {
              actions: {
                "draft.create": {
                  title: "Mail-Entwurf erstellen",
                  description: "Erstellt einen bearbeitbaren Entwurf.",
                  input: { subject: "Betreff des Entwurfs." },
                  sentences: { approval: "Entwurf „{input.subject}“ erstellen", done: "Entwurf „{input.subject}“ erstellt" },
                },
              },
            },
          },
        },
        actions: {
          "draft.create": {
            title: "Create draft",
            description: "Create an editable mail draft.",
            input: z.object({ subject: z.string().max(200).describe("Draft subject.") }).strict(),
            data: z.object({ id: z.string() }).strict(),
            destructive: false,
            openWorld: false,
            idempotency: "none",
            run: async () => ok({ data: { id: "draft" } }),
          },
        },
      }),
    );
    const mail: CapabilityRegistryEntry = {
      ...capabilityApp("mail", "Mail"),
      appName: "Mail",
      manifest: compiled.manifest,
      presentation: compiled.presentation,
      appPresentation: { baseLocale: "en", translations: { de: { name: "E-Mail" } } },
    };
    // A third-party app without German presentation keeps its own words.
    const thirdParty = capabilityApp("inventory", "Inventory");
    const resolve = async (locale?: string) => {
      const presentations = new Map<string, unknown>();
      const approvals: string[] = [];
      const executed: unknown[] = [];
      const tools = await createAiToolResolver({
        conversationId: "conversation-1",
        actor,
        staticTools: [],
        locale,
        store: {
          getLoadedTools: async () => ["mail.draft.create", "inventory.create"],
          loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
        },
        listRegistry: async () => [mail, thirdParty],
        execute: async (_entry, args) => {
          executed.push(args);
          return { data: { id: "draft" } };
        },
        onPrepared: (snapshot) => {
          for (const [name, presentation] of snapshot.presentations) presentations.set(name, presentation);
        },
      })();
      const draft = tools.find((tool) => tool.def.name === "mail__action__draft_dot_create");
      if (!draft || draft.kind !== "server") throw new Error("draft tool missing");
      await draft.execute(
        { subject: "Offer", approvalReason: "Der Kunde hat gefragt." },
        {
          callId: "call-draft",
          signal: AbortSignal.timeout(1_000),
          requestApproval: async (message) => {
            approvals.push(message);
            return true;
          },
          requestClientTool: async <T>() => undefined as T,
        },
      );
      return { tools, presentations, approvals, executed };
    };

    const german = await resolve("de-DE");
    expect(german.presentations.get("mail__action__draft_dot_create")).toMatchObject({
      appName: "E-Mail",
      title: "Mail-Entwurf erstellen",
    });
    expect(german.presentations.get("inventory__action__create")).toMatchObject({ appName: "Inventory", title: "Create item" });
    expect(german.presentations.get("mail__action__draft_dot_create")).toMatchObject({
      sentences: { approval: "Entwurf „{input.subject}“ erstellen", done: "Entwurf „{input.subject}“ erstellt" },
      fields: [{ path: "input.subject", label: "Betreff des Entwurfs" }],
      approvalReason: true,
    });
    expect(german.approvals).toEqual(["E-Mail: Entwurf „Offer“ erstellen\nWarum: Der Kunde hat gefragt."]);

    const english = await resolve("en");
    expect(english.presentations.get("mail__action__draft_dot_create")).toMatchObject({ appName: "Mail", title: "Create draft" });
    expect(english.presentations.get("mail__action__draft_dot_create")).toMatchObject({
      sentences: { approval: "Create the draft “{input.subject}”" },
      fields: [{ path: "input.subject", label: "Draft subject" }],
    });
    expect(english.approvals).toEqual(["Mail: Create the draft “Offer”\nWhy: Der Kunde hat gefragt."]);
    // The model may say why; Cloud takes the reason out before the app sees the call.
    expect(english.executed).toEqual([{ subject: "Offer" }]);
    // Tool definitions are prompt text: identical for every reader, never translated.
    const definitions = (tools: typeof german.tools) =>
      tools.map((tool) => ({
        name: tool.def.name,
        description: tool.def.description,
        input: JSON.stringify(z.toJSONSchema(tool.def.inputSchema)),
      }));
    expect(definitions(german.tools)).toEqual(definitions(english.tools));
    const draftDefinition = definitions(german.tools).find((tool) => tool.name === "mail__action__draft_dot_create");
    expect(draftDefinition?.description).toStartWith("Create draft. Create an editable mail draft.");
    expect(draftDefinition?.input).toContain("Draft subject.");
    expect(draftDefinition?.input).not.toContain("Betreff");
    // An Action that waits for approval offers the model an optional reason; a Query does not.
    expect(JSON.parse(draftDefinition!.input).properties.approvalReason).toMatchObject({ type: "string", maxLength: 300 });
    expect(JSON.parse(draftDefinition!.input).required ?? []).not.toContain("approvalReason");
    const query = definitions(german.tools).find((tool) => tool.name === "inventory__action__create");
    expect(JSON.parse(query!.input).properties.approvalReason).toBeDefined();
  });

  test("keeps static tools available when the Capability registry fails", async () => {
    const failures: unknown[] = [];
    let discoveryHint = "";
    const resolver = createAiToolResolver({
      onPrepared: (snapshot) => {
        discoveryHint = snapshot.discoveryHint;
      },
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      store: {
        getLoadedTools: async () => [],
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
      listRegistry: async () => {
        throw new Error("registry unavailable");
      },
      onCapabilityRegistryError: (error) => failures.push(error),
      execute: async () => ({ data: [] }),
    });

    const unavailable = await resolver();
    expect(unavailable.map((tool) => tool.def.name)).toEqual(["search_tools", "load_tools", "list_apps"]);
    expect(discoveryHint).toContain("No Cloud app publishes operations right now. Do not search for app operations again in this turn");
    expect(failures).toHaveLength(1);
    const load = unavailable.find((tool) => tool.def.name === "load_tools");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    expect(
      await load.execute(
        { names: ["contacts.list", "made_up"] },
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).toMatchObject({
      loaded: [],
      unavailable: [
        { name: "contacts.list", reason: "app_offline" },
        { name: "made_up", reason: "unknown" },
      ],
    });
  });

  test.each([true, false])("load_tools identifies Assistant Skills only when offered: %s", async (offered) => {
    const tools = await createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      ...(offered ? { skillNames: ["assistant-data-analysis"] } : {}),
      store: {
        getLoadedTools: async () => [],
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
    })();
    const load = tools.find((tool) => tool.def.name === "load_tools");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    expect(
      await load.execute(
        { names: ["assistant-data-analysis", "Assistant-data-analysis"] },
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).toMatchObject({
      unavailable: [
        { name: "assistant-data-analysis", reason: offered ? "skill" : "unknown" },
        { name: "Assistant-data-analysis", reason: "unknown" },
      ],
    });
  });

  test("says which tools exist but are not offered in this turn", async () => {
    let discoveryHint = "";
    const resolver = createAiToolResolver({
      onPrepared: (snapshot) => {
        discoveryHint = snapshot.discoveryHint;
      },
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      unofferedTools: ["code_open", "local_bash"],
      store: {
        getLoadedTools: async () => [],
        loadTools: async ({ names }) => ({ loaded: names, alreadyLoaded: [], evicted: [] }),
      },
    });

    const tools = await resolver();
    expect(discoveryHint).toContain("App operations are not offered in this turn.");
    const load = tools.find((tool) => tool.def.name === "load_tools");
    if (!load || load.kind !== "server") throw new Error("load_tools missing");
    expect(
      await load.execute(
        { names: ["code_open", "mail.conversation.list", "code_opne"] },
        { signal: AbortSignal.timeout(1_000), requestApproval: async () => true, requestClientTool: async <T>() => undefined as T },
      ),
    ).toEqual({
      loaded: [],
      alreadyLoaded: [],
      unavailable: [
        { name: "code_open", reason: "not_offered_in_turn" },
        { name: "mail.conversation.list", reason: "not_offered_in_turn" },
        { name: "code_opne", reason: "unknown" },
      ],
      evicted: [],
      titles: {},
    });
  });

  test("persists automatic cleanup when a profile limit is reduced", async () => {
    let loaded = ["first", "contacts.list", "contacts.create"];
    const updates: Array<{ names: string[]; maxLoadedTools?: number }> = [];
    const resolver = createAiToolResolver({
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      maxLoadedTools: 2,
      store: {
        getLoadedTools: async () => [...loaded],
        loadTools: async ({ names, maxLoadedTools }) => {
          updates.push({ names, maxLoadedTools });
          loaded = loaded.slice(-(maxLoadedTools ?? loaded.length));
          return { loaded: names, alreadyLoaded: [], evicted: ["first"] };
        },
      },
      listRegistry: async () => [capabilityApp("contacts", "Contacts")],
      execute: async () => ({ data: [] }),
    });

    const tools = await resolver();
    expect(updates).toEqual([{ names: [], maxLoadedTools: 2 }]);
    expect(tools.map((tool) => tool.def.name)).toContain("contacts__query__list");
    expect(tools.map((tool) => tool.def.name)).toContain("contacts__action__create");
  });

  test("lets a small scripted model discover an app, load, and call without seeing every capability schema", async () => {
    const entries: StoreEntry[] = [];
    const requests: ProviderRequest[] = [];
    let loaded: string[] = [];
    let executed = "";
    let discoveryHint = "";
    const resolver = createAiToolResolver({
      onPrepared: (snapshot) => {
        discoveryHint = snapshot.discoveryHint;
      },
      conversationId: "conversation-1",
      actor,
      staticTools: [],
      store: {
        getLoadedTools: async () => [...loaded],
        loadTools: async ({ names }) => {
          loaded = [...new Set([...loaded, ...names])];
          return { loaded: names, alreadyLoaded: [], evicted: [] };
        },
      },
      listRegistry: async () => [capabilityApp("contacts", "Contacts")],
      execute: async (entry) => {
        executed = entry.name;
        return { data: [] };
      },
    });
    const calls = [
      { id: "apps-1", name: "list_apps", args: {} },
      { id: "search-1", name: "search_tools", args: { query: "list contacts", appId: "contacts" } },
      { id: "load-1", name: "load_tools", args: { names: ["contacts.list"] } },
      { id: "query-1", name: "contacts__query__list", args: {} },
    ];
    let providerTurn = 0;
    const provider: Provider = {
      name: "small-scripted-model",
      family: "openai-compatible",
      model: "small-scripted-model",
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
      async *stream(request) {
        requests.push(request);
        const call = calls[providerTurn++];
        if (call) {
          yield { type: "block_start", blockId: call.id, index: 0, kind: "tool_call", callId: call.id, name: call.name };
          yield {
            type: "block_end",
            blockId: call.id,
            index: 0,
            block: { type: "tool_call", id: call.id, name: call.name, args: call.args },
          };
          yield { type: "usage", usage: { input: 20, output: 5, total: 25 }, finishReason: "tool_use" };
          return;
        }
        yield { type: "block_start", blockId: "done", index: 0, kind: "text" };
        yield { type: "block_end", blockId: "done", index: 0, block: { type: "text", text: "Done" } };
        yield { type: "usage", usage: { input: 20, output: 2, total: 22 }, finishReason: "stop" };
      },
    };
    const store = {
      load: async () => entries,
      append: async (message: StoreEntry["message"]) => {
        entries.push({ seq: entries.length + 1, kind: "message", message });
      },
    };

    for await (const _event of nessi({ input: "Find my contacts", provider, systemPrompt: "test", tools: resolver, store, maxTurns: 6 })) {
      // drain
    }
    expect((requests[0]?.tools ?? []).map((tool) => tool.name)).toEqual(["search_tools", "load_tools", "list_apps"]);
    expect(requests[0]?.tools?.find((tool) => tool.name === "search_tools")?.description).not.toContain("Live capability apps");
    expect(discoveryHint).toContain("Live capability apps: contacts (Contacts)");
    expect((requests[2]?.tools ?? []).map((tool) => tool.name)).not.toContain("contacts__query__list");
    expect((requests[3]?.tools ?? []).map((tool) => tool.name)).toContain("contacts__query__list");
    expect(JSON.stringify(requests[0]?.tools)).not.toContain("schemaHash");
    expect(JSON.stringify(requests[0]?.tools)).not.toContain("Optional title text.");
    expect(executed).toBe("contacts.list");
  });
});

test("unconfigured audio cannot be discovered or loaded, including previously loaded names", async () => {
  await configureAudio("");
  const loaded: string[] = ["transcribe_audio"];
  const resolver = createAiToolResolver({
    conversationId: "conversation-1",
    actor,
    staticTools: await createConfiguredDefaultCloudAiTools({ firecrawlApiKey: "", accessSubject: aiChatAccessSubject(actor) }),
    store: {
      getLoadedTools: async () => loaded,
      loadTools: async ({ names }) => {
        loaded.push(...names);
        return { loaded: names, alreadyLoaded: [], evicted: [] };
      },
    },
  });
  const tools = await resolver();
  expect(tools.some((tool) => tool.def.name === "transcribe_audio")).toBe(false);
  const search = tools.find((tool) => tool.def.name === "search_tools");
  const load = tools.find((tool) => tool.def.name === "load_tools");
  if (!search || search.kind !== "server" || !load || load.kind !== "server") throw new Error("Discovery tools missing");
  const context = {
    signal: AbortSignal.timeout(1_000),
    requestApproval: async () => true,
    requestClientTool: async <T>(): Promise<T> => {
      throw new Error("Unexpected client tool");
    },
  };
  const found = z
    .object({ tools: z.array(z.object({ name: z.string() }).passthrough()) })
    .parse(await search.execute({ query: "transcribe audio" }, context));
  expect(found.tools.some((tool) => tool.name === "transcribe_audio")).toBe(false);
  expect(await load.execute({ names: ["transcribe_audio"] }, context)).toMatchObject({
    loaded: [],
    unavailable: [{ name: "transcribe_audio" }],
  });
  expect(loaded).toEqual(["transcribe_audio"]);
});

test("app access removes Assistant schemas, app names and loaded tools from discovery", async () => {
  const hidden = capabilityApp("secret", "Hidden app");
  let granted = true;
  const resolver = createAiToolResolver({
    conversationId: "conversation",
    actor,
    staticTools: [],
    execute: async () => ({ data: [] }),
    authority: { actor, accessSubject: aiChatAccessSubject(actor)!, credentialKind: "session", scopes: [] },
    listRegistry: async () => [hidden],
    listApps: async () => [
      {
        id: hidden.appId,
        name: hidden.appName,
        description: hidden.appDescription,
        icon: hidden.appIcon,
        routes: [],
        baseUrl: "http://secret.invalid",
        access: granted ? { kind: "signedIn" } : { kind: "roles", roles: ["admin"] },
      },
    ],
    store: { getLoadedTools: async () => ["secret.list"], loadTools: async () => ({ loaded: [], alreadyLoaded: [], evicted: [] }) },
  });
  const context = {
    signal: AbortSignal.timeout(1000),
    requestApproval: async () => false,
    requestClientTool: async <T>() => undefined as T,
  };
  expect((await resolver()).some((tool) => tool.def.name.startsWith("secret__"))).toBe(true);
  granted = false;
  const tools = await resolver();
  expect(tools.some((tool) => tool.def.name.startsWith("secret__"))).toBe(false);
  expect(tools.map((tool) => tool.def.description).join(" ")).not.toContain("secret.list");
  const list = tools.find((tool) => tool.def.name === "list_apps");
  if (!list || list.kind !== "server") throw new Error("list_apps is missing");
  const result = await list.execute(
    {},
    { signal: AbortSignal.timeout(1000), requestApproval: async () => false, requestClientTool: async <T>() => undefined as T },
  );
  expect(JSON.stringify(result)).not.toContain("Hidden app");
  const search = tools.find((tool) => tool.def.name === "search_tools");
  const load = tools.find((tool) => tool.def.name === "load_tools");
  if (!search || !load) throw new Error("discovery tools are missing");
  expect(await search.execute({ query: "secret" }, context)).toMatchObject({ tools: [] });
  expect(await load.execute({ names: ["secret.list", "secret__query__list", "missing.list"] }, context)).toMatchObject({
    loaded: [],
    alreadyLoaded: [],
    unavailable: [
      { name: "secret.list", reason: "unknown" },
      { name: "secret__query__list", reason: "unknown" },
      { name: "missing.list", reason: "unknown" },
    ],
  });
});

test("explains when an interactive scope offers only built-in tools", async () => {
  let discoveryHint = "";
  const tools = await createAiToolResolver({
    onPrepared: (snapshot) => {
      discoveryHint = snapshot.discoveryHint;
    },
    conversationId: "interactive",
    actor,
    staticTools: [],
    allowedTools: ["read_file", "memory"],
    store: createRunToolStore([]),
    listRegistry: async () => [capabilityApp("spaces")],
  })();
  expect(tools.map((tool) => tool.def.name)).toContain("search_tools");
  const description = discoveryHint;
  expect(description).toContain("This chat's tool scope allows no app operations.");
  expect(description).not.toContain("No Cloud app publishes operations right now");
});
