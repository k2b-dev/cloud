import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations, aiMemories, aiProjects, aiProjectsRoutes, createAiApprovalPreferenceRoutes } from "@k2b/cloud/ai";
import { type AuthContext, auth, createAccess } from "@k2b/cloud/server";
import { oauthTokens, type ServiceAccount, serviceAccountCredentials, serviceAccounts, toPgTextArray } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { aiRoutes } from "../../../../../scripts/fixtures/code-platform";
import { asCore } from "../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import "../../../../../scripts/fixtures/authorization-preload";
import "../../../../../packages/ui/test/solid-ssr-preload";
import assistantApi from "./api";
import { chatCodeToolRoutes } from "./chat-code/code-tool-routes";
import { migrateChatCode } from "./chat-code/migrate";

type Ask = (app: { request: typeof aiRoutes.request }, path: string, method?: string, body?: unknown) => Promise<Response>;
const must = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};
const askWith =
  (credential: Record<string, string>): Ask =>
  async (app, path, method = "GET", body) =>
    app.request(path, {
      method,
      headers: {
        ...credential,
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
const approvals = createAiApprovalPreferenceRoutes();
// The pages need the preload above first.
const { router } = await import("./router");

suiteFor(
  "database",
  "nats",
  "valkey",
)("Gustav and service accounts", () => {
  const people: string[] = [];
  const accounts: string[] = [];
  let anna: { id: string; browser: Ask };
  let ben: { id: string; browser: Ask };
  let chat: { id: string; shortId: string; projectId: string };
  /** Only Anna reads this chat. The accounts below even have access to the Project that it is in. */
  const TITLE = "Annas geheimer Umzug";
  const programs = {} as Record<"owner" | "ownerWithLimit" | "own" | "object" | "app" | "organization", Ask>;

  const addPerson = async (name: string) => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${id}::uuid, ${`${name.toLowerCase()}-${id}`}, 'local', 'user', ${name})`;
    people.push(id);
    return { id, browser: askWith({ cookie: `session_token=${await createTestSession(id)}` }) };
  };
  const keyOf = async (account: ServiceAccount, scopes: string[] | null = null) => {
    accounts.push(account.id);
    const first = account.resourceType === "cloud.app" ? ["read"] : null;
    const { token } = must(
      await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Test key", scopes: first })),
    );
    await sql`UPDATE auth.service_account_credentials SET scopes = ${scopes === null ? null : toPgTextArray(scopes)}::text[]
      WHERE service_account_id = ${account.id}::uuid`;
    return askWith({ authorization: `Bearer ${token}` });
  };
  const share = async (projectId: string, account: ServiceAccount) => {
    const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
      VALUES (${account.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO ai.project_access (project_id, access_id, short_id) VALUES (${projectId}::uuid, ${entry!.id}::uuid, ${testShortId()})`;
  };
  /** An account of a person with rights of its own never manages, and its access rests on that of the person. */
  const shareWithOwn = async (projectId: string, account: ServiceAccount) => {
    const rows = await sql<{ id: string }[]>`SELECT access_id AS id FROM ai.project_access WHERE project_id = ${projectId}::uuid`;
    const { id } = must(
      await createAccess({
        principal: { type: "service_account", serviceAccountId: account.id },
        permission: "write",
        resourceAccess: { own: rows.map((row) => row.id), inherited: null },
        requestedBy: { type: "user", userId: anna.id },
      }),
    );
    await sql`INSERT INTO ai.project_access (project_id, access_id, short_id) VALUES (${projectId}::uuid, ${id}::uuid, ${testShortId()})`;
  };

  beforeAll(async () => {
    await migrateChatCode();
    anna = await addPerson("Anna");
    ben = await addPerson("Ben");
    expect((await anna.browser(aiProjectsRoutes, "/", "POST", { name: "Umzug" })).status).toBeLessThan(300);
    const [row] = await sql<{ id: string }[]>`SELECT p.id FROM ai.projects p JOIN ai.project_access pa ON pa.project_id = p.id
      JOIN auth.access a ON a.id = pa.access_id WHERE a.user_id = ${anna.id}::uuid`;
    const created = await aiConversations.createConversation({ ownerUserId: anna.id, title: TITLE, projectId: row!.id });
    chat = { id: created.id, shortId: created.shortId, projectId: row!.id };
    const suffix = crypto.randomUUID().slice(0, 8);
    const owner = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: anna.id })));
    const limited = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Reader", delegatedUserId: anna.id })));
    const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Backup", userId: anna.id })));
    const object = must(
      await serviceAccounts.createResourceBound({ name: "Board", appId: "spaces", resourceType: "space", resourceId: crypto.randomUUID() }),
    );
    const app = must(
      await serviceAccounts.createResourceBound({ name: "Shop", appId: "shop", resourceType: "cloud.app", resourceId: `shop-${suffix}` }),
    );
    const organization = must(await serviceAccounts.createStandalone({ name: `Nightly ${suffix}`, kind: "agent" }));
    programs.owner = await keyOf(owner);
    programs.ownerWithLimit = await keyOf(limited, ["read"]);
    programs.own = await keyOf(own);
    programs.object = await keyOf(object);
    programs.app = await keyOf(app);
    programs.organization = await keyOf(organization);
    await shareWithOwn(chat.projectId, own);
    for (const account of [object, app, organization]) await share(chat.projectId, account);
  });
  afterAll(async () => {
    if (chat) await aiProjects.admin.delete(chat.projectId);
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  const json = async (response: Response) => {
    expect(response.status).toBeLessThan(300);
    return response.json();
  };

  describe("settings belong to the person", () => {
    test("what Anna sets in the browser applies in her program, and the other way round", async () => {
      await json(await anna.browser(aiRoutes, "/prefs", "PUT", { about: { role: "Runs the move" } }));
      expect(await json(await programs.owner(aiRoutes, "/prefs"))).toMatchObject({ about: { role: "Runs the move" } });
      await json(await programs.owner(aiRoutes, "/prefs", "PUT", { suggestNextMessage: false }));
      expect(await json(await anna.browser(aiRoutes, "/prefs"))).toMatchObject({
        about: { role: "Runs the move" },
        suggestNextMessage: false,
      });
      expect(await json(await ben.browser(aiRoutes, "/prefs"))).not.toMatchObject({ about: { role: "Runs the move" } });
    });

    test("so do memories", async () => {
      const memory = await aiMemories.create({ userId: anna.id, kind: "fact", content: "Moves in March." });
      for (const ask of [anna.browser, programs.owner])
        expect(await json(await ask(aiRoutes, "/memories"))).toMatchObject([{ content: "Moves in March." }]);
      expect(await json(await ben.browser(aiRoutes, "/memories"))).toEqual([]);
      const [listed] = (await json(await programs.owner(aiRoutes, "/memories"))) as { id: string }[];
      expect((await ben.browser(aiRoutes, `/memories/${listed!.id}`, "DELETE")).status).toBe(404);
      await json(await programs.owner(aiRoutes, `/memories/${listed!.id}`, "DELETE"));
      expect(memory.content).toBe("Moves in March.");
      expect(await json(await anna.browser(aiRoutes, "/memories"))).toEqual([]);
    });

    test("and what Anna let Gustav remember", async () => {
      await sql`INSERT INTO ai.tool_approval_preferences (actor_user_id, tool_name, approval_scope)
        VALUES (${anna.id}::uuid, 'web_fetch', 'web_fetch')`;
      for (const ask of [anna.browser, programs.owner])
        expect(await json(await ask(approvals, "/"))).toMatchObject({ approvals: [{ toolName: "web_fetch" }] });
      expect(await json(await ben.browser(approvals, "/"))).toEqual({ approvals: [] });
    });

    test("a sign-in that may only read changes none of them", async () => {
      await json(await programs.ownerWithLimit(aiRoutes, "/prefs"));
      expect((await programs.ownerWithLimit(aiRoutes, "/prefs", "PUT", { suggestNextMessage: true })).status).toBe(403);
      expect((await programs.ownerWithLimit(aiRoutes, "/memories", "POST", { kind: "fact", content: "No" })).status).toBe(403);
      expect((await programs.ownerWithLimit(aiRoutes, `/conversations/${chat.shortId}/archive`, "POST")).status).toBe(403);
    });
  });

  /** Everything of one chat, by its short ID and by its UUID. */
  const chatPaths = () =>
    [chat.shortId, chat.id].flatMap((id) => [
      [aiRoutes, "GET", `/conversations/${id}`],
      [aiRoutes, "GET", `/conversations/${id}/messages`],
      [aiRoutes, "GET", `/conversations/${id}/queue`],
      [aiRoutes, "GET", `/conversations/${id}/files`],
      [aiRoutes, "GET", `/conversations/${id}/timeline`],
      [aiRoutes, "POST", `/conversations/${id}/archive`],
      [assistantApi, "GET", `/workspace/conversations/${id}/context`],
      [assistantApi, "GET", `/workspace/conversations/${id}/preview`],
      [assistantApi, "GET", `/workspace/conversations/${id}/sources`],
      [assistantApi, "GET", `/workspace/conversations/${id}/tabs`],
    ]) as [typeof aiRoutes, string, string][];

  describe("a chat with Gustav needs its person", () => {
    test("Anna opens her chat in the browser and in a program with all her rights", async () => {
      for (const ask of [anna.browser, programs.owner]) {
        expect(await (await ask(aiRoutes, `/conversations/${chat.shortId}`)).text()).toContain(TITLE);
        expect(await (await ask(aiRoutes, "/conversations/page")).text()).toContain(TITLE);
        expect((await ask(assistantApi, `/workspace/conversations/${chat.shortId}/context`)).status).toBe(200);
      }
    });

    test.each<Exclude<keyof typeof programs, "owner" | "ownerWithLimit">>(["own", "object", "app", "organization"])(
      "an account without the rights of a person gets a clear refusal: %s",
      async (sort) => {
        const ask = programs[sort];
        for (const path of ["/prefs", "/memories"]) expect((await ask(aiRoutes, path)).status).toBe(403);
        expect((await ask(assistantApi, "/workspace/sidebar")).status).toBe(403);
        for (const [app, method, path] of chatPaths()) {
          const response = await ask(app, path, method);
          expect([403, 404]).toContain(response.status);
          const text = await response.text();
          expect(text).not.toContain(TITLE);
          // The answer is the same for a chat that does not exist, so it does not tell that this one does.
          const missing = await ask(app, path.replace(chat.shortId, "Zzzzz9").replace(chat.id, crypto.randomUUID()), method);
          expect({ status: missing.status, text: await missing.text() }).toEqual({ status: response.status, text });
        }
        const created = await ask(aiRoutes, "/conversations", "POST", {});
        expect(created.status).toBe(403);
        const page = await ask(router as unknown as typeof aiRoutes, "/app/assistant");
        expect(page.status).toBe(403);
        expect(await page.text()).not.toContain(TITLE);
      },
    );

    test("a Code tool of a chat runs for Anna in the browser only, not in a program with all her rights", async () => {
      // The signature of a tool call has tests of its own. Here the normal sign-in takes its place, and the access to the chat counts.
      const invocation = chatCodeToolRoutes.routes.filter((route) => route.path === "/code_files")[1];
      if (!invocation) throw new Error("The tool has no check of its signature");
      const signed = spyOn(invocation, "handler").mockImplementation(auth.requireRole("*"));
      try {
        const tools = new Hono<AuthContext>().route("/", chatCodeToolRoutes);
        const files = { conversationId: chat.id, input: { scope: "chat", id: chat.id } };
        expect(await json(await anna.browser(tools, "/code_files", "POST", files))).toMatchObject({ ok: true });
        const refused = await programs.owner(tools, "/code_files", "POST", files);
        expect(refused.status).toBe(403);
        expect(await refused.json()).toEqual({ ok: false, error: { code: "ACCESS_DENIED", message: "Conversation access denied." } });
        for (const ask of [programs.ownerWithLimit, programs.own, ben.browser])
          expect((await ask(tools, "/code_files", "POST", files)).status).toBe(403);
      } finally {
        signed.mockRestore();
      }
      const view = { view: "table", title: "Rows", columns: [{ id: "n", type: "number" }], rows: [{ n: 42 }] };
      const stored = { conversationId: chat.id, turnId: "Turn23", runId: "call", index: 0, view };
      const notStored = await programs.owner(assistantApi, "/chat-code/runtime/views", "POST", stored);
      expect(notStored.status).toBe(403);
      expect(await notStored.json()).toMatchObject({ code: "ACCESS_DENIED" });
    });

    test("a secret that Gustav asks for in the chat needs the rights of its person", async () => {
      const call = {
        conversationId: chat.id,
        turnId: "Turn23",
        callId: "call",
        clientId: crypto.randomUUID(),
        input: { operation: "secret", name: "crm", origin: "https://crm.example.com" },
      };
      for (const [path, body] of [
        ["/chat-code/runtime/claim", call],
        ["/chat-code/runtime/complete", { ...call, result: { configured: true, name: "crm" } }],
      ] as const) {
        const status = async (ask: Ask) => (await ask(assistantApi, path, "POST", body)).status;
        // No answer runs in this chat, so whoever may open it learns only that nothing waits.
        expect(await status(anna.browser)).toBe(409);
        expect(await status(programs.owner)).toBe(409);
        expect(await status(programs.own)).toBe(403);
        expect(await status(ben.browser)).toBe(404);
      }
    });

    test("neither the ID of the chat nor access to its Project opens it for somebody else", async () => {
      const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
        VALUES (${ben.id}::uuid, 'admin') RETURNING id`;
      await sql`INSERT INTO ai.project_access (project_id, access_id, short_id) VALUES (${chat.projectId}::uuid, ${entry!.id}::uuid, ${testShortId()})`;
      for (const [app, method, path] of chatPaths()) {
        const response = await ben.browser(app, path, method);
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain(TITLE);
      }
      const list = await ben.browser(aiRoutes, "/conversations/page");
      expect(list.status).toBe(200);
      expect(await list.text()).not.toContain(TITLE);
    });

    test("an OAuth sign-in as an own account is refused, too", async () => {
      const account = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Connected", userId: anna.id })));
      accounts.push(account.id);
      const verify = spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({
        kind: "service_account",
        payload: {},
        serviceAccount: account,
        oauthClientId: "test-client",
        delegatedUser: null,
        scopes: ["read", "write"],
      });
      try {
        const ask = askWith({ authorization: "Bearer oauth-own" });
        expect((await ask(aiRoutes, "/prefs")).status).toBe(403);
        expect((await ask(aiRoutes, `/conversations/${chat.shortId}`)).status).toBeGreaterThanOrEqual(403);
        expect((await ask(assistantApi, `/workspace/conversations/${chat.shortId}/context`)).status).toBe(403);
      } finally {
        verify.mockRestore();
      }
    });
  });
});
