import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { useTestAppRegistry } from "../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../scripts/fixtures/code-account";
import { inLockOrder } from "../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { createCoreApiRouter } from "../api";
import type { Principal, ServiceAccountAccess } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { createAccess, deleteAccess, updateAccess } from "../server/services/access";
import { accounts } from "../services/accounts";
import { signInvocationToken } from "../services/identity/invocation-token";
import { prepareIdentitySigner } from "../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { makeModelsOnlyKey } from "../services/models-only-key.test-fixture";
import { type NewServiceAccountOwner, serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { session } from "../services/session";
import { createTestSession } from "../services/session/session.test-fixture";
import * as settings from "../services/settings";
import { useTestSettings } from "../services/settings/settings.test-fixture";
import { checkAiGatewayMessages } from "./gateway-messages";
import { migrateAiGateways } from "./gateway-migrate";
import { aiModelCatalog } from "./model-catalog";
import { createAiOpenAiRoutes } from "./openai-api";
import { aiQuotas } from "./quotas";
import { aiConversations } from "./store";
import { aiUsage } from "./usage";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_gateway");
  afterAll(() => database.drop());
}
await import("../../../../scripts/fixtures/authorization-preload");

const MODEL = "gateway-model";
const CHAT = "/ai/openai/v1/chat/completions";
const GATEWAY = "/ai/gateway/access";
/** Stands in everything that Anna has and that is no model. */
const SECRET = "Annas secret recipe";

/** The invented provider. One request costs 1: ten tokens in, at 100,000 for a million. */
const provider = { requests: 0, beforeAnswer: async () => {} };
let server: ReturnType<typeof Bun.serve>;
const answer = () => {
  const chunk = (delta: object, finish: string | null, usage?: object) =>
    `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "invented", choices: [{ index: 0, delta, finish_reason: finish }], usage })}\n\n`;
  const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
  return new Response(`${chunk({ role: "assistant", content: "Hello" }, null)}${chunk({}, "stop", usage)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

const unused = async () => {
  throw new Error("No notifications in this fixture");
};
const { api } = createCoreApiRouter({
  notifications: { sendMagicLink: unused, sendIpaLoginHint: unused, sendPasswordReset: unused, sendNewBrowserSignIn: async () => {} },
});
const router = new Hono().route("/ai/openai/v1", createAiOpenAiRoutes()).route("/", api);
const send = async (token: string | null, method: string, path: string, body?: unknown, locale = "en") =>
  router.request(path, {
    method,
    headers: {
      // Only the MCP route asks for both, and it refuses everybody without them.
      ...(path.startsWith("/mcp/") ? { accept: "application/json, text/event-stream" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      "x-cloud-locale": locale,
      "x-forwarded-for": uniqueCallerAddress(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const chat = async (token: string | null, model = MODEL) => {
  const response = await send(token, "POST", CHAT, { model, messages: [{ role: "user", content: "Hi" }] });
  const body = (await response.json()) as { error?: { code: string }; choices?: { message: { content: string } }[] };
  return response.status === 200 ? body.choices?.[0]?.message.content : `${response.status} ${body.error?.code}`;
};
const ANSWERED = "Hello";

const person = async (name: string, admin = false) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`gateway-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("Missing person");
  const token = await createTestSession(user.id);
  const signedIn = await session.authenticate(token);
  if (!signedIn) throw new Error("Missing session");
  return { user, token, browserSignIn: { userId: user.id, sid: signedIn.data.sid } };
};
type Person = Awaited<ReturnType<typeof person>>;
const keyOf = async (owner: NewServiceAccountOwner, name: string) => {
  const key = await serviceAccountCredentials.createServiceAccountWithKey({ owner, name });
  if (!key.ok) throw new Error(key.error.message);
  return { ...key.data, id: key.data.credential.serviceAccountId };
};
const programOf = ({ user, browserSignIn }: Person, access: ServiceAccountAccess, name = "Dictation") =>
  keyOf({ type: "person", user, browserSignIn, access }, name);
/** What a program gets when this person signs in to it, such as `cld login`. */
const oauthOf = async ({ user }: Person, scope: string) => {
  const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${user.id}::uuid`;
  const signer = await prepareIdentitySigner("oauth");
  const { issuer } = await getIdentityRuntimeConfig();
  return new SignJWT({ token_use: "access", client_id: "cloud-cli", id: user.id, auth_epoch: Number(row?.auth_epoch), scope })
    .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience("cloud")
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signer.key);
};
const toAdd = (serviceAccountId: string, permission = "read") => ({ principal: { type: "service_account", serviceAccountId }, permission });
const add = async (token: string, serviceAccountId: string) => {
  const response = await send(token, "POST", GATEWAY, toAdd(serviceAccountId));
  if (response.status !== 201) throw new Error(`Not added: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { access: { id: string } }).access.id;
};
const added = async (
  token: string,
): Promise<{ id: string; principal: Principal; displayName?: string; atRest?: true; lastUsedAt?: string | null }[]> =>
  ((await (await send(token, "GET", GATEWAY)).json()) as { access: [] }).access;
