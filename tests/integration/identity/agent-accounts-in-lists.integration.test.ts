// Where people see service accounts, the account of a personal agent is no API key and nothing to share with. One person has
// three agents, one of them deleted, and one API key as the proof that each list works.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { z } from "zod";
import { conversationPermissions } from "../../../apps/cloud/services/chat/src/service/access";
import { mentions } from "../../../apps/cloud/services/chat/src/service/mentions";
import { listOfferedAssignees } from "../../../apps/cloud/services/mail/src/service/collaborators";
import { listServiceAccountsWithAccess } from "../../../apps/cloud/services/spaces/src/service/items";
import { deletePersonalAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import { createAdminAiQuotaRoutes } from "../../../packages/cloud/src/api/admin-ai-quotas";
import { createAdminAiUsageRoutes } from "../../../packages/cloud/src/api/admin-ai-usage";
import { createAdminIdentityRoutes } from "../../../packages/cloud/src/api/admin-identity";
import me from "../../../packages/cloud/src/api/me";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess } from "../../../packages/cloud/src/server";
import { accountsAppService } from "../../../packages/cloud/src/services";
import { directoryShares } from "../../../packages/cloud/src/services/accounts/directory-shares";
import { audit } from "../../../packages/cloud/src/services/audit";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestBrowserSignIn, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../scripts/fixtures/test-short-id";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_account_lists");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Routes = { request: (path: string, init: RequestInit) => Response | Promise<Response> };

