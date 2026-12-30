import { afterAll, afterEach, beforeAll, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../../_internal/process-identity";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { createAccess } from "../../server/services/access";
import { resolveHistoryActors } from "../../server/services/history-actors";
import * as localUsers from "../../services/providers/local/users";
import { serviceAccounts } from "../../services/service-accounts";
import { agentAccess } from "./agent-access";
import { prepareAgents } from "./agents.test-fixture";
import { asAccount, inBrowser } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import { createJob } from "./jobs";
import { prepareJobs } from "./jobs.test-fixture";
import { AGENT_KINDS, type AgentKind } from "./kinds";
import { createPersonalAgent, deletePersonalAgent } from "./personal-agents";
import { createSharedAgent, deleteSharedAgent, renameAgent, type SharedAgentKind } from "./shared-agents";

type Answer = { ok: true } | { ok: false; error: { status: number; code: string } };
const said = (result: Answer) => (result.ok ? "ok" : `${result.error.status} ${result.error.code}`);
const answerOf = (run: Promise<unknown>) =>
  run.then(
    () => "accepted",
    (error: { errno?: string; constraint?: string; message: string }) => `${error.errno} ${error.constraint ?? error.message}`,
  );
const SHARED = (Object.keys(AGENT_KINDS) as AgentKind[]).filter((kind): kind is SharedAgentKind => !AGENT_KINDS[kind].owned);

databaseSuite()("a shared agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let core: Mock<typeof connectionState.connections>;
  const agents = prepareAgents();
  const jobs = prepareJobs(agents);
  const made: string[] = [];
  beforeAll(async () => {
    database = await useMigratedDatabase("shared_agents");
  });
  beforeEach(() => {
    core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
  });
  afterEach(async () => {
    core.mockRestore();
    for (const id of made.splice(0)) await sql`DELETE FROM ai.agents WHERE id = ${id}::uuid`;
    await jobs.cleanUp();
  });
  afterAll(async () => {
    await database?.drop();
  });

  const create = async (userId: string, kind: SharedAgentKind = "team", name = "Example team", createShortId?: () => string) => {
    const created = await createSharedAgent({ userId, kind, name }, createShortId ? { createShortId } : {});
    if (!created.ok) throw new Error(created.error.message);
    made.push(created.data.id);
    return created.data;
  };
  const removePerson = async (id: string) => {
    const removed = await localUsers.remove({ id, actor: { userId: crypto.randomUUID(), uid: "example-admin" } });
    return removed.ok ? "ok" : `${removed.status} ${removed.error}`;
  };
  const accountNameOf = async (agent: Agent) =>
    (await sql<{ name: string }[]>`SELECT name FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`)[0]?.name;
  const countOf = async (table: string) => (await sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0].n as number;
  const counts = async () => ({
    agents: await countOf("ai.agents"),
    accounts: await countOf("auth.service_accounts"),
    links: await countOf("ai.agent_access"),
    entries: await countOf("auth.access"),
  });
  /** Every table of the database with a row in which one of these values stands anywhere. */
  const tablesWith = async (values: readonly string[]) => {
    const tables = await sql<{ name: string }[]>`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`;
    const found: string[] = [];
    for (const { name } of tables) {
      const [row] = await sql.unsafe(
        `SELECT EXISTS (SELECT 1 FROM ${name} AS held WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS wanted WHERE held::text LIKE '%' || wanted || '%')) AS yes`,
        [`{${values.join(",")}}`],
      );
      if (row.yes) found.push(name);
    }
    return found;
  };

  test("the agent, its account and the first person with Manage come together", async () => {
    const anna = await agents.addPerson();
    for (const kind of SHARED) {
      const agent = await create(anna, kind, "  Example team  ");
      expect(agent).toMatchObject({
        name: "Example team",
        ownerUserId: null,
        isDefault: false,
        privateChats: AGENT_KINDS[kind].privateChats,
        revision: 1,
      });
      const [account] = await sql`SELECT name, kind, status, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access,
        managed_by_app, managed_for_type, managed_for_id, created_by FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`;
      expect({ ...account }).toEqual({
        name: "Example team",
        kind: "resource_bound",
        status: "active",
        app_id: "core",
        resource_type: "agent",
        resource_id: agent.shortId,
        owned_by_type: "core.agent",
        owned_by_id: agent.shortId,
        account_access: "own",
        managed_by_app: "core",
        managed_for_type: "core.agent",
        managed_for_id: agent.shortId,
        created_by: anna,
      });
      expect(await agentAccess(await inBrowser(anna), agent.id)).toEqual({ level: "manage", reason: null });
      // No key, no grant, no group: the account stands at its agent and nowhere else. Messages about it are on their way.
      expect((await tablesWith([agent.accountId])).filter((table) => table !== "events.outbox")).toEqual([
        "ai.agents",
        "auth.service_accounts",
      ]);
    }
  });

  test("if one of the three fails, nothing of it is there", async () => {
    const anna = await agents.addPerson();
    const before = await counts();
    for (const name of ["", "  ", "x".repeat(121)])
      expect(said(await createSharedAgent({ userId: anna, kind: "team", name }))).toBe("400 BAD_INPUT");
    expect(said(await createSharedAgent({ userId: crypto.randomUUID(), kind: "team", name: "Example" }))).toBe("404 NOT_FOUND");
    for (const table of ["ai.agents", "ai.agent_access", "auth.access"]) {
      await sql
        .unsafe(`CREATE FUNCTION public.example_failure() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'example failure'; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER example_failure BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION public.example_failure()`)
        .simple();
      try {
        await expect(createSharedAgent({ userId: anna, kind: "team", name: "Example" })).rejects.toThrow("example failure");
      } finally {
        await sql.unsafe(`DROP FUNCTION public.example_failure() CASCADE`).simple();
      }
    }
    expect(await counts()).toEqual(before);
  });

  test("the id of an agent that is gone is drawn again, and nobody creates an account there", async () => {
    const anna = await agents.addPerson();
    const [gone, taken] = [await create(anna), await create(anna)];
    expect(said(await deleteSharedAgent({ shortId: gone.shortId }, { authority: await inBrowser(anna) }))).toBe("ok");
    const ids = [gone.shortId, taken.shortId, "free-example"];
    expect((await create(anna, "team", "Again", () => ids.shift()!)).shortId).toBe("free-example");
    expect(
      await answerOf(
        sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access)
          VALUES ('Example', 'resource_bound', 'core', 'agent', ${gone.shortId}, 'core.agent', ${gone.shortId}, 'own')`.execute(),
      ),
    ).toContain("service_account_object_ended");
  });

  test("only Core creates, renames and deletes shared agents", async () => {
    const anna = await agents.addPerson();
    const { shortId } = await create(anna);
    const caller = { authority: await inBrowser(anna) };
    const previous = getProcessApplicationId();
    clearProcessApplicationId();
    bindProcessApplicationId("assistant");
    try {
      for (const act of [
        () => createSharedAgent({ userId: anna, kind: "team", name: "Example" }),
        () => renameAgent({ shortId, name: "Example", revision: 1 }, caller),
        () => deleteSharedAgent({ shortId }, caller),
      ])
        await expect((async () => act())()).rejects.toThrow("only in Core");
    } finally {
      clearProcessApplicationId();
      if (previous) bindProcessApplicationId(previous);
    }
  });

  test("a new name reaches the account too, for the agent of a person and for a shared one", async () => {
    const anna = await agents.addPerson();
    const own = await createPersonalAgent({ userId: anna, name: "Example" });
    if (!own.ok) throw new Error(own.error.message);
    const caller = { authority: await inBrowser(anna) };
    for (const agent of [own.data, await create(anna), await create(anna, "private_chats")]) {
      const renamed = await renameAgent({ shortId: agent.shortId, name: " New name ", revision: agent.revision }, caller);
      expect(renamed).toMatchObject({ ok: true, data: { name: "New name", revision: agent.revision + 1 } });
      expect(await accountNameOf(agent)).toBe("New name");
      expect(said(await renameAgent({ shortId: agent.shortId, name: " ", revision: agent.revision + 1 }, caller))).toBe("400 BAD_INPUT");
      expect(await accountNameOf(agent)).toBe("New name");
    }
    const ben = { authority: await inBrowser(await agents.addPerson()) };
    expect(said(await renameAgent({ shortId: own.data.shortId, name: "Taken over", revision: 2 }, ben))).toBe("404 NOT_FOUND");
  });

  test("of two new names at the same moment the second one hears that somebody was faster", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const agent = await agents.addTeam({
      grants: [anna, ben].map((userId) => ({ principal: { type: "user", userId }, level: "admin" })),
    });
    const rename = (name: string, authority: Awaited<ReturnType<typeof inBrowser>>) => () =>
      renameAgent({ shortId: agent.shortId, name, revision: agent.revision }, { authority });
    const [asAnna, asBen] = [await inBrowser(anna), await inBrowser(ben)];
    const answers = await inLockOrder(
      (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
      [rename("First", asAnna), rename("Second", asBen)],
    );
    expect(answers.map(said)).toEqual(["ok", "409 CONFLICT"]);
    expect(await accountNameOf(agent)).toBe("First");
  });

  test("the end of an agent leaves nothing behind, in no table of Cloud", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    for (const kind of SHARED) {
      const agent = await create(anna, kind);
      const grant = async (principal: Parameters<typeof createAccess>[0]["principal"], permission: "read" | "write" | "admin") => {
        const access = await createAccess({ principal, permission }, sql);
        if (!access.ok) throw new Error(access.error.message);
        return access.data.id;
      };
      const entry = await grant({ type: "user", userId: ben }, "read");
      await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry}::uuid, 'ben')`;
      await sql`INSERT INTO ai.agent_rules (agent_id, capability, level, set_by) VALUES (${agent.id}::uuid, 'mail.send', 'ask', ${anna}::uuid)`;
      if (AGENT_KINDS[kind].shareable)
        await sql`INSERT INTO ai.agent_places (agent_id, type, id, title, level) VALUES (${agent.id}::uuid, 'example.object', 'one', 'Example', 'read')`;
      // What the account reaches elsewhere: a grant at an object, one at another agent, and a group.
      const held = [await grant({ type: "service_account", serviceAccountId: agent.accountId }, "write")];
      const other = await create(anna);
      const use = await grant({ type: "service_account", serviceAccountId: agent.accountId }, "read");
      await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${other.id}::uuid, ${use}::uuid, ${`other-${agent.shortId}`})`;
      const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
        VALUES (${`example-${agent.shortId}`}, ${`example-${agent.id}`}, 'local') RETURNING id`;
      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${agent.accountId}::uuid, ${group!.id}::uuid)`;
      const waiting = await jobs.add({ agentId: agent.id, state: "waiting" });
      await jobs.addMessage(waiting);
      await jobs.addTurn(waiting);
      const works = await asAccount(agent.accountId);
      expect(works.accessSubject).toEqual({ type: "service_account", serviceAccountId: agent.accountId });
      const entries = (await sql<{ access_id: string }[]>`SELECT access_id FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid`).map(
        (row) => row.access_id,
      );
      expect(entries).toHaveLength(2);

      expect(said(await deleteSharedAgent({ shortId: agent.shortId }, { authority: await inBrowser(anna) }))).toBe("ok");

      expect(await tablesWith([...entries, ...held, use, waiting.id])).toEqual([]);
      // The name for the histories, the id that nobody gets again, and the messages about the end on their way.
      expect(await tablesWith([agent.id, agent.accountId, agent.shortId])).toEqual([
        "auth.deleted_service_accounts",
        "auth.ended_resources",
        "auth.groups",
        "events.outbox",
      ]);
      // A call that is under way, and the next one.
      await expect(asAccount(agent.accountId)).rejects.toThrow("cannot act");
      expect(await agentAccess(works, other.id)).toEqual({ level: "none", reason: null });
      // A chat that is open in a browser hears it as when access ends.
      expect(
        await sql`SELECT 1 FROM events.outbox WHERE ordering_key = ${`ai.conversation:${waiting.conversationId}`} AND payload->>'a' = 'true'`,
      ).toHaveLength(1);
      const [actor] = await resolveHistoryActors([{ personId: null, account: { kind: "service_account", id: agent.accountId } }]);
      expect(actor).toMatchObject({ person: null, account: { id: agent.accountId, name: "Example team", deleted: true } });
      await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
    }
  });

  test("only a manager in person deletes a shared agent, and the agent of a person ends another way", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const agent = await create(anna);
    expect(said(await deleteSharedAgent({ shortId: agent.shortId }, { authority: await inBrowser(ben) }))).toBe("404 NOT_FOUND");
    expect(said(await deleteSharedAgent({ shortId: "nothing" }, { authority: await inBrowser(anna) }))).toBe("404 NOT_FOUND");
    const own = await createPersonalAgent({ userId: anna, name: "Example" });
    if (!own.ok) throw new Error(own.error.message);
    expect(said(await deleteSharedAgent({ shortId: own.data.shortId }, { authority: await inBrowser(anna) }))).toBe("400 BAD_INPUT");
    const byOwnAgent = { authority: await asAccount(own.data.accountId, anna) };
    expect(said(await deleteSharedAgent({ shortId: agent.shortId }, byOwnAgent))).toBe("403 ONLY_IN_PERSON");
    expect(await sql`SELECT 1 FROM ai.agents WHERE id IN (${agent.id}::uuid, ${own.data.id}::uuid)`).toHaveLength(2);
  });

  test("the function that deletes any service account answers that this one ends with its agent", async () => {
    const anna = await agents.addPerson();
    const agent = await create(anna);
    const deleted = await serviceAccounts.delete({ id: agent.accountId });
    expect(deleted).toMatchObject({ ok: false, error: { code: "SERVICE_ACCOUNT_OF_AGENT", status: 409 } });
    expect(await accountNameOf(agent)).toBe("Example team");
  });

  test("somebody gives the account access while the agent is deleted, in both orders", async () => {
    const anna = await agents.addPerson();
    const caller = { authority: await inBrowser(anna) };
    for (const deletedFirst of [true, false]) {
      const agent = await create(anna);
      const steps = [
        async () => said(await deleteSharedAgent({ shortId: agent.shortId }, caller)),
        () => answerOf(sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${agent.accountId}::uuid, 'write')`.execute()),
      ];
      if (!deletedFirst) steps.reverse();
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid FOR UPDATE`,
        steps,
      );
      expect(answers).toEqual(deletedFirst ? ["ok", expect.stringContaining("23503")] : ["accepted", "ok"]);
      expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${agent.accountId}::uuid`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`).toHaveLength(0);
    }
  });

  test("two managers delete the same agent, and the second one finds none", async () => {
    const anna = await agents.addPerson();
    const agent = await create(anna);
    const caller = { authority: await inBrowser(anna) };
    const remove = () => deleteSharedAgent({ shortId: agent.shortId }, caller);
    const answers = await inLockOrder(
      (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
      [remove, remove],
    );
    expect(answers.map(said)).toEqual(["ok", "404 NOT_FOUND"]);
  });

  test("two agents are deleted at the same moment", async () => {
    const anna = await agents.addPerson();
    const caller = { authority: await inBrowser(anna) };
    const both = [await create(anna), await create(anna)];
    const accounts = `{${both.map((agent) => agent.accountId).join(",")}}`;
    const answers = await inLockOrder(
      (holder) => holder`SELECT 1 FROM auth.service_accounts WHERE id = ANY(${accounts}::uuid[]) FOR UPDATE`,
      both.map(
        ({ shortId }) =>
          () =>
            deleteSharedAgent({ shortId }, caller),
      ),
    );
    expect(answers.map(said)).toEqual(["ok", "ok"]);
  });

  test("the agent, its account and its chats go on when the person who created it is removed", async () => {
    const anna = await agents.addPerson();
    const agent = await create(anna);
    const chat = await jobs.addChat(agent.id);
    const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
      VALUES (${agent.accountId}::uuid, 'write') RETURNING id`;
    expect(await removePerson(anna)).toBe("ok");
    expect(await accountNameOf(agent)).toBe("Example team");
    expect(await sql`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid AND agent_id = ${agent.id}::uuid`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM auth.access WHERE id = ${entry!.id}::uuid`).toHaveLength(1);
    expect((await asAccount(agent.accountId)).accessSubject.type).toBe("service_account");
  });

  // A message holds its chat and then needs the agent, for the job. Whatever ends the agent needs both as well.
  const ends: Record<string, () => Promise<{ agent: Agent; giver: string; end: () => Promise<string> }>> = {
    "deleting a shared agent": async () => {
      const anna = await agents.addPerson();
      const [agent, authority] = [await create(anna), await inBrowser(anna)];
      return { agent, giver: anna, end: async () => said(await deleteSharedAgent({ shortId: agent.shortId }, { authority })) };
    },
    "deleting a personal agent": async () => {
      const anna = await agents.addPerson();
      await agents.addPersonal(anna);
      const agent = await agents.addPersonal(anna);
      return { agent, giver: anna, end: async () => said((await deletePersonalAgent({ userId: anna, shortId: agent.shortId })) as Answer) };
    },
    "removing a person": async () => {
      const anna = await agents.addPerson();
      const agent = await agents.addPersonal(anna);
      return { agent, giver: anna, end: () => removePerson(anna) };
    },
  };
  /** Waits until another session waits for this one. */
  const untilBlocked = async (holder: SQL) => {
    const [self] = await holder<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`;
    const deadline = performance.now() + 5_000;
    while ((await sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`).length === 0) {
      if (performance.now() >= deadline) throw new Error("Nobody waited");
      await Bun.sleep(10);
    }
  };
  for (const [what, prepare] of Object.entries(ends)) {
    /** Takes the chat as a message does, and then creates its job. */
    const message = (chat: string, agent: Agent, giver: string, between: (tx: SQL) => Promise<unknown> = async () => {}) =>
      sql.begin(async (tx) => {
        const [held] = await tx`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid FOR UPDATE`;
        if (!held) return "the chat is gone";
        await between(tx);
        const { created } = await createJob(tx, {
          agentId: agent.id,
          conversationId: chat,
          source: "message",
          sourceId: null,
          key: crypto.randomUUID(),
          givenBy: { kind: "person", id: giver },
          ceiling: null,
          content: [{ type: "text", text: "Example request" }],
          files: [],
        });
        return created ? "sent" : "not sent";
      });

    test(`${what} waits for a message that is on its way`, async () => {
      const { agent, giver, end } = await prepare();
      const chat = await jobs.addChat(agent.id);
      const running: Promise<string>[] = [];
      const sent = await message(chat, agent, giver, async (tx) => {
        running.push(end());
        await untilBlocked(tx);
      });
      expect([sent, await running[0]]).toEqual(["sent", "ok"]);
      expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM ai.agent_jobs WHERE agent_id = ${agent.id}::uuid`).toHaveLength(0);
    });

    test(`a message waits for ${what} and finds no chat`, async () => {
      const { agent, giver, end } = await prepare();
      const chat = await jobs.addChat(agent.id);
      // Holds the agent as a job does, so the end has the chat already and waits in the middle.
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR KEY SHARE`,
        [end, () => message(chat, agent, giver)],
      );
      expect(answers).toEqual(["ok", "the chat is gone"]);
      expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid`).toHaveLength(0);
    });

    test(`a chat that begins while ${what} is under way does not stop it`, async () => {
      const { agent, giver, end } = await prepare();
      const running: Promise<string>[] = [];
      const begun = await sql.begin(async (tx) => {
        const [chat] = await tx<{ id: string }[]>`INSERT INTO ai.conversations (short_id, title, agent_id)
            VALUES (${`late-${agent.shortId}`.slice(0, 20)}, 'Late chat', ${agent.id}::uuid) RETURNING id`;
        running.push(end());
        await untilBlocked(tx);
        await createJob(tx, {
          agentId: agent.id,
          conversationId: chat!.id,
          source: "message",
          sourceId: null,
          key: crypto.randomUUID(),
          givenBy: { kind: "person", id: giver },
          ceiling: null,
          content: [{ type: "text", text: "Example request" }],
          files: [],
        });
        return "begun";
      });
      expect([begun, await running[0]]).toEqual(["begun", "ok"]);
      expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${agent.id}::uuid`).toHaveLength(0);
    });
  }
});
