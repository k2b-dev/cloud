import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAiShortId } from "@k2b/cloud/ai";
import { createCoreApiRouter } from "@k2b/cloud/api";
import { CapabilityInvocationBodySchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, requireInvocation, userFromActor } from "@k2b/cloud/server";
import { capabilityInvocationOperation } from "@k2b/cloud/services/identity";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { prepareAgents } from "../../../../../scripts/fixtures/agents";
import { useTestCapabilityRegistry } from "../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { addChat } from "../../../../../scripts/fixtures/chat-askers";
import {
  compileCapabilities,
  invokeCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../../../../scripts/fixtures/code-platform";
import { personalApiKeys } from "../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "./capabilities";
import { chatPageManifest } from "./code/chat-pages.test-fixture";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agents_route");
  afterAll(() => database.drop(), 60_000);
}
await import("../../../../../scripts/fixtures/authorization-preload");

const ORIGIN = "https://cloud.example.test";
const compiled = compileCapabilities("core", aiCapabilities);

/** The capabilities of Core behind their signed call, as the running application offers them to itself. */
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: new Hono<AuthContext>().post(
    "/queries/:id",
    auth.readOnly,
    requireInvocation(
      (c) => {
        const id = c.req.param("id") ?? "";
        return {
          targetAppId: "core",
          operation: capabilityInvocationOperation("queries", id),
          schemaHash: compiled.queries.get(id)?.manifest.schemaHash ?? null,
        };
      },
      { getApp: async () => ({ id: "core" }) },
    ),
    async (c) => {
      const actor = c.get("actor");
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: c.req.param("id"),
        ...CapabilityInvocationBodySchema.parse(await c.req.json()),
        expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
        context: {
          authority: auth.getAuthority(c),
          actor,
          accessSubject: c.get("accessSubject"),
          user: userFromActor(actor),
          locale: "en",
          requestId: crypto.randomUUID(),
          origin: "http",
          signal: c.req.raw.signal,
        },
      });
      const answer = serializeCapabilityProviderResult(result, { locale: "en" });
      return new Response(answer.body, { status: answer.status, headers: { "content-type": "application/json" } });
    },
  ).fetch,
});
afterAll(() => provider.stop(true));

