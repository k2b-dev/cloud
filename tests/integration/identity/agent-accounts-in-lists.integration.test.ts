// Where people see service accounts, the account of a personal agent is no API key and nothing to share with. One person has
// three agents, one of them deleted, and one API key as the proof that each list works.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { z } from "zod";
import { deletePersonalAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import { createAdminIdentityRoutes } from "../../../packages/cloud/src/api/admin-identity";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess } from "../../../packages/cloud/src/server";
import { accountsAppService } from "../../../packages/cloud/src/services";
import { directoryShares } from "../../../packages/cloud/src/services/accounts/directory-shares";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestBrowserSignIn, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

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
  let anna = "";
  let administrator = "";
  let organization = "";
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
    const shared = await createAccess({ principal: { type: "service_account", serviceAccountId: accounts.gustav }, permission: "read" });
    expect(shared).toMatchObject({ error: { status: 400, message: expect.stringContaining("share with the person instead") } });
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
  });
});