/** The entry of the person, through which they manage their gateway. No list shows it. */
const ownEntryOf = async ({ user }: Person) => {
  const [entry] = await sql<{ id: string }[]>`SELECT a.id FROM auth.access a JOIN ai.gateway_access g ON g.access_id = a.id
    WHERE g.user_id = ${user.id}::uuid AND a.user_id IS NOT NULL`;
  return entry!.id;
};

/** Lets exactly these use the model, and nobody else. */
const allow = async (...principals: Principal[]) => {
  await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.model_access WHERE model_id = ${MODEL})`;
  for (const principal of principals) {
    const access = await createAccess({ principal, permission: "read" });
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO ai.model_access (model_id, access_id) VALUES (${MODEL}, ${access.data.id}::uuid)`;
  }
};
const limit = async (...grants: { principal: Principal; limit: number }[]) => {
  const rules = JSON.stringify([{ scope: "*", hours: 24, anchor: "2020-01-01T00:00:00Z", grants }]);
  await sql`UPDATE ai.cost_config SET enabled = ${grants.length > 0}, rules = (${rules}::text)::jsonb`;
};
const asUser = ({ user }: Person) => ({ type: "user", userId: user.id }) as const;
const asAccount = (serviceAccountId: string) => ({ type: "service_account", serviceAccountId }) as const;
const usedBy = async (someone: Person) => (await aiQuotas.snapshot(asUser(someone), MODEL)).balances[0]?.used;

