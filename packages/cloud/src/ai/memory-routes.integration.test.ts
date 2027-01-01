// The addresses for memories, learning runs and settings name the default agent of the person who asks, and the first message
// of somebody without an agent gives them one (#7540).

import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { SignJWT } from "jose";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { prepareIdentitySigner } from "../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { publicCloudOrigin } from "../shared/app-url";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat } from "./agents/chat-access.test-fixture";
import { makeDefaultAgent } from "./agents/personal-agents";
import { aiMemories } from "./memories";
import { aiMemoryLearningRuns } from "./memory-learning-runs";
import { createCloudAiMemoryTool } from "./memory-tool";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { aiRoutes } from "./routes";
import * as aiSettings from "./settings";
import { createAiShortId } from "./short-id";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_memory_routes");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../../../scripts/fixtures/authorization-preload");

suiteFor(
  "database",
  "valkey",
  "nats",
)("what Cloud says about the default agent and its memories", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  let origin: string;
  let anna: string;
  const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
  const settings = spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
    aiSettingsFixture({
      profiles: [aiModelFixture({ id: "mock-memory", modelId: "mock-memory", providerId: "mock-memory", model: "mock-memory" })],
      assignments: [aiAssignmentFixture("balanced", "mock-memory")],
    }),
  );
  beforeAll(async () => {
    origin = publicCloudOrigin(await platformSettings.get<string>("app.url"));
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-memory')`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-memory', id FROM entry`;
  }, 60_000);
  beforeEach(async () => {
    anna = await agents.addPerson("Anna Example");
  });
  afterEach(async () => {
    await sql`DELETE FROM ai.conversations`;
    await agents.cleanUp();
    warnings.mockClear();
  });
  afterAll(() => {
    warnings.mockRestore();
    settings.mockRestore();
  });

  type Caller = Record<string, string>;
  const inBrowser = async (person: string): Promise<Caller> => ({ cookie: `session_token=${await createTestSession(person)}` });
  const withCld = async (person: string): Promise<Caller> => {
    const signer = await prepareIdentitySigner("oauth");
    const { issuer } = await getIdentityRuntimeConfig();
    const token = new SignJWT({ token_use: "access", client_id: "cloud-cli", id: person, auth_epoch: 0, scope: "read write" });
    return {
      authorization: `Bearer ${await token
        .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
        .setIssuer(issuer)
        .setAudience("cloud")
        .setSubject(person)
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(signer.key)}`,
    };
  };
  const withKey = async (person: string): Promise<Caller> => (await personalApiKeys(person, await createTestSession(person))).full;
  const ask = async (caller: Caller, method: string, path: string, body?: unknown) => {
    const response = await aiRoutes.request(path, {
      method,
      headers: { "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress(), origin, ...caller },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const agentsOf = (person: string) => sql`SELECT name FROM ai.agents WHERE owner_user_id = ${person}::uuid`.values();
  const say = async (caller: Caller, chat: string, key: string = crypto.randomUUID()) => {
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM ai.conversations WHERE id = ${chat}::uuid`;
    return ask(caller, "POST", `/conversations/${row!.short_id}/turns`, { key, content: [{ type: "text", text: "I prefer tea." }] });
  };

  test("reading gives nobody an agent and says so, and the first entry gives one", async () => {
    const caller = await inBrowser(anna);
    expect(await ask(caller, "GET", "/memories")).toEqual({ status: 200, body: [] });
    expect((await ask(caller, "GET", "/prefs")).body).toMatchObject({ agent: null, memoryEnabled: true });
    expect((await ask(caller, "PUT", "/prefs", { memoryEnabled: true })).body).toMatchObject({ agent: null });
    expect((await ask(caller, "GET", "/memory-learning-runs")).body).toMatchObject({ agent: null, runs: [], total: 0 });
    expect((await ask(caller, "PATCH", "/memories/abcdef", { priority: "pinned" })).status).toBe(404);
    expect((await ask(caller, "DELETE", "/memories/abcdef")).status).toBe(404);
    expect(await agentsOf(anna)).toEqual([]);

    const added = await ask(caller, "POST", "/memories", { kind: "fact", content: "Drinks tea." });
    expect(added).toMatchObject({ status: 200, body: { content: "Drinks tea.", priority: "pinned", agent: { name: "Gustav" } } });
    expect(await agentsOf(anna)).toEqual([["Gustav"]]);
    expect((await ask(caller, "GET", "/prefs")).body.agent).toEqual(added.body.agent);
  });

  test("the addresses show and change only what the default agent knows, also for a program of the person", async () => {
    const [first, second] = [await agents.addPersonal(anna, { name: "First" }), await agents.addPersonal(anna, { name: "Second" })];
    const [ours, theirs] = [
      { agentId: first.id, userId: anna },
      { agentId: second.id, userId: anna },
    ];
    const shown = await aiMemories.create({ ...ours, kind: "fact", content: "Drinks tea." });
    const hidden = await aiMemories.create({ ...theirs, kind: "fact", content: "Drinks tea." });
    const chat = await addChat({ agentId: second.id, userId: anna });
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status)
      VALUES (${createAiShortId()}, ${chat}::uuid, 'completed') RETURNING id`;
    await aiMemoryLearningRuns.start({
      ...theirs,
      conversationId: chat,
      turnId: turn!.id,
      runKind: "turn",
      modelId: "mock",
      accountedTokens: 1,
    });
    for (const caller of [await inBrowser(anna), await withCld(anna), await withKey(anna)]) {
      const named = (await ask(caller, "GET", "/prefs")).body.agent;
      expect(named).toEqual({ id: first.shortId, name: "First" });
      const listed = await ask(caller, "GET", "/memories?q=tea");
      expect(listed.body).toMatchObject([{ id: shown.shortId, agent: named }]);
      expect(Object.keys(listed.body[0])).not.toContain("agentId");
      expect((await ask(caller, "GET", "/memory-learning-runs")).body).toMatchObject({ agent: named, total: 0, runs: [] });
      expect((await ask(caller, "PATCH", `/memories/${hidden.shortId}`, { content: "Drinks cocoa." })).status).toBe(404);
      expect((await ask(caller, "DELETE", `/memories/${hidden.shortId}`)).status).toBe(404);
      expect((await ask(caller, "PATCH", `/memories/${shown.shortId}`, { priority: "pinned" })).body).toMatchObject({ agent: named });
    }
    // Somebody else sees nothing of it.
    const ben = await inBrowser(await agents.addPerson("Ben Example"));
    expect((await ask(ben, "GET", "/memories")).body).toEqual([]);
    for (const { shortId } of [shown, hidden]) expect((await ask(ben, "DELETE", `/memories/${shortId}`)).status).toBe(404);

    // With another default the same addresses answer for that one.
    const caller = await inBrowser(anna);
    await makeDefaultAgent({ userId: anna, shortId: second.shortId });
    expect((await ask(caller, "GET", "/memories")).body).toMatchObject([{ id: hidden.shortId, agent: { name: "Second" } }]);
    expect((await ask(caller, "GET", "/memory-learning-runs")).body).toMatchObject({ agent: { name: "Second" }, total: 1 });
    expect((await ask(caller, "DELETE", `/memories/${hidden.shortId}`)).body).toEqual({ deleted: true });
    expect(await aiMemories.list(ours)).toHaveLength(1);
  });

  test("the preview of the system prompt shows what a new chat gets: the entries of the default agent and no others", async () => {
    const caller = await inBrowser(anna);
    const preview = async (): Promise<string> => {
      const answer = await ask(caller, "GET", "/prefs/system-prompt");
      expect(answer.status).toBe(200);
      return answer.body.prompt;
    };
    expect(await preview()).toContain("(no personalization yet)");
    expect(await agentsOf(anna)).toEqual([]);

    const [first, second] = [await agents.addPersonal(anna, { name: "First" }), await agents.addPersonal(anna, { name: "Second" })];
    const ben = await agents.addPerson("Ben Example");
    const other = await agents.addPersonal(ben, { name: "Third" });
    await aiMemories.create({ agentId: first.id, userId: anna, kind: "fact", content: "Keeps bees on the roof." });
    await aiMemories.create({ agentId: second.id, userId: anna, kind: "fact", content: "Repairs old clocks." });
    await aiMemories.create({ agentId: other.id, userId: ben, kind: "fact", content: "Sails on a lake." });
    const shown = await preview();
    expect(shown).toContain("Keeps bees on the roof.");
    expect(shown).not.toContain("(no personalization yet)");
    expect(shown).not.toContain("Repairs old clocks.");
    expect(shown).not.toContain("Sails on a lake.");

    expect((await ask(caller, "PUT", "/prefs", { memoryEnabled: false })).status).toBe(200);
    const without = await preview();
    expect(without).not.toContain("# Personalization");
    expect(without).not.toContain("Keeps bees on the roof.");
  });

  test("the first message with cld or an API key gives the person their one agent, and the tool can remember", async () => {
    const remember = (conversationId: string) => {
      const tool = createCloudAiMemoryTool("I prefer tea.");
      if (tool.location !== "server") throw new Error("The memory tool runs on the server");
      return tool.run({ action: "add", kind: "preference", content: "I prefer tea." }, { conversationId } as never);
    };
    for (const signIn of [withCld, withKey]) {
      const person = await agents.addPerson();
      const caller = await signIn(person);
      const chats = [await addChat({ userId: person }), await addChat({ userId: person })];
      expect(await remember(chats[0]!)).toMatchObject({ ok: false });
      // A program still cannot ask for the agent.
      expect((await ask(caller, "POST", "/agents/default")).status).toBe(403);
      expect(await agentsOf(person)).toEqual([]);
      const sent = await Promise.all(chats.map((chat) => say(caller, chat)));
      expect(sent.map((answer) => answer.status)).toEqual([201, 201]);
      expect(await agentsOf(person)).toEqual([["Gustav"]]);
      expect(JSON.stringify(sent)).not.toContain("Gustav");
      expect(await remember(chats[0]!)).toMatchObject({ ok: true });
      expect((await ask(caller, "GET", "/memories")).body).toMatchObject([{ content: "I prefer tea.", agent: { name: "Gustav" } }]);
    }
  });

  test("a message goes out while its person is being changed, and the next one brings the agent", async () => {
    const caller = await inBrowser(anna);
    const chat = await addChat({ userId: anna });
    const holder = await sql.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT 1 FROM auth.users WHERE id = ${anna}::uuid FOR NO KEY UPDATE`;
      expect((await say(caller, chat)).status).toBe(201);
    } finally {
      await holder`ROLLBACK`;
      holder.release();
    }
    expect(await agentsOf(anna)).toEqual([]);
    const lines = warnings.mock.calls.map((line) => Bun.inspect(line)).filter((line) => line.includes("got no agent"));
    expect(lines).toHaveLength(1);
    for (const secret of ["Anna", "tea"]) expect(lines[0]).not.toContain(secret);
    await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat}::uuid`;
    expect((await say(caller, chat)).status).toBe(201);
    expect(await agentsOf(anna)).toEqual([["Gustav"]]);
  });
});