/** The list of agents over HTTP, as the sidebar asks for it, with the numbers of Code in them. */
suiteFor(
  "database",
  "valkey",
  "nats",
)("GET /api/ai/agents", () => {
  useTestSettings({ "app.url": ORIGIN });
  useTestCapabilityRegistry([
    {
      appId: "core",
      appName: "Core",
      appIcon: "ti ti-cloud",
      appDescription: "Fixture",
      endpoint: provider.url.origin,
      presentation: { baseLocale: "en", translations: {} },
      manifest: compiled.manifest,
    },
  ]);
  const agents = prepareAgents();
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected notification");
  };
  const { api } = createCoreApiRouter({
    notifications: {
      sendNewBrowserSignIn: unexpected,
      sendMagicLink: unexpected,
      sendIpaLoginHint: unexpected,
      sendPasswordReset: unexpected,
    },
  });
  const core = new Hono<AuthContext>().route("/api", api);
  const ask = (headers: Record<string, string>) =>
    core.request("/api/ai/agents", { headers: { origin: ORIGIN, "x-forwarded-for": uniqueCallerAddress(), ...headers } });
  type Answer = { agents: { id: string; name: string; waiting: number }[]; waiting: number };
  const listOf = async (headers: Record<string, string>) => {
    const response = await ask(headers);
    expect(response.status).toBe(200);
    const { agents: listed, waiting }: Answer = await response.json();
    return { agents: listed.map(({ name, waiting: count }) => [name, count]), waiting };
  };
  /** How many things wait, as "Waits for you" and its number in the sidebar of today read it. */
  const waitsForYou = async (headers: Record<string, string>): Promise<number> => {
    const response = await core.request("/api/capabilities/v1/queries/core/ai.open_questions", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress(), ...headers },
      body: JSON.stringify({ input: { timeZone: "UTC" } }),
    });
    expect(response.status).toBe(200);
    const answer: { data: { count: number } } = await response.json();
    return answer.data.count;
  };
  const signIn = async (userId: string) => {
    const token = await createTestSession(userId);
    return { token, headers: { cookie: `session_token=${token}` } };
  };

  /** Code of this person. With a chat its approved version waits there. Without one it runs, and only its person can confirm it. */
  const addCode = async (ownerId: string, chatId?: string) => {
    const [codeId, versionId] = [`c_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`, crypto.randomUUID()];
    await sql`INSERT INTO code.codes (id, owner_kind, owner_user_id, title, created_by, chat_conversation_id)
      VALUES (${codeId}, 'person', ${ownerId}::uuid, 'Weekly report', ${ownerId}::uuid, ${chatId ?? null}::uuid)`;
    await sql`INSERT INTO code.versions (id, code_id, number, source_files, bundle, source_hash, bundle_hash, manifest, source_bytes, bundle_bytes, created_by)
      VALUES (${versionId}::uuid, ${codeId}, 1, '{"code.ts":"fixture"}', 'fixture', ${"a".repeat(64)}, ${"b".repeat(64)},
        ${JSON.stringify(chatPageManifest)}::text::jsonb, 7, 7, ${ownerId}::uuid)`;
    if (!chatId) {
      await sql`UPDATE code.codes SET state = 'active', active_version_id = ${versionId}::uuid WHERE id = ${codeId}`;
      return;
    }
    const origin = { kind: "ai_chat", conversationId: chatId, automaticAfterReview: false, cardAnchor: "tool-submit" };
    await sql`INSERT INTO code.version_submissions (version_id, code_id, binding, origin, locale)
      VALUES (${versionId}::uuid, ${codeId}, '{}', ${JSON.stringify(origin)}::text::jsonb, 'en')`;
    await sql`INSERT INTO code.version_decisions (version_id, binding, approved, sole_admin, decided_by, decided_via, auth_epoch, outcome)
      VALUES (${versionId}::uuid, '{}', true, false, ${ben}::uuid, 'session', 0, 'approved')`;
  };
  /** A chat asks for a secret, which everybody who reads it can give. */
  const addSecret = async (chatId: string) => {
    const block = { kind: "tool", name: "code_secret", callId: "secret", status: "awaiting_client" };
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config, live_blocks)
      VALUES (${createAiShortId()}, ${chatId}::uuid, 'waiting_for_action', '{"kind":"chat"}'::jsonb, ${JSON.stringify([block])}::text::jsonb)
      RETURNING id`;
    if (!turn) throw new Error("The prepared turn is missing");
    await sql`INSERT INTO ai.pending_actions (conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope)
      VALUES (${chatId}::uuid, ${turn.id}::uuid, 'secret', 'client_tool', 'pending', 'code_secret', '{"name":"EXAMPLE"}'::jsonb, 'code_secret')`;
  };

  let anna: string;
  let ben: string;
  let clara: string;
  let invoices: string;
  beforeAll(async () => {
    [anna, ben, clara] = [await agents.addPerson("Anna"), await agents.addPerson("Ben"), await agents.addPerson("Clara")];
    const own = await agents.addPersonal(anna, { name: "Gustav" });
    const grants = [anna, ben].map((userId) => ({ principal: { type: "user" as const, userId }, level: "read" as const }));
    const team = await agents.addTeam({ name: "Invoices", grants });
    invoices = team.id;
    const [withoutAgent, ownChat, teamChat] = [
      await addChat({ userId: anna }),
      await addChat({ agentId: own.id, userId: anna }),
      await addChat({ agentId: team.id, userId: ben }),
    ];
    await addSecret(teamChat);
    for (const chat of [withoutAgent, ownChat, teamChat, teamChat]) await addCode(anna, chat);
    await addCode(anna);
  }, 60_000);

  const ANNA = {
    agents: [
      ["Gustav", 1],
      ["Invoices", 3],
    ],
    // One more in the chat without an agent, and the Code without a chat.
    waiting: 6,
  };

  test("the numbers of a person and of everybody else are the ones of Waits for you, also with Code", async () => {
    const annas = await signIn(anna);
    expect(await listOf(annas.headers)).toEqual(ANNA);
    expect(await waitsForYou(annas.headers)).toBe(6);
    // The Code is Anna's. For Ben only the secret waits at the same agent.
    const bens = await signIn(ben);
    expect(await listOf(bens.headers)).toEqual({ agents: [["Invoices", 1]], waiting: 1 });
    expect(await waitsForYou(bens.headers)).toBe(1);

    const access = sql`SELECT access_id FROM ai.agent_access link JOIN auth.access a ON a.id = link.access_id
      WHERE link.agent_id = ${invoices}::uuid AND a.user_id = ${ben}::uuid`;
    await sql`DELETE FROM auth.access WHERE id IN (${access})`;
    expect(await listOf(bens.headers)).toEqual({ agents: [], waiting: 0 });
    expect(await waitsForYou(bens.headers)).toBe(0);
  });

  test("a program of a person gets the same list, and a key that may not read gets none", async () => {
    const { token } = await signIn(anna);
    const keys = await personalApiKeys(anna, token);
    expect(await listOf(keys.full)).toEqual(ANNA);
    expect(await listOf(keys.read)).toEqual(ANNA);
    const refused = await ask(keys.write);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toMatch(/Gustav|Invoices/);
  });

  test("somebody who is not signed in gets nothing, and somebody without an agent an empty list that creates none", async () => {
    expect((await ask({})).status).toBe(401);
    expect((await ask({ cookie: "session_token=missing" })).status).toBe(401);
    const { headers } = await signIn(clara);
    expect(await listOf(headers)).toEqual({ agents: [], waiting: 0 });
    expect(await sql`SELECT 1 FROM ai.agents WHERE owner_user_id = ${clara}::uuid`).toHaveLength(0);
  });
});