suiteFor(
  "database",
  "valkey",
  "nats",
)("the accounts of three agents of one person, one of them deleted", () => {
  const agents = prepareAgents();
  const admin = createAdminIdentityRoutes();
  const directory = createAccountsEntitiesRoutes();
  const quotas = createAdminAiQuotaRoutes();
  let anna = "";
  let administrator = "";
  let organization = "";
  let keyAccount = "";
  let accounts: { gustav: string; helper: string; former: string };
  const everyAccount = () => Object.entries(accounts);

  const userOf = async (id: string) => {
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("Missing person");
    return user;
  };
  const ask = async (userId: string, routes: Routes, path: string, method = "GET", body?: unknown) => {
    const answer = await routes.request(path, {
      method,
      headers: {
        cookie: `session_token=${await createTestSession(userId)}`,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-forwarded-for": uniqueCallerAddress(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: answer.status, body: await answer.json() };
  };
  /** Which of the three appear anywhere in an answer. */
  const agentsIn = (answer: unknown) => {
    const text = JSON.stringify(answer);
    return everyAccount().flatMap(([name, id]) => (text.includes(id) ? [name] : []));
  };

  beforeAll(async () => {
    anna = await agents.addPerson("Anna Berger");
    administrator = await agents.addPerson("Bert Muster");
    await sql`UPDATE auth.users SET admin = true WHERE id = ${administrator}::uuid`;
    const [gustav, helper, former] = [
      await agents.addPersonal(anna, { name: "Agent Gustav" }),
      await agents.addPersonal(anna, { name: "Agent Helper" }),
      await agents.addPersonal(anna, { name: "Agent Former" }),
    ];
    accounts = { gustav: gustav.accountId, helper: helper.accountId, former: former.accountId };
    const deleted = await deletePersonalAgent({ userId: anna, shortId: former.shortId });
    if (!deleted.ok) throw new Error(deleted.error.message);
    const key = await serviceAccountCredentials.createUserApiToken({
      user: await userOf(anna),
      browserSignIn: await createTestBrowserSignIn(anna),
      name: "Agent of the laptop",
      expiresAt: null,
    });
    if (!key.ok) throw new Error(key.error.message);
    keyAccount = key.data.credential.serviceAccountId;
    const created = await serviceAccounts.createStandalone({ name: "Agent of the organization", kind: "agent" });
    if (!created.ok) throw new Error(created.error.message);
    organization = created.data.id;
  });
  afterAll(async () => {
    await serviceAccounts.delete({ id: organization });
    await agents.cleanUp();
  });

  test("the person's own keys and every list of keys show the key and no agent", async () => {
    const own = await serviceAccountCredentials.listForDelegatedUser({ userId: anna });
    expect(own.map(({ name }) => name)).toEqual(["Agent of the laptop"]);
    for (const filter of [
      {},
      { owner: "person" as const, ownAccountsOfPeople: "include" as const },
      { userId: anna, ownAccountsOfPeople: "include" as const },
      { search: "Agent", ownAccountsOfPeople: "include" as const },
    ]) {
      const page = await serviceAccountCredentials.listOverview({ filter });
      expect(page.items.map(({ name }) => name)).toContain("Agent of the laptop");
      expect(agentsIn(page)).toEqual([]);
    }
  });

  test("the person finds none among their own service accounts, and no route there changes or deletes one", async () => {
    const list = () => ask(anna, me, "/service-accounts");
    expect(await list()).toMatchObject({ status: 200, body: { items: [{ id: keyAccount }], pagination: { total: 1 } } });
    const stored = () =>
      sql`SELECT id, name, status, avatar_hash FROM auth.service_accounts WHERE managed_for_type = 'core.agent' ORDER BY id`.values();
    const before = await stored();
    for (const [name, id] of everyAccount())
      for (const [method, path, body] of [
        ["PATCH", "", { name: "Taken" }],
        ["GET", "/avatar"],
        ["DELETE", "/avatar"],
        ["POST", "/keys", {}],
        ["DELETE", ""],
      ] as const)
        expect(await ask(anna, me, `/service-accounts/${id}${path}`, method, body), `${method} ${path} ${name}`).toMatchObject({
          status: 404,
          body: { code: "NOT_FOUND" },
        });
    expect(await stored()).toEqual(before);
  });

  test("nobody finds one in the directory, which is also the search of the access dialogs", async () => {
    for (const userId of [anna, administrator]) {
      const found = await ask(userId, directory, "/entities?search=Agent&per_page=100");
      expect(found.status).toBe(200);
      expect(JSON.stringify(found.body)).toContain(organization);
      expect(agentsIn(found.body)).toEqual([]);
      for (const query of [
        "kinds=service_account&per_page=100",
        "service_account_kinds=user_delegated,standalone,agent,code&per_page=100",
        `service_account_ids=${Object.values(accounts).join(",")}`,
      ]) {
        const answer = await ask(userId, directory, `/entities?${query}`);
        expect(answer.status, query).toBe(200);
        expect(agentsIn(answer.body), query).toEqual([]);
      }
    }
  });

  test("the costs and limits of AI find the person called Gustav, but neither their agent nor a deleted one", async () => {
    const gustav = await agents.addPerson("Gustav Berger");
    await agents.addPersonal(gustav, { name: "Gustav" });
    const former = await agents.addPersonal(gustav, { name: "Gustav" });
    const deleted = await deletePersonalAgent({ userId: gustav, shortId: former.shortId });
    if (!deleted.ok) throw new Error(deleted.error.message);
    const List = z.object({ total: z.number(), items: z.array(z.object({ type: z.string(), id: z.string() })) });
    for (const path of ["/users", "/report"]) {
      const find = async (search: string) => {
        const { status, body } = await ask(administrator, quotas, `${path}?search=${search}`);
        expect(status, `${path} ${search}`).toBe(200);
        return List.parse(body);
      };
      expect(await find("gustav"), path).toEqual({ total: 1, items: [{ type: "user", id: gustav }] });
      for (const [, id] of everyAccount()) expect(await find(id), path).toEqual({ total: 0, items: [] });
      // The account of a personal key and one of the organization are found as before.
      const others = await find("Agent");
      expect(others.total, path).toBe(2);
      expect(others.items.map(({ id }) => id).sort(), path).toEqual([keyAccount, organization].sort());
    }
  });

  test("the lists of who used AI show the person and no agent", async () => {
    const call = (userId: string | null, accountId: string | null) =>
      sql`INSERT INTO ai.inference_calls (id, user_id, service_account_id, model_profile_id, kind, task, provider_model, lease_expires_at)
        VALUES (${crypto.randomUUID()}::uuid, ${userId}::uuid, ${accountId}::uuid, 'example', 'chat', 'chat', 'example', now())`;
    await call(anna, null);
    await call(null, organization);
    for (const path of ["/users", "/report"]) {
      const { body } = await ask(administrator, quotas, path);
      expect(body, path).toMatchObject({ total: 2 });
      expect(JSON.stringify(body), path).toContain(anna);
      expect(agentsIn(body), path).toEqual([]);
    }
    const facets = await ask(administrator, createAdminAiUsageRoutes(), "/facets?field=userId&search=Agent%20of");
    expect(facets).toMatchObject({ status: 200, body: { items: [{ id: organization }] } });
    await sql`DELETE FROM ai.inference_calls WHERE user_id = ${anna}::uuid OR service_account_id = ${organization}::uuid`;
  });

  test("the lists of the administration and of a group show the account of the organization and no agent", async () => {
    const actor = { userId: administrator, uid: "example", provider: "local" as const, roles: ["admin" as const, "user" as const] };
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, source, name, label, synced_at)
      VALUES ('local:example-list', 'core', 'example-list', 'Example', now()) RETURNING id`;
    const added = await accountsAppService.group.member.add({ actor, id: group!.id, provider: "local", serviceAccountId: organization });
    expect(added.ok).toBe(true);
    const lists = {
      accounts: await accountsAppService.account.directory({ actor, search: "Agent" }),
      people: await accountsAppService.people.list({ actor, query: { search: "Agent" } }),
      members: await accountsAppService.group.member.list({ id: group!.id }),
    };
    for (const [name, list] of Object.entries(lists)) {
      expect(JSON.stringify(list), name).toContain(organization);
      expect(agentsIn(list), name).toEqual([]);
    }
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
  });

  test("Spaces, Mail and Chat offer the account of the organization and no agent", async () => {
    const grant = async (id: string) => {
      const access = await createAccess({ principal: { type: "service_account", serviceAccountId: id }, permission: "write" });
      if (!access.ok) throw new Error(access.error.message);
      return access.data.id;
    };
    const place = async (row: Promise<{ id: string }[]>) => (await row)[0]!.id;
    const space = await place(sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${testShortId()}, 'Example') RETURNING id`);
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space}::uuid, ${await grant(organization)}::uuid)`;
    const mailbox = await place(sql`INSERT INTO mail.mailboxes (short_id, name) VALUES (${testShortId()}, 'Example') RETURNING id`);
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailbox}::uuid, ${await grant(organization)}::uuid)`;

    const shortId = testShortId();
    const chat = await place(sql`INSERT INTO chat.conversations (short_id, created_by_type, created_by_id)
      VALUES (${shortId}, 'user', ${anna}::uuid) RETURNING id`);
    const own = await createAccess({ principal: { type: "user", userId: anna }, permission: "admin" });
    if (!own.ok) throw new Error(own.error.message);
    for (const accessId of [own.data.id, await grant(organization)])
      await sql`INSERT INTO chat.conversation_access (conversation_id, access_id, role, added_by_type, added_by_id)
        VALUES (${chat}::uuid, ${accessId}::uuid, 'member', 'user', ${anna}::uuid)`;
    // Whoever wrote something in a chat can be mentioned there, so the agent writes something.
    await sql`INSERT INTO chat.messages (short_id, conversation_id, seq, rev, kind, author_type, author_id, author_name, client_id, body_md)
      VALUES (${testShortId(10)}, ${chat}::uuid, 1, 1, 'text', 'service_account', ${accounts.gustav}::uuid, 'Agent Gustav', 'example', 'Hello')`;
    const reader = {
      actor: { kind: "user" as const, user: await userOf(anna) },
      accessSubject: { type: "user" as const, userId: anna },
    };
    const context = { ...reader, authority: { ...reader, credentialKind: "session" as const, scopes: [] }, conversationId: shortId };

    const lists = {
      spaces: await listServiceAccountsWithAccess({ spaceId: space, search: "Agent" }),
      mail: await listOfferedAssignees({ mailboxId: mailbox, viewer: { kind: "user", id: anna }, search: "Agent" }),
      chat: await mentions.candidates({ ...context, permissions: conversationPermissions(context), query: { q: "Agent" } }),
    };
    for (const [name, list] of Object.entries(lists)) {
      expect(JSON.stringify(list), name).toContain(organization);
      expect(agentsIn(list), name).toEqual([]);
    }
  });

  test("only the search of the audit log finds one by its name, because the log shows the name anyway", async () => {
    const action = `test.agent.${crypto.randomUUID().slice(0, 8)}`;
    await sql`INSERT INTO audit.events (action, outcome, actor_user_id, actor_uid, actor_account_kind, actor_account_id)
      VALUES (${action}, 'allowed', ${anna}::uuid, 'anna', 'service_account', ${accounts.former}::uuid)`;
    const found = await audit.list({ filter: { search: "Agent Former" } });
    expect(found.items.map((event) => event.action)).toContain(action);
  });

  test("an administrator reads one as an account that Core keeps for the agent of this person", async () => {
    const list = await ask(administrator, admin, "/service-accounts?search=Agent");
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain(organization);
    expect(agentsIn(list.body)).toEqual([]);
    for (const [name, id] of everyAccount()) {
      const { status, body } = await ask(administrator, admin, `/service-accounts/${id}`);
      expect(status).toBe(200);
      expect(body).toMatchObject({
        id,
        status: name === "former" ? "disabled" : "active",
        owner: { kind: "person" },
        managedBy: { appId: "core", for: { type: "core.agent" } },
      });
      expect(JSON.stringify(body)).toContain("Anna Berger");
      const keys = await ask(administrator, admin, `/service-accounts/${id}/api-keys`);
      expect(keys).toMatchObject({ status: 200, body: { items: [], total: 0 } });
    }
  });

  test("an administrator can stop an agent and let it go on, but a deleted one stays disabled", async () => {
    const set = (id: string, status: string) => ask(administrator, admin, `/service-accounts/${id}`, "PATCH", { status });
    for (const status of ["disabled", "active"])
      expect(await set(accounts.helper, status)).toMatchObject({ status: 200, body: { status } });
    expect(await set(accounts.former, "active")).toMatchObject({
      status: 409,
      body: { code: "SERVICE_ACCOUNT_AGENT_ENDED", message: "The agent of this account was deleted, so the account stays disabled." },
    });
    expect((await serviceAccounts.get({ id: accounts.former }))?.status).toBe("disabled");
  });

  test("none gets a key", async () => {
    for (const [name, id] of everyAccount()) {
      const { status, body } = await ask(administrator, admin, `/service-accounts/${id}/api-keys`, "POST", {
        name: "Example",
        expiresAt: null,
      });
      expect([400, 403, 404, 409], `${name} ${JSON.stringify(body)}`).toContain(status);
      const direct = await serviceAccountCredentials.createApiToken({ serviceAccountId: id, name: "Example", scopes: null });
      expect(direct.ok, name).toBe(false);
    }
    expect(
      await sql`SELECT 1 FROM auth.service_account_credentials
        WHERE service_account_id IN (SELECT id FROM auth.service_accounts WHERE managed_for_type = 'core.agent')`,
    ).toHaveLength(0);
  });

  test("none can be shared with, put into a group or made its manager, and the answer is a sentence", async () => {
    const answer = z.object({
      ok: z.literal(false),
      error: z.object({ status: z.number().min(400).max(499), message: z.string().min(10) }),
    });
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, source, name, label, synced_at)
      VALUES ('local:example-group', 'core', 'example-group', 'Example', now()) RETURNING id`;
    const actor = { userId: administrator, uid: "example", provider: "local" as const, roles: ["admin" as const, "user" as const] };
    const change = { actor, id: group!.id, provider: "local" as const };
    for (const [name, id] of everyAccount()) {
      for (const permission of ["read", "write", "admin"] as const)
        answer.parse(await createAccess({ principal: { type: "service_account", serviceAccountId: id }, permission }), {
          error: () => name,
        });
      answer.parse(await accountsAppService.group.member.add({ ...change, serviceAccountId: id }));
      answer.parse(await accountsAppService.group.manager.add({ ...change, serviceAccountId: id }));
      answer.parse(
        await directoryShares.grant({
          actor: await userOf(administrator),
          recipientId: organization,
          principal: { type: "service_account", serviceAccountId: id },
        }),
      );
    }
    // The person of the agent hears that it needs no share. Everybody else gets the answer for an account that does not exist.
    for (const [userId, code] of [
      [anna, "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON"],
      [administrator, "ACCOUNT_NOT_AVAILABLE"],
    ] as const)
      expect(
        await createAccess({
          principal: { type: "service_account", serviceAccountId: accounts.gustav },
          permission: "read",
          resourceAccess: { own: [], inherited: null },
          requestedBy: { type: "user", userId },
        }),
      ).toMatchObject({ ok: false, error: { code, status: 403 } });
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
  });
});