suiteFor(
  "database",
  "valkey",
  "nats",
)("the AI gateway of a person", () => {
  useTestAppRegistry(["core", "spaces"]);
  let anna: Person;
  let ben: Person;
  useTestSettings({
    "security.rate_limit_per_second": 100_000,
    "ai.enabled": true,
    "ai.openai_api_enabled": true,
    "ai.openai_api_max_concurrent_requests": 20,
  });
  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch: async () => {
        provider.requests++;
        await provider.beforeAnswer();
        return answer();
      },
    });
    const admin = await person("Administrator", true);
    await aiModelCatalog.createProvider(
      { id: MODEL, label: "Invented", type: "vllm", baseUrl: `http://localhost:${server.port}/v1`, dataBoundary: "private" },
      admin.user.id,
    );
    await aiModelCatalog.createModels(
      MODEL,
      [
        {
          id: MODEL,
          label: "Invented model",
          providerModel: "invented",
          capabilities: ["tools"],
          pricing: { inputPerMillion: 100_000, outputPerMillion: 0 },
          contextWindow: 128_000,
          maxOutputTokens: 4096,
        },
      ],
      admin.user.id,
    );
    const balanced = (await aiModelCatalog.assignments()).find(({ slot }) => slot === "balanced");
    await aiModelCatalog.assign("balanced", MODEL, balanced!.revision, admin.user.id);
  });
  afterAll(() => server?.stop(true));
  beforeEach(async () => {
    [anna, ben] = await Promise.all([person("Anna Beispiel"), person("Ben Beispiel")]);
    await allow(asUser(anna), asUser(ben));
    await limit();
  });
  afterEach(() => {
    provider.beforeAnswer = async () => {};
  });

  test("who gets in: this list, and nobody else", async () => {
    const [owner, own, notAdded] = [
      await programOf(anna, "owner"),
      await programOf(anna, "own"),
      await programOf(anna, "own", "Not added"),
    ];
    const admin = await person("Administrator", true);
    const byOrganization = (name: string) => keyOf({ type: "organization", actor: admin.user }, name);
    const [organization, organizationWithoutModel] = [
      await byOrganization(`Nightly report ${crypto.randomUUID()}`),
      await byOrganization(`Backup ${crypto.randomUUID()}`),
    ];
    const object = await keyOf(
      {
        type: "resource",
        appId: "spaces",
        resourceType: "space",
        resourceId: crypto.randomUUID(),
        actor: anna.user,
        accessSubject: asUser(anna),
        authorize: async () => ok(null),
      },
      "Import",
    );
    const appId = `gateway-${crypto.randomUUID().slice(0, 8)}`;
    const app = await serviceAccounts.createResourceBound({ name: "App", appId, resourceType: "cloud.app", resourceId: appId });
    if (!app.ok) throw new Error(app.error.message);
    const appKey = await serviceAccountCredentials.createResourceApiToken({
      serviceAccountId: app.data.id,
      actor: admin.user,
      name: "App",
      scopes: ["identity:invoke"],
    });
    if (!appKey.ok) throw new Error(appKey.error.message);
    const code = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
    const { token: invocation } = await signInvocationToken({
      targetAppId: "core",
      callingAppId: "assistant",
      operation: "capability.query:accounts",
      schemaHash: null,
      authority: {
        sub: code.id,
        principal_type: "service_account",
        access_subject_type: "service_account",
        access_subject_id: code.id,
        credential_kind: "mandate",
        scopes: [],
        mandate_id: crypto.randomUUID(),
        mandate_revision: 1,
        workload_type: "ai.task",
        workload_id: "task-1",
      },
    });
    const before = await makeModelsOnlyKey(await programOf(anna, "owner", "Editor"));
    await add(anna.token, own.id);
    // Access to the model itself opens nothing for an account that this address is not for.
    await allow(asUser(anna), asAccount(organization.id), asAccount(object.id), asAccount(code.id));
    // Nobody can share a model with an account of Anna itself. Her gateway is the only way.
    expect(await createAccess({ principal: asAccount(notAdded.id), permission: "read" })).toMatchObject({ ok: false });

    const expected: [who: string, token: string | null, answer: string][] = [
      ["an account with all rights of Anna", owner.token, ANSWERED],
      ["an account of Anna with rights of its own that she added", own.token, ANSWERED],
      ["an account of the organization that may use the model", organization.token, ANSWERED],
      ["an account of the organization that may not", organizationWithoutModel.token, "404 model_not_found"],
      ["an account of Anna that she did not add", notAdded.token, "401 invalid_api_key"],
      ["the account of an object", object.token, "401 invalid_api_key"],
      ["the account with which an app signs in", appKey.data.token, "401 invalid_api_key"],
      ["Code", invocation, "401 invalid_api_key"],
      ["a program that Anna signed in to", await oauthOf(anna, "read write admin"), "401 invalid_api_key"],
      ["the session of Anna", anna.token, "401 invalid_api_key"],
      ["a key from before that was only for AI models", before.token, "401 invalid_api_key"],
      ["an unknown key", owner.token.slice(0, -1) + (owner.token.endsWith("0") ? "1" : "0"), "401 invalid_api_key"],
      ["nobody", null, "401 invalid_api_key"],
    ];
    for (const [who, token, result] of expected) {
      expect(await chat(token), who).toBe(result);
      expect((await send(token, "GET", "/ai/openai/v1/models")).status, who).toBe(result.startsWith("401") ? 401 : 200);
    }
    // Code gets no key at all, so it has nothing else to try.
    expect((await serviceAccountCredentials.createApiToken({ serviceAccountId: code.id, name: "Code", scopes: null })).ok).toBe(false);
    const models = async (token: string) =>
      ((await (await send(token, "GET", "/ai/openai/v1/models")).json()) as { data: { id: string }[] }).data.map(({ id }) => id);
    expect(await models(own.token)).toEqual([MODEL, "cloud/balanced"]);
    expect(await models(own.token)).toEqual(await models(owner.token));
    expect(await models(organizationWithoutModel.token)).toEqual([]);

    // Every new model starts like this. "All signed-in people" are people, so Anna's accounts have it and no other account.
    await allow({ type: "authenticated" });
    for (const { token } of [owner, own]) {
      expect(await models(token)).toEqual([MODEL, "cloud/balanced"]);
      expect(await chat(token)).toBe(ANSWERED);
    }
    for (const { token } of [organization, organizationWithoutModel]) {
      expect(await models(token)).toEqual([]);
      expect(await chat(token)).toBe("404 model_not_found");
    }
    expect(await chat(notAdded.token)).toBe("401 invalid_api_key");

    // Switched off, the address answers nobody, also not a new key.
    await settings.set("ai.openai_api_enabled", false);
    try {
      const fresh = await programOf(anna, "owner", "New");
      for (const token of [fresh.token, owner.token, own.token, organization.token])
        expect(await chat(token)).toBe("403 openai_api_disabled");
    } finally {
      await settings.set("ai.openai_api_enabled", true);
    }
  });

  test("an account that Anna added reaches her models, and nothing else of hers", async () => {
    const own = await programOf(anna, "own");
    const made = async (method: string, path: string, body: unknown): Promise<unknown> => {
      const response = await send(anna.token, method, path, body);
      expect([200, 201], `${path}: ${await response.clone().text()}`).toContain(response.status);
      return response.json();
    };
    const chatId = (await aiConversations.createConversation({ asker: { storedPersonId: anna.user.id }, title: SECRET })).shortId;
    const draft = (expectedRevision: number) => ({ expectedRevision, content: [{ type: "text", text: SECRET }] });
    const { revision } = (await made("PUT", `/ai/conversations/${chatId}/draft`, draft(0))) as { revision: number };
    await made("PUT", `/ai/conversations/${chatId}/files/content`, { path: "/recipe.md", content: SECRET });
    await made("POST", "/ai/memories", { kind: "fact", content: SECRET });
    // So high that she has used 0 percent. The account has no allowance of its own, and that counts as used up.
    await limit({ principal: asUser(anna), limit: 1_000_000 });
    await made("POST", "/ai/skills", { name: "secret-recipe", description: SECRET, instructions: SECRET });
    // The status and the models answer `200` also when Anna cannot use the model. Then `unavailable` follows the ID.
    const usable = `{"class":"balanced","variantId":"${MODEL}"}`;
    // `refused`: only a person gets in. `own`: every account gets in and sees what is its own or the same for everybody.
    // `outdated`: a program that saves a draft is an old one. It hears that before anybody looks for the chat.
    // Anna herself succeeds on every way, and the last entry is what she finds there and the account must not.
    type Way = [account: "refused" | "outdated" | "own", method: string, path: string, body?: unknown, shows?: string];
    const ways: Way[] = [
      ["refused", "GET", "/me"],
      ["refused", "GET", "/me/service-accounts"],
      ["refused", "POST", "/me/service-accounts", { access: "own", name: "Another", key: {} }],
      ["own", "GET", "/ai/status", undefined, usable],
      ["own", "GET", "/ai/models", undefined, usable],
      ["own", "GET", "/ai/quotas", undefined, '"usedPercent":0,'],
      ["refused", "GET", "/ai/prefs"],
      ["refused", "GET", "/ai/memories", undefined, SECRET],
      ["refused", "POST", "/ai/memories", { kind: "fact", content: "Something" }],
      ["refused", "GET", "/ai/conversations", undefined, SECRET],
      ["refused", "GET", "/ai/conversations/page", undefined, SECRET],
      ["refused", "GET", `/ai/conversations/${chatId}`, undefined, SECRET],
      ["refused", "GET", `/ai/conversations/${chatId}/timeline`],
      ["refused", "GET", `/ai/conversations/${chatId}/draft`, undefined, SECRET],
      ["outdated", "PUT", `/ai/conversations/${chatId}/draft`, draft(revision), SECRET],
      ["refused", "GET", `/ai/conversations/${chatId}/files`, undefined, "recipe.md"],
      ["refused", "GET", `/ai/conversations/${chatId}/files/content?path=/recipe.md`, undefined, SECRET],
      ["refused", "PUT", `/ai/conversations/${chatId}/files/content`, { path: "/recipe.md", content: "Overwritten" }],
      ["refused", "GET", "/ai/resources"],
      ["refused", "GET", "/ai/resources/recent"],
      ["own", "GET", "/ai/skills", undefined, SECRET],
      ["refused", "POST", "/ai/skills", { name: "another", description: "Another", instructions: "Another" }],
      ["refused", "GET", GATEWAY],
      ["own", "POST", "/mcp/v1", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
    ];
    const reach = async (token: string, [, method, path, body]: Way) => {
      const response = await send(token, method, path, body);
      return { status: response.status, text: await response.text() };
    };
    const reached = async (token: string) => {
      const answers: Awaited<ReturnType<typeof reach>>[] = [];
      for (const way of ways) answers.push(await reach(token, way));
      return answers;
    };
    // Whoever has nothing of Anna's sees what is the same for everyone.
    const alone = await reached(own.token);
    expect(await chat(own.token)).toBe("401 invalid_api_key");
    await add(anna.token, own.id);
    expect(await chat(own.token)).toBe(ANSWERED);
    const afterwards = await reached(own.token);
    const times = (text: string) => text.replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, "a time");
    for (const [index, way] of ways.entries()) {
      const [account, method, path, , shows] = way;
      const [name, before, after] = [`${method} ${path}`, alone[index]!, afterwards[index]!];
      expect(before.status, name).toBe({ refused: 403, outdated: 409, own: 200 }[account]);
      if (account === "outdated") expect(JSON.parse(before.text), name).toMatchObject({ code: "client_outdated" });
      expect({ ...after, text: times(after.text) }, name).toEqual({ ...before, text: times(before.text) });
      for (const hidden of [SECRET, ...(shows ? [shows] : [])]) expect(after.text, name).not.toContain(hidden);
      // The way works and leads to what it names, so a refusal is one of the account.
      const hers = await reach(anna.token, way);
      expect([200, 201], `Anna: ${name}: ${hers.text}`).toContain(hers.status);
      if (shows) expect(hers.text, `Anna: ${name}`).toContain(shows);
      // MCP answers `200` for an error as well.
      if (path.startsWith("/mcp/"))
        for (const { text } of [before, after, hers])
          expect(JSON.parse(text), `${name}: ${text}`).toMatchObject({ result: { tools: expect.any(Array) } });
    }
    // The request left no chat beside the one of Anna, and its text stands nowhere.
    expect(
      await sql`SELECT 1 FROM ai.conversations chat JOIN ai.agents agent ON agent.id = chat.agent_id
        WHERE agent.owner_user_id = ${anna.user.id}::uuid AND NOT chat.is_main`,
    ).toHaveLength(1);
  });

  test("only Anna and what may do everything for her can change her gateway", async () => {
    const [own, owner] = [await programOf(anna, "own"), await programOf(anna, "owner")];
    const unknown = await (await send(anna.token, "POST", GATEWAY, toAdd(crypto.randomUUID()))).json();
    const admin = await person("Administrator", true);
    const organization = await keyOf({ type: "organization", actor: admin.user }, `Nightly report ${crypto.randomUUID()}`);
    const ofBen = await programOf(ben, "own");
    const disabled = await programOf(anna, "own", "Disabled");
    await serviceAccounts.setStatus({ id: disabled.id, status: "disabled" });
    const app = await serviceAccounts.createResourceBound({
      name: "App",
      appId: "gateway-app",
      resourceType: "cloud.app",
      resourceId: "gateway-app",
    });
    if (!app.ok) throw new Error(app.error.message);

    // An account that Anna cannot add answers the same, whether it exists or not.
    for (const [who, token, id] of [
      ["Ben, for the account of Anna", ben.token, own.id],
      ["Ben, for the account that may do everything for Anna", ben.token, owner.id],
      ["Anna, for the account of Ben", anna.token, ofBen.id],
      ["Anna, for the organization", anna.token, organization.id],
      ["Anna, for an app", anna.token, app.data.id],
      ["Anna, for Code", anna.token, (await insertCodeAccount(`demo.item:${crypto.randomUUID()}`)).id],
      ["Anna, for a disabled account", anna.token, disabled.id],
    ] as const) {
      const response = await send(token, "POST", GATEWAY, toAdd(id));
      expect([response.status, await response.json()], who).toEqual([403, unknown]);
    }
    const everything = await send(anna.token, "POST", GATEWAY, toAdd(owner.id));
    expect([everything.status, await everything.json()]).toMatchObject([403, { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" }]);
    for (const level of ["none", "write", "admin"])
      expect((await send(anna.token, "POST", GATEWAY, toAdd(own.id, level))).status, level).toBe(400);
    expect((await send(anna.token, "POST", GATEWAY, { principal: asUser(ben), permission: "read" })).status).toBe(400);
    expect(await added(anna.token)).toEqual([]);

    // The lower of access and sign-in counts.
    const entry = await add(anna.token, own.id);
    for (const [who, token] of [
      ["a sign-in without the right to manage", await oauthOf(anna, "read write")],
      ["a sign-in that only reads", await oauthOf(anna, "read")],
      ["the account that was added", own.token],
      ["an account of the organization", organization.token],
    ] as const)
      for (const [method, path, body] of [
        ["GET", GATEWAY],
        ["POST", GATEWAY, toAdd(own.id)],
        ["DELETE", `${GATEWAY}/${entry}`],
      ] as const)
        expect((await send(token, method, path, body)).status, `${who}: ${method}`).toBe(403);
    expect((await send(null, "GET", GATEWAY)).status).toBe(401);
    expect((await send(ben.token, "DELETE", `${GATEWAY}/${entry}`)).status).toBe(404);
    expect(await added(ben.token)).toEqual([]);

    // Her own entry is no choice: nobody sees it, and nobody can remove it.
    expect((await send(anna.token, "DELETE", `${GATEWAY}/${await ownEntryOf(anna)}`)).status).toBe(404);
    expect(await added(anna.token)).toMatchObject([{ id: entry, principal: asAccount(own.id), permission: "read" }]);
    const again = await send(anna.token, "POST", GATEWAY, toAdd(own.id));
    expect([again.status, await again.json()]).toMatchObject([200, { access: { id: entry } }]);

    // A program with all rights of Anna may do it for her, with a key and with a sign-in.
    for (const token of [owner.token, await oauthOf(anna, "read write admin")]) {
      const [current] = await added(token);
      expect((await send(token, "DELETE", `${GATEWAY}/${current!.id}`)).status).toBe(200);
      expect(await chat(own.token)).toBe("401 invalid_api_key");
      await add(token, own.id);
      expect(await chat(own.token)).toBe(ANSWERED);
    }
  });

  test("the list says when each account was last used", async () => {
    const [own, silent] = [await programOf(anna, "own"), await programOf(anna, "own", "Weather station")];
    for (const { id } of [own, silent]) await add(anna.token, id);
    const lastUses = async () => new Map((await added(anna.token)).map(({ displayName, lastUsedAt }) => [displayName, lastUsedAt]));
    expect(await lastUses()).toEqual(
      new Map([
        ["Dictation", null],
        ["Weather station", null],
      ]),
    );
    await sql`UPDATE auth.service_account_credentials SET last_used_at = '2026-11-26T07:12:00Z' WHERE service_account_id = ${own.id}::uuid`;
    expect(await lastUses()).toEqual(
      new Map([
        ["Dictation", "2026-11-26T07:12:00.000Z"],
        ["Weather station", null],
      ]),
    );
    // adding it again answers the same, and a key that took the place of the old one was never used
    const again = async (token: string) =>
      ((await (await send(token, "POST", GATEWAY, toAdd(own.id))).json()) as { access: { lastUsedAt?: string | null } }).access;
    expect((await again(anna.token)).lastUsedAt).toBe("2026-11-26T07:12:00.000Z");
    const { user, browserSignIn } = anna;
    const replaced = await serviceAccountCredentials.replaceApiKey({
      credentialId: own.credential.id,
      owner: { type: "person", user, browserSignIn },
    });
    expect(replaced.ok).toBe(true);
    expect((await lastUses()).get("Dictation")).toBeNull();
    expect((await again(anna.token)).lastUsedAt).toBeNull();

    // a key that may do everything for Anna reads the list, and not when her accounts were used
    const everything = await programOf(anna, "owner", "Everything");
    const entries = await added(everything.token);
    expect(entries.map(({ displayName }) => displayName)).toEqual(["Dictation", "Weather station"]);
    for (const entry of [...entries, await again(everything.token)]) expect(entry).not.toHaveProperty("lastUsedAt");
  });

  test("every refusal is in the language of the request, with the same code and status", async () => {
    expect(checkAiGatewayMessages()).toEqual([]);
    const [own, owner, other] = [await programOf(anna, "own"), await programOf(anna, "owner"), await programOf(anna, "own", "Other")];
    const entry = await add(anna.token, own.id);
    const busy = (request: () => Promise<Response>) =>
      sql.begin(async (tx) => {
        await tx`SELECT 1 FROM auth.service_accounts WHERE id = ${own.id}::uuid FOR UPDATE`;
        return request();
      });
    // Removes the new entry in the moment in which it is saved.
    await sql`CREATE OR REPLACE FUNCTION ai.remove_entry_in_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      DELETE FROM auth.access WHERE id = NEW.access_id AND service_account_id IS NOT NULL; RETURN NULL; END $$`;
    const removed = async (request: () => Promise<Response>) => {
      await sql`CREATE CONSTRAINT TRIGGER remove_entry AFTER INSERT ON ai.gateway_access DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION ai.remove_entry_in_test()`;
      try {
        return await request();
      } finally {
        await sql`DROP TRIGGER remove_entry ON ai.gateway_access`;
      }
    };
    const withoutManage = async (request: () => Promise<Response>) => {
      const hers = await ownEntryOf(anna);
      await updateAccess({ id: hers, permission: "write" });
      try {
        return await request();
      } finally {
        await updateAccess({ id: hers, permission: "admin" });
      }
    };
    const only = [
      "Only you, or a program that may do everything you may do, can change who uses your AI models.",
      "Nur du selbst oder ein Programm, das alles darf, was du darfst, kann ändern, wer deine KI-Modelle nutzt.",
    ] as const;
    const changed = [
      "Access was changed at the same moment. Try again.",
      "Im selben Moment wurde ein Zugriff geändert. Versuche es noch einmal.",
    ] as const;
    type Refusal = [status: number, code: string, en: string, de: string];
    type Request = [token: string, method: string, path: string, body?: unknown];
    const table: [request: Request, refusal: Refusal, around?: typeof busy][] = [
      [
        [own.token, "GET", GATEWAY],
        [403, "FORBIDDEN", ...only],
      ],
      [
        [own.token, "POST", GATEWAY, toAdd(other.id)],
        [403, "FORBIDDEN", ...only],
      ],
      [
        [own.token, "DELETE", `${GATEWAY}/${entry}`],
        [403, "FORBIDDEN", ...only],
      ],
      [
        [anna.token, "POST", GATEWAY, toAdd(crypto.randomUUID())],
        [
          403,
          "ACCOUNT_NOT_AVAILABLE",
          "This service account cannot be added. It does not exist, it is disabled, or it is not one of your own.",
          "Dieses Dienstkonto lässt sich nicht hinzufügen. Es existiert nicht, es ist deaktiviert oder es ist keines von deinen.",
        ],
      ],
      [
        [anna.token, "POST", GATEWAY, toAdd(owner.id)],
        [
          403,
          "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON",
          "This service account may do everything you may do, so it can use your AI models already.",
          "Dieses Dienstkonto darf alles, was du darfst. Es kann deine KI-Modelle deshalb schon nutzen.",
        ],
      ],
      [
        [anna.token, "POST", GATEWAY, toAdd(other.id)],
        [
          403,
          "ACCOUNT_OWNER_DOES_NOT_MANAGE",
          "You cannot add a service account at the moment, because you do not manage access to your AI models. Ask an administrator.",
          "Du kannst im Moment kein Dienstkonto hinzufügen, weil du den Zugriff auf deine KI-Modelle nicht verwaltest. Wende dich an die Administration.",
        ],
        withoutManage,
      ],
      [
        [anna.token, "DELETE", `${GATEWAY}/${crypto.randomUUID()}`],
        [404, "NOT_FOUND", "You have no such entry. Load the list again.", "Du hast keinen solchen Eintrag. Lade die Liste neu."],
      ],
      [[anna.token, "POST", GATEWAY, toAdd(own.id)], [409, "CONFLICT", ...changed], busy],
      [[anna.token, "DELETE", `${GATEWAY}/${entry}`], [409, "CONFLICT", ...changed], busy],
      [[anna.token, "POST", GATEWAY, toAdd(other.id)], [409, "CONFLICT", ...changed], removed],
    ];
    for (const [[token, method, path, body], [status, code, en, de], around] of table)
      for (const [locale, message] of [
        ["en", en],
        ["de", de],
      ] as const) {
        const request = async () => send(token, method, path, body, locale);
        const response = await (around ? around(request) : request());
        expect([response.status, await response.json()], `${method} ${code} ${locale}`).toMatchObject([status, { code, message }]);
      }
    expect(await added(anna.token)).toMatchObject([{ id: entry }]);
  });

  test("two programs that add the first account at the same moment both succeed, with one gateway", async () => {
    for (let round = 0; round < 5; round++) {
      const someone = await person("Cleo Beispiel");
      const [first, second] = [await programOf(someone, "own", "First"), await programOf(someone, "own", "Second")];
      const answers = await Promise.all([first, second].map(({ id }) => send(someone.token, "POST", GATEWAY, toAdd(id))));
      expect(answers.map(({ status }) => status)).toEqual([201, 201]);
      const rows = await sql<{ level: string }[]>`SELECT a.permission AS level FROM ai.gateways g
        JOIN ai.gateway_access ga ON ga.user_id = g.user_id JOIN auth.access a ON a.id = ga.access_id
        WHERE g.user_id = ${someone.user.id}::uuid ORDER BY 1`;
      expect(rows.map(({ level }) => level)).toEqual(["read", "read", "admin"]);
      // The same account at the same moment has one entry.
      const third = await programOf(someone, "own", "Third");
      const same = await Promise.all([1, 2].map(() => send(someone.token, "POST", GATEWAY, toAdd(third.id))));
      expect(same.map(({ status }) => status).sort()).toEqual([200, 201]);
      expect(await added(someone.token)).toHaveLength(3);
    }
    await Promise.all([migrateAiGateways(), migrateAiGateways()]);
  });

  test("the next request follows what Anna can use now", async () => {
    const [own, owner] = [await programOf(anna, "own"), await programOf(anna, "owner")];
    let entry = await add(anna.token, own.id);
    const both = async (model?: string) => [await chat(own.token, model), await chat(owner.token, model)];
    const works = async () => {
      expect(await both()).toEqual([ANSWERED, ANSWERED]);
      expect(await both("cloud/balanced")).toEqual([ANSWERED, ANSWERED]);
    };
    await works();

    await allow(asUser(ben));
    const lost = "404 model_not_found";
    expect(await both()).toEqual([lost, lost]);
    expect(await both("cloud/balanced")).toEqual([lost, lost]);
    await allow(asUser(anna));
    await works();

    const ended = "401 invalid_api_key";
    for (const [state, change, back] of [
      ["locked", sql`status = 'locked'`, sql`status = 'active'`],
      ["expired", sql`account_expires = '2001-01-01Z'`, sql`account_expires = NULL`],
    ] as const) {
      await sql`UPDATE auth.users SET ${change} WHERE id = ${anna.user.id}::uuid`;
      expect(await both(), state).toEqual([ended, ended]);
      await sql`UPDATE auth.users SET ${back} WHERE id = ${anna.user.id}::uuid`;
      await works();
    }

    expect((await send(anna.token, "DELETE", `${GATEWAY}/${entry}`)).status).toBe(200);
    expect(await both()).toEqual([ended, ANSWERED]);
    entry = await add(anna.token, own.id);
    await works();
    await serviceAccounts.setStatus({ id: own.id, status: "disabled" });
    expect(await both()).toEqual([ended, ANSWERED]);
    expect((await send(anna.token, "DELETE", `${GATEWAY}/${entry}`)).status).toBe(200);
    await serviceAccounts.setStatus({ id: own.id, status: "active" });
    expect(await both()).toEqual([ended, ANSWERED]);
    await add(anna.token, own.id);
    await works();

    await sql`DELETE FROM auth.users WHERE id = ${anna.user.id}::uuid`;
    expect(await both()).toEqual([ended, ended]);
    expect(await sql`SELECT 1 FROM ai.gateway_access WHERE user_id = ${anna.user.id}::uuid`).toHaveLength(0);
  });

  test("a request that waits for its place ends when the account, the model or Anna goes", async () => {
    const own = await programOf(anna, "own");
    const waits = (holder: typeof sql) => holder`SELECT 1 FROM ai.cost_config WHERE singleton FOR UPDATE`;
    const until = async (change: () => Promise<unknown>) => {
      const before = provider.requests;
      const [result] = await inLockOrder<unknown>(waits, [() => chat(own.token), change]);
      expect(provider.requests - before).toBe(result === ANSWERED ? 1 : 0);
      return result;
    };
    const entry = await add(anna.token, own.id);
    expect(await until(async () => {})).toBe(ANSWERED);
    expect(await until(() => send(anna.token, "DELETE", `${GATEWAY}/${entry}`))).toBe("401 invalid_api_key");
    await add(anna.token, own.id);
    expect(await until(() => allow(asUser(ben)))).toBe("404 model_not_found");
    await allow(asUser(anna));
    expect(await until(() => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna.user.id}::uuid`.then(() => {}))).toBe(
      "401 invalid_api_key",
    );
    await sql`UPDATE auth.users SET status = 'active' WHERE id = ${anna.user.id}::uuid`;
    // What never reached the provider costs nothing.
    expect(await usedBy(anna)).toBe(1);
  });

  test("a request that waits for its place gets 401 when its person or account is deleted, and the provider no call", async () => {
    const deletePerson = ({ user }: Person) => sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`.then(() => {});
    const deleteAccount = (id: string) => sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`.then(() => {});
    const admin = await person("Administrator", true);
    const cases: [who: string, token: string, end: () => Promise<unknown>][] = [];
    for (const access of ["owner", "own"] as const)
      for (const gone of ["person", "account"] as const) {
        const someone = await person("Cleo Beispiel");
        const key = await programOf(someone, access);
        if (access === "own") await add(someone.token, key.id);
        cases.push([`${access}, ${gone}`, key.token, () => (gone === "person" ? deletePerson(someone) : deleteAccount(key.id))]);
      }
    const organization = await keyOf({ type: "organization", actor: admin.user }, `Nightly report ${crypto.randomUUID()}`);
    cases.push(["organization, account", organization.token, () => deleteAccount(organization.id)]);
    await allow({ type: "authenticated" }, asAccount(organization.id));
    for (const [index, [who, token, end]] of cases.entries()) {
      expect(await chat(token), who).toBe(ANSWERED);
      const before = provider.requests;
      const waiting = async () => {
        const stream = index % 2 === 1;
        const response = await send(token, "POST", CHAT, { model: MODEL, stream, messages: [{ role: "user", content: "Hi" }] });
        return [response.status, ((await response.json()) as { error: { code: string } }).error.code];
      };
      // The accounting holds this lock while it writes a call, so the request stands right before its own.
      const [answer] = await inLockOrder<unknown>(
        (holder) => holder`SELECT 1 FROM ai.cost_config WHERE singleton FOR UPDATE`,
        [waiting, end],
      );
      expect(answer, who).toEqual([401, "invalid_api_key"]);
      expect(provider.requests, who).toBe(before);
      expect(await chat(token), who).toBe("401 invalid_api_key");
    }
  });

  test("an entry at rest stays in the list and opens nothing until it counts again", async () => {
    const own = await programOf(anna, "own");
    const entry = await add(anna.token, own.id);
    const hers = await ownEntryOf(anna);
    const manages = async (permission: "write" | "admin") =>
      expect((await updateAccess({ id: hers, permission })).ok, permission).toBe(true);
    const listed = async () => (await added(anna.token)).map(({ id, atRest }) => ({ id, atRest }));
    expect(await listed()).toEqual([{ id: entry, atRest: undefined }]);
    await manages("write");
    expect(await listed()).toEqual([{ id: entry, atRest: true }]);
    expect(await chat(own.token)).toBe("401 invalid_api_key");
    await manages("admin");
    expect(await listed()).toEqual([{ id: entry, atRest: undefined }]);
    expect(await chat(own.token)).toBe(ANSWERED);
    expect((await deleteAccess({ id: hers })).ok).toBe(true);
    expect(await listed()).toEqual([]);
    expect(await chat(own.token)).toBe("401 invalid_api_key");
  });

  test("an entry at rest counts again when Anna adds its account again", async () => {
    const own = await programOf(anna, "own");
    const entry = await add(anna.token, own.id);
    // the entry rests on one that no longer manages, and Anna manages her gateway through another one
    expect((await updateAccess({ id: await ownEntryOf(anna), permission: "write" })).ok).toBe(true);
    const manages = await createAccess({ principal: asUser(anna), permission: "admin" });
    if (!manages.ok) throw new Error(manages.error.message);
    await sql`INSERT INTO ai.gateway_access (access_id, user_id) VALUES (${manages.data.id}::uuid, ${anna.user.id}::uuid)`;
    expect(await added(anna.token)).toMatchObject([{ id: entry, atRest: true }]);
    expect(await chat(own.token)).toBe("401 invalid_api_key");

    const again = await send(anna.token, "POST", GATEWAY, toAdd(own.id));
    expect(again.status).toBe(200);
    expect(((await again.json()) as { access: object }).access).not.toHaveProperty("atRest");
    expect((await added(anna.token)).map(({ id }) => id)).toEqual([entry]);
    expect(await chat(own.token)).toBe(ANSWERED);
  });

  test("every account of Anna counts toward her one limit and her places, and the usage names it", async () => {
    const [first, second, owner] = [
      await programOf(anna, "own", "Dictation"),
      await programOf(anna, "own", "Editor"),
      await programOf(anna, "owner", "Laptop"),
    ];
    const all = [first, second, owner];
    await add(anna.token, first.id);
    await add(anna.token, second.id);
    // The limit of the account itself counts for nothing.
    await limit(
      { principal: asUser(anna), limit: 4 },
      { principal: asUser(ben), limit: 1 },
      { principal: asAccount(first.id), limit: 100 },
    );
    expect(await chat(first.token)).toBe(ANSWERED);

    // Three at the same moment, one from each account, and each of them counts.
    let arrived = 0;
    let release = () => {};
    const everyone = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.beforeAnswer = async () => {
      if (++arrived === all.length) release();
      await everyone;
    };
    expect(await Promise.all(all.map(({ token }) => chat(token)))).toEqual([ANSWERED, ANSWERED, ANSWERED]);
    expect(await usedBy(anna)).toBe(4);
    // At its end none of them gets anything, also not all at once, and the limit of Ben is his own.
    const requests = provider.requests;
    expect(await Promise.all(all.map(({ token }) => chat(token)))).toEqual(all.map(() => "429 insufficient_quota"));
    expect(provider.requests).toBe(requests);
    expect(await chat((await programOf(ben, "owner")).token)).toBe(ANSWERED);
    expect(await usedBy(ben)).toBe(1);

    await limit();
    // One place for Anna: while one of her accounts holds it, the others wait outside.
    await settings.set("ai.openai_api_max_concurrent_requests", 1);
    try {
      let free = () => {};
      const held = new Promise<void>((resolve) => {
        free = resolve;
      });
      const holds = new Promise<void>((resolve) => {
        provider.beforeAnswer = async () => {
          resolve();
          await held;
        };
      });
      const running = chat(first.token);
      await holds;
      for (const { token } of [second, owner]) expect(await chat(token)).toBe("429 too_many_concurrent_requests");
      free();
      expect(await running).toBe(ANSWERED);
    } finally {
      await settings.set("ai.openai_api_max_concurrent_requests", 20);
    }

    const runs = async () =>
      (await aiUsage.report("24h", { userId: anna.user.id })).runs.items
        .map((run) => [run.userLabel, run.serviceAccountName, run.serviceAccountId].join(" / "))
        .sort();
    const counted = [first, first, first, second, owner].map(({ id, credential }) => `Anna Beispiel / ${credential.name} / ${id}`).sort();
    expect(await runs()).toEqual(counted);
    const deleted = await send(anna.token, "DELETE", `/me/service-accounts/${first.id}`);
    expect(deleted.status).toBe(200);
    expect(await runs()).toEqual(counted);
    expect(await chat(first.token)).toBe("401 invalid_api_key");
  });
});
