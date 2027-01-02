import { afterAll, afterEach, beforeAll, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../../_internal/process-identity";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { createAccess } from "../../server/services/access";
import { resolveHistoryActors } from "../../server/services/history-actors";
import { deletePerson } from "../../services/account-lifecycle/delete-person";
import { personServiceAccounts } from "../../services/person-service-accounts";
import * as localUsers from "../../services/providers/local/users";
import { serviceAccounts } from "../../services/service-accounts";
import { loadCurrentUser } from "../../services/session/user";
import { agentAccess } from "./agent-access";
import { grantAgentAccess } from "./agent-grants";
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
  const until = async (condition: () => Promise<boolean>) => {
    const deadline = performance.now() + 5_000;
    while (!(await condition())) {
      if (performance.now() >= deadline) throw new Error("It did not come this far");
      await Bun.sleep(10);
    }
  };
  /** Waits until another session waits for this one. */
  const untilBlocked = async (holder: SQL) => {
    const [self] = await holder<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`;
    await until(async () => (await sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`).length > 0);
  };
  /**
   * Starts each end while `lock` is held, one after the other: each comes to its turn among the ends, where only one waits
   * for the lock and the others for this one. `inLockOrder` cannot do this, because the end of an agent asks again and again.
   */
  const inEndOrder = async (
    lock: (holder: SQL) => Promise<unknown>,
    ends: readonly (() => Promise<string>)[],
    before = async () => {},
  ): Promise<string[]> => {
    const running: Promise<string>[] = [];
    await sql.begin(async (holder) => {
      await lock(holder);
      for (const end of ends) {
        running.push(end());
        await until(async () => {
          const asking = await sql`SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND state = 'active' AND query LIKE ${"SELECT auth.lock_chats_before_end%"}`;
          return asking.length === running.length;
        });
      }
      await before();
    });
    return Promise.all(running);
  };
  /** What a person hears when another transaction got in the way. */
  const BUSY = "409 Access permissions are being updated. Try again.";
  const busyOr = (run: Promise<Answer>) =>
    run.then(said, (error: { status?: number; message: string }) => `${error.status} ${error.message}`);
  const grantTo = async (agent: Agent, principal: Principal, permission: "read" | "admin") => {
    const access = await createAccess({ principal, permission }, sql);
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id)
      VALUES (${agent.id}::uuid, ${access.data.id}::uuid, ${crypto.randomUUID().slice(0, 12)})`;
  };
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

  test("no agent of a person gets the id of an agent that ended after the transaction began", async () => {
    const anna = await agents.addPerson();
    for (const level of ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]) {
      const gone = await create(anna);
      const late = sql.begin(`ISOLATION LEVEL ${level}`, async (tx) => {
        await tx`SELECT 1 FROM ai.agents LIMIT 1`;
        expect(said(await deleteSharedAgent({ shortId: gone.shortId }, { authority: await inBrowser(anna) }))).toBe("ok");
        const [account] = await tx<{ id: string }[]>`INSERT INTO auth.service_accounts
          (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
          VALUES ('Example', ${anna}::uuid, 'owner', 'core', 'core.agent', ${gone.shortId}) RETURNING id`;
        await tx`INSERT INTO ai.agents (short_id, owner_user_id, is_default, account_id, name)
          VALUES (${gone.shortId}, ${anna}::uuid, true, ${account!.id}::uuid, 'Example')`;
      });
      expect(await answerOf(late), level).toBe(
        level === "READ COMMITTED" ? "23514 ai_agents_ended" : "25000 Adding an agent needs a READ COMMITTED transaction",
      );
    }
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
    const remove = async () => said(await deleteSharedAgent({ shortId: agent.shortId }, caller));
    const answers = await inEndOrder((holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`, [remove, remove]);
    expect(answers).toEqual(["ok", "404 NOT_FOUND"]);
  });

  test("two agents are deleted at the same moment", async () => {
    const anna = await agents.addPerson();
    const caller = { authority: await inBrowser(anna) };
    const both = [await create(anna), await create(anna)];
    const ids = `{${both.map((agent) => agent.id).join(",")}}`;
    const answers = await inEndOrder(
      (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ANY(${ids}::uuid[]) FOR UPDATE`,
      both.map(
        ({ shortId }) =>
          async () =>
            said(await deleteSharedAgent({ shortId }, caller)),
      ),
    );
    expect(answers).toEqual(["ok", "ok"]);
  });

  /** What a person can have to do with an agent that somebody else deletes at the same moment. */
  const ties: Record<string, (agent: Agent, ben: string) => Promise<unknown>> = {
    "began a chat": async (agent, ben) => {
      const chatId = await jobs.addChat(agent.id);
      await sql`INSERT INTO ai.conversation_creations (owner_user_id, request_id, agent_id, input_hash, conversation_id)
        VALUES (${ben}::uuid, ${crypto.randomUUID()}::uuid, ${agent.id}::uuid, 'example', ${chatId}::uuid)`;
    },
    "has Use": async (agent, ben) => grantTo(agent, { type: "user", userId: ben }, "read"),
    "is in a group with Manage": async (agent, ben) => {
      const name = `example-${agent.shortId}`;
      const [group] = await sql<
        { id: string }[]
      >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ben}::uuid, ${group!.id}::uuid)`;
      await grantTo(agent, { type: "group", groupId: group!.id }, "admin");
    },
    "took part in chats that others started": async (agent, ben) => {
      for (let chats = 0; chats < 3; chats++)
        await sql`INSERT INTO ai.tool_approval_preferences (actor_user_id, tool_name, approval_scope, conversation_id)
          VALUES (${ben}::uuid, 'example.tool', 'example', ${await jobs.addChat(agent.id)}::uuid)`;
      await sql`INSERT INTO ai.agent_rules (agent_id, capability, level, set_by) VALUES (${agent.id}::uuid, 'mail.send', 'ask', ${ben}::uuid)`;
    },
  };
  for (const [tie, prepare] of Object.entries(ties))
    for (const removedFirst of [true, false])
      test(`a person who ${tie} is removed while the agent is deleted, ${removedFirst ? "the person" : "the agent"} first`, async () => {
        const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
        const [agent, authority] = [await create(anna), await inBrowser(anna)];
        await prepare(agent, ben);
        const steps = [() => removePerson(ben), async () => said(await deleteSharedAgent({ shortId: agent.shortId }, { authority }))];
        if (!removedFirst) steps.reverse();
        // Any write that refers to a person or an agent holds them like this.
        const answers = await inEndOrder(
          (holder) => holder`SELECT 1 FROM auth.users, ai.agents agent WHERE users.id = ${ben}::uuid AND agent.id = ${agent.id}::uuid
            FOR KEY SHARE`,
          steps,
          // fixed wait: PostgreSQL looks for transactions that block each other after one second.
          () => Bun.sleep(1_300),
        );
        expect(answers).toEqual(["ok", "ok"]);
        expect(await sql`SELECT 1 FROM auth.users WHERE id = ${ben}::uuid`).toHaveLength(0);
        expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid`).toHaveLength(0);
      });

  test("a transaction that removes several people never fails because of agents that are changed meanwhile", async () => {
    const [anna, ben, tom] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
    const [agent, own] = [await create(anna), await agents.addPersonal(tom)];
    await ties["began a chat"]!(agent, ben);
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${`example-${agent.shortId}`}, ${`example-${agent.shortId}`}, 'local') RETURNING id`;
    const [asAnna, asTom] = [await inBrowser(anna), await inBrowser(tom)];
    const changes: Promise<string>[] = [];
    await sql.begin(async (tx) => {
      // As the full sync does: it changes the groups first and removes people later.
      await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna}::uuid, ${group!.id}::uuid)`;
      changes.push(
        busyOr(deleteSharedAgent({ shortId: agent.shortId }, { authority: asAnna })),
        busyOr(renameAgent({ shortId: own.shortId, name: "New name", revision: own.revision }, { authority: asTom })),
      );
      // Both hold their agent now and need the groups.
      await until(async () => {
        const free = await sql`SELECT id FROM ai.agents WHERE id IN (${agent.id}::uuid, ${own.id}::uuid) FOR NO KEY UPDATE SKIP LOCKED`;
        return free.length === 0;
      });
      for (const id of [ben, tom]) {
        await tx`SELECT 1 FROM auth.users WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
        await deletePerson(tx, id);
      }
    });
    expect(await Promise.all(changes)).toEqual([BUSY, BUSY]);
    expect(await sql`SELECT 1 FROM auth.users WHERE id IN (${ben}::uuid, ${tom}::uuid)`).toHaveLength(0);
    // Nothing of the deletion stays, and it works a moment later.
    expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${agent.id}::uuid AND NOT is_main`).toHaveLength(1);
    expect(said(await deleteSharedAgent({ shortId: agent.shortId }, { authority: asAnna }))).toBe("ok");
    await sql`DELETE FROM auth.groups WHERE id = ${group!.id}::uuid`;
  }, 30_000);

  test("the end of an agent with many chats gives up when a person is being removed", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const agent = await create(anna);
    await agents.addPersonal(anna);
    const own = await agents.addPersonal(anna);
    const authority = await inBrowser(anna);
    for (const [id, end] of [
      [agent.id, () => deleteSharedAgent({ shortId: agent.shortId }, { authority })],
      [own.id, () => deletePersonalAgent({ userId: anna, shortId: own.shortId })],
    ] as const) {
      await sql`INSERT INTO ai.conversations (short_id, title, agent_id)
        SELECT left(md5(${id}::text || n), 12), 'Example chat', ${id}::uuid FROM generate_series(1, 401) AS n`;
      await sql`INSERT INTO ai.tool_approval_preferences (actor_user_id, tool_name, approval_scope, conversation_id)
        SELECT ${ben}::uuid, 'example.tool', 'example', id FROM ai.conversations WHERE agent_id = ${id}::uuid`;
      const running: Promise<string>[] = [];
      const leaves = await agents.addPerson();
      await sql.begin(async (tx) => {
        // Something in every chat, so the end waits in its first step.
        await tx`SELECT 1 FROM ai.tool_approval_preferences WHERE actor_user_id = ${ben}::uuid FOR UPDATE`;
        running.push(busyOr(end() as Promise<Answer>));
        await untilBlocked(tx);
        running.push(removePerson(leaves));
        await until(async () => (await sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`).length > 0);
      });
      expect(await Promise.all(running)).toEqual([BUSY, "ok"]);
      expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${id}::uuid AND NOT is_main`).toHaveLength(401);
      expect(said((await end()) as Answer)).toBe("ok");
      expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${id}::uuid`).toHaveLength(0);
    }
  }, 30_000);

  test("access elsewhere can change while the chats of an agent are being deleted", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [agent, other] = [await create(anna), await create(anna)];
    const job = await jobs.add({ agentId: agent.id, state: "waiting" });
    const message = await jobs.addMessage(job);
    const authority = await inBrowser(anna);
    const running: Promise<string>[] = [];
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM ai.queued_messages WHERE id = ${message}::uuid FOR UPDATE`;
      running.push(deleteSharedAgent({ shortId: agent.shortId }, { authority }).then(said));
      await untilBlocked(tx);
      const granted = await grantAgentAccess(
        { shortId: other.shortId, principal: { type: "user", userId: ben }, permission: "read" },
        { authority },
      );
      expect(said(granted)).toBe("ok");
    });
    expect(await Promise.all(running)).toEqual(["ok"]);
  });

  test("somebody who loses Manage while the agent is being deleted does not delete it", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const agent = await create(anna);
    await grantTo(agent, { type: "user", userId: ben }, "admin");
    const chat = await jobs.addChat(agent.id);
    const authority = await inBrowser(ben);
    const running: Promise<string>[] = [];
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid FOR UPDATE`;
      running.push(deleteSharedAgent({ shortId: agent.shortId }, { authority }).then(said));
      await untilBlocked(tx);
      await tx`DELETE FROM auth.access WHERE user_id = ${ben}::uuid`;
    });
    expect(await Promise.all(running)).toEqual(["404 NOT_FOUND"]);
    expect(await sql`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid`).toHaveLength(1);
  });

  test("nobody finds or changes the account of a shared agent among the accounts of a person or an object", async () => {
    const anna = await agents.addPerson();
    const agent = await create(anna);
    const user = await loadCurrentUser({ userId: anna });
    if (!user) throw new Error("The person is missing");
    const page = { page: 1, perPage: 20, offset: 0 };
    expect(await personServiceAccounts.list({ userId: anna, page })).toEqual({ items: [], total: 0 });
    for (const change of [
      personServiceAccounts.rename({ user }, agent.accountId, "Taken over"),
      personServiceAccounts.remove({ user }, agent.accountId),
      personServiceAccounts.changePicture({ user }, agent.accountId, "clear"),
      personServiceAccounts.pictureOf(anna, agent.accountId),
      personServiceAccounts.removeKey({ user }, agent.accountId, crypto.randomUUID()),
    ])
      expect(said(await change)).toBe("404 NOT_FOUND");
    expect(await serviceAccounts.getByResource({ appId: "core", resourceType: "agent", resourceId: agent.shortId })).toBeNull();
    expect(await accountNameOf(agent)).toBe("Example team");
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
