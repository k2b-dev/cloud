// Every agent has exactly one mandate. It comes and ends with the agent, and nobody else writes it.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../../_internal/process-identity";
import { createSql, sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { type InvocationPrincipalClaims, resolveInvocationAuthority } from "../../services/identity/invocation-actor";
import { type MandateMutationAuthority, mandates } from "../../services/mandates";
import * as localUsers from "../../services/providers/local/users";
import { serviceAccounts } from "../../services/service-accounts";
import { createAiShortId } from "../short-id";
import { agentsAreReady, resumeAgentMandates } from "./agent-mandates";
import { prepareAgents } from "./agents.test-fixture";
import { migrateCloudAgents } from "./agents-migrate";
import { inBrowser } from "./chat-access.test-fixture";
import { AGENT_RESOURCE_TYPE, type Agent } from "./contracts";
import { createPersonalAgent, deletePersonalAgent, ensureDefaultAgent, giveDefaultAgents } from "./personal-agents";
import { createSharedAgent, deleteSharedAgent } from "./shared-agents";

const WRITTEN_BY_NOBODY = "23514 The mandate of an agent comes and ends with the agent, so nobody writes it";
const answer = (run: Promise<unknown>) =>
  run.then(
    () => "accepted",
    (error: { errno?: string; message: string }) => `${error.errno} ${error.message}`,
  );
const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

databaseSuite()("the mandate of an agent", () => {
  useTestAppRegistry(["core", "mail", "workshop"]);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let core: Mock<typeof connectionState.connections>;
  const agents = prepareAgents();
  const made: string[] = [];
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_mandates");
  });
  beforeEach(() => {
    core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
  });
  afterEach(async () => {
    core.mockRestore();
    for (const id of made.splice(0)) await sql`DELETE FROM ai.agents WHERE id = ${id}::uuid`;
    await agents.cleanUp();
  });
  afterAll(async () => {
    await database?.drop();
  });

  type Row = {
    id: string;
    state: string;
    revision: number;
    subject_kind: string;
    owner_app_id: string;
    workload_type: string;
    workload_id: string;
    policy: unknown;
    expires_at: Date | null;
    confirmed: boolean;
    created_by_user_id: string | null;
    revoke_reason: string | null;
  };
  const mandatesOf = async ({ accountId }: Pick<Agent, "accountId">): Promise<Row[]> =>
    (
      await sql<
        Row[]
      >`SELECT id, state, revision::int AS revision, subject_kind, owner_app_id, workload_type, workload_id, policy, expires_at,
          confirmed_at IS NOT NULL AS confirmed, created_by_user_id, revoke_reason
        FROM auth.mandates WHERE subject_service_account_id = ${accountId}::uuid ORDER BY created_at, id`
    ).map((row) => ({ ...row }));
  const mandateOf = async (agent: Pick<Agent, "accountId">) => {
    const [mandate, ...more] = await mandatesOf(agent);
    if (!mandate || more.length) throw new Error("An agent has exactly one mandate");
    return mandate;
  };
  const stateOf = async (agent: Agent) => {
    const { state, revision } = await mandateOf(agent);
    return `${state} ${revision}`;
  };
  /** What a new agent gets. */
  const given = (agent: Agent, creator: string | null, state = "active") => ({
    id: expect.any(String),
    state,
    revision: 1,
    subject_kind: "service_account",
    owner_app_id: "core",
    workload_type: "agent",
    workload_id: agent.shortId,
    policy: null,
    expires_at: null,
    confirmed: true,
    created_by_user_id: creator,
    revoke_reason: null,
  });
  const share = async (userId: string, kind: "team" | "private_chats" = "team") => {
    const agent = valueOf(await createSharedAgent({ userId, kind, name: "Example team" }));
    made.push(agent.id);
    return agent;
  };
  const agentsOf = (userId: string) =>
    sql<
      Agent[]
    >`SELECT id, short_id AS "shortId", account_id AS "accountId" FROM ai.agents WHERE owner_user_id = ${userId}::uuid ORDER BY id`;
  const setPerson = (id: string, values: "locked" | "active" | "expired" | "not expired", db: SQL = sql) => {
    if (values === "expired") return db`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${id}::uuid`;
    if (values === "not expired") return db`UPDATE auth.users SET account_expires = NULL WHERE id = ${id}::uuid`;
    return db`UPDATE auth.users SET status = ${values} WHERE id = ${id}::uuid`;
  };
  /** As an installation has its agents from before the mandates. */
  const takeMandates = () =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
      await tx`DELETE FROM auth.mandates WHERE workload_type = 'agent'`;
    });
  const removePerson = async (id: string) => {
    const removed = await localUsers.remove({ id, actor: { userId: crypto.randomUUID(), uid: "example-admin" } });
    return removed.ok ? "ok" : `${removed.status} ${removed.error}`;
  };
  const auditOf = async (mandateId: string) =>
    (
      await sql<{ action: string; reason: string | null; actor: string | null }[]>`SELECT action, reason, actor_user_id AS actor
        FROM audit.events WHERE target_type = 'mandate' AND target_id = ${mandateId} ORDER BY id`
    ).map((row) => ({ ...row }));
  /** Waits until another session waits for `holder`. */
  const untilBlocked = async (holder: SQL) => {
    const [self] = await holder<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`;
    const deadline = performance.now() + 5_000;
    while (!(await sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`).length) {
      if (performance.now() >= deadline) throw new Error("Nobody waits");
      await Bun.sleep(10);
    }
  };
  /** Runs `first` and keeps its transaction open until `second` waits for it. Returns what `second` says. */
  const race = async <T>(first: (tx: SQL) => Promise<unknown>, second: () => Promise<T>): Promise<T> => {
    let later: Promise<T> | undefined;
    await sql.begin(async (tx) => {
      await first(tx);
      later = second();
      later.catch(() => {});
      await untilBlocked(tx);
    });
    return later!;
  };

  test("it comes with the agent, whatever creates the agent", async () => {
    const [anna, ben, clara] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
    const first = valueOf(await ensureDefaultAgent({ userId: anna }));
    const second = valueOf(await createPersonalAgent({ userId: anna, name: "Second" }));
    expect(await sql.begin((tx) => giveDefaultAgents(tx, [ben, clara]))).toBe(2);
    const [ofBen, ofClara] = [(await agentsOf(ben))[0]!, (await agentsOf(clara))[0]!];
    for (const [agent, person] of [
      [first, anna],
      [second, anna],
      [ofBen, ben],
      [ofClara, clara],
      [await agents.addPersonal(anna), anna],
      // For a shared agent it is the person who created it, if somebody knows that.
      [await share(anna), anna],
      [await share(ben, "private_chats"), ben],
      [await agents.addTeam(), null],
      [await agents.addPrivateChats(), null],
    ] as const)
      expect(await mandatesOf(agent)).toEqual([given(agent, person)]);
  });

  test("an agent without its mandate cannot be there", async () => {
    const before = await sql`SELECT count(*)::int AS n FROM ai.agents`.values();
    const anna = await agents.addPerson();
    await sql
      .unsafe(`CREATE FUNCTION public.example_failure() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'example failure'; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER example_failure BEFORE INSERT ON auth.mandates FOR EACH ROW EXECUTE FUNCTION public.example_failure()`)
      .simple();
    try {
      await expect(createPersonalAgent({ userId: anna, name: "Example" })).rejects.toThrow("example failure");
      await expect(createSharedAgent({ userId: anna, kind: "team", name: "Example" })).rejects.toThrow("example failure");
    } finally {
      await sql.unsafe("DROP FUNCTION public.example_failure() CASCADE").simple();
    }
    expect(await sql`SELECT count(*)::int AS n FROM ai.agents`.values()).toEqual(before);
  });

  test("the agent of somebody who is locked or has expired gets a paused one, also among others in one statement", async () => {
    const [anna, locked, expired, removed] = await Promise.all([1, 2, 3, 4].map(() => agents.addPerson()));
    await setPerson(locked!, "locked");
    await sql`UPDATE auth.users SET status = 'removed' WHERE id = ${removed!}::uuid`;
    await setPerson(expired!, "expired");
    const people = [anna!, locked!, expired!, removed!];
    expect(await sql.begin((tx) => giveDefaultAgents(tx, people))).toBe(4);
    for (const person of people) {
      const later = await agents.addPersonal(person);
      for (const agent of [...(await agentsOf(person)), later])
        expect(await mandatesOf(agent)).toEqual([given(agent, person, person === anna ? "active" : "paused")]);
    }
    // A shared agent works for itself, whoever made it.
    const team = await share(anna!);
    await setPerson(anna!, "locked");
    expect(await stateOf(team)).toBe("active 1");
  });

  test("a person who is locked while an agent is created ends with a paused mandate, whoever comes first", async () => {
    const lock = (person: string) => (tx: SQL) => setPerson(person, "locked", tx);
    const anna = await agents.addPerson();
    const late = valueOf(await race(lock(anna), () => createPersonalAgent({ userId: anna, name: "Example" })));
    expect(await stateOf(late)).toBe("paused 1");

    const ben = await agents.addPerson();
    let early: Agent | undefined;
    await race(
      async (tx) => {
        early = valueOf(await createPersonalAgent({ userId: ben, name: "Example" }, { db: tx }));
      },
      () => sql.begin(lock(ben)),
    );
    expect(await stateOf(early!)).toBe("paused 2");
  });

  test("deleting the agent of a person revokes it with a reason, and nothing brings it back", async () => {
    const anna = await agents.addPerson();
    valueOf(await ensureDefaultAgent({ userId: anna }));
    for (const stopped of [false, true]) {
      const agent = valueOf(await createPersonalAgent({ userId: anna, name: "Example" }));
      if (stopped) valueOf(await serviceAccounts.setStatus({ id: agent.accountId, status: "disabled" }));
      valueOf(await deletePersonalAgent({ userId: anna, shortId: agent.shortId }));
      const ended = await mandateOf(agent);
      const revision = stopped ? 3 : 2;
      expect(ended).toMatchObject({ state: "revoked", revision, revoke_reason: "The agent was deleted", workload_id: agent.shortId });
      const entries = await auditOf(ended.id);
      expect(entries.at(-1)).toEqual({ action: "mandate.revoke", reason: "The agent was deleted", actor: null });
      // Revoked, and not also paused by the account that is disabled with it.
      expect(entries.map(({ action }) => action)).toEqual(stopped ? ["mandate.pause", "mandate.revoke"] : ["mandate.revoke"]);

      expect((await serviceAccounts.setStatus({ id: agent.accountId, status: "active" })).ok).toBe(false);
      for (const status of ["locked", "active"] as const) await setPerson(anna, status);
      await resumeAgentMandates(anna);
      await migrateCloudAgents();
      for (const authority of [
        { kind: "interactive", userId: anna },
        { kind: "admin", userId: anna },
      ] as const)
        expect((await mandates.resume({ mandateId: ended.id, expectedRevision: revision, authority })).ok).toBe(false);
      expect(await mandatesOf(agent)).toEqual([ended]);
    }
  });

  test("the mandate of a shared agent goes with its account, and stays when the person who created the agent is removed", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    for (const kind of ["team", "private_chats"] as const) {
      const agent = await share(anna, kind);
      const mandate = await mandateOf(agent);
      valueOf(await deleteSharedAgent({ shortId: agent.shortId }, { authority: await inBrowser(anna) }));
      expect(await sql`SELECT 1 FROM auth.mandates WHERE id = ${mandate.id}::uuid OR workload_id = ${agent.shortId}`).toHaveLength(0);
    }
    const goesOn = await share(ben);
    const before = await mandateOf(goesOn);
    expect(await removePerson(ben)).toBe("ok");
    expect(await mandatesOf(goesOn)).toEqual([{ ...before, created_by_user_id: null }]);
  });

  test("a person takes their agents, accounts and mandates along, in every order in which the database does it", async () => {
    type Link = { place: string; name: string; definition: string };
    const links = await sql<Link[]>`SELECT conrelid::regclass::text AS place, conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE contype = 'f' AND confrelid = 'auth.users'::regclass
        AND conrelid IN ('ai.agents'::regclass, 'auth.service_accounts'::regclass, 'auth.mandates'::regclass)`;
    const places = ["ai.agents", "auth.service_accounts", "auth.mandates"];
    for (const place of places) expect(links.map((link) => link.place)).toContain(place);
    const orders = places.flatMap((first) =>
      places
        .filter((place) => place !== first)
        .map((second) => [first, second, places.find((place) => place !== first && place !== second)!]),
    );
    expect(orders).toHaveLength(6);
    for (const order of orders) {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      await agents.addPersonal(anna);
      const [gone, kept] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
      valueOf(await deletePersonalAgent({ userId: anna, shortId: gone.shortId }));
      const ofBen = await agents.addPersonal(ben);
      const team = await share(anna);
      const accounts = [gone.accountId, kept.accountId];
      const undone = new Error("undone");
      const removed = sql.begin(async (tx) => {
        // PostgreSQL follows the links to a deleted row in the order in which they were created.
        for (const { place, name, definition } of order.flatMap((place) => links.filter((link) => link.place === place)))
          await tx.unsafe(`ALTER TABLE ${place} DROP CONSTRAINT "${name}", ADD CONSTRAINT "${name}" ${definition}`);
        await tx`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        const left = await tx<{ account: string }[]>`SELECT subject_service_account_id AS account FROM auth.mandates
          WHERE workload_type = 'agent'`;
        const ids = left.map(({ account }) => account);
        expect(ids.toSorted(), order.join(", ")).toEqual([ofBen.accountId, team.accountId].toSorted());
        for (const account of accounts)
          expect(await tx`SELECT 1 FROM auth.service_accounts WHERE id = ${account}::uuid`, order.join(", ")).toHaveLength(0);
        throw undone;
      });
      await expect(removed).rejects.toBe(undone);
      await sql`DELETE FROM ai.agents WHERE id = ${team.id}::uuid`;
      await agents.cleanUp();
    }
  }, 30_000);

  describe("of an agent from before", () => {
    const rows = async () =>
      (await sql`SELECT mandate.*, mandate.xmin::text AS written FROM auth.mandates mandate ORDER BY id`).map((row: object) => ({
        ...row,
      }));

    test("the start of Core gives every agent without one its mandate, adds nothing else, and changes nothing the second time", async () => {
      const [anna, locked, expired, nobody] = [
        await agents.addPerson(),
        await agents.addPerson(),
        await agents.addPerson(),
        await agents.addPerson(),
      ];
      const ofAnna = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
      const [deleted, disabled] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
      const [ofLocked, ofExpired] = [await agents.addPersonal(locked), await agents.addPersonal(expired)];
      const [made, unknown, chats] = [await share(anna), await agents.addTeam(), await share(nobody, "private_chats")];
      const other = valueOf(await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna }));
      valueOf(await deletePersonalAgent({ userId: anna, shortId: deleted.shortId }));
      await takeMandates();
      valueOf(await serviceAccounts.setStatus({ id: disabled.accountId, status: "disabled" }));
      await setPerson(locked, "locked");
      await setPerson(expired, "expired");
      expect(await removePerson(nobody)).toBe("ok");
      const rest = () =>
        Promise.all(
          ["ai.agents", "auth.service_accounts", "auth.users", "auth.access", "audit.events"].map((table) =>
            sql.unsafe(`SELECT held.*, held.xmin::text AS written FROM ${table} held ORDER BY id`).values(),
          ),
        );
      const before = await rest();

      await migrateCloudAgents();
      for (const agent of ofAnna) expect(await mandatesOf(agent)).toEqual([given(agent, anna)]);
      expect(await mandatesOf(disabled)).toEqual([given(disabled, anna, "paused")]);
      expect(await mandatesOf(ofLocked)).toEqual([given(ofLocked, locked, "paused")]);
      expect(await mandatesOf(ofExpired)).toEqual([given(ofExpired, expired, "paused")]);
      expect(await mandatesOf(made)).toEqual([given(made, anna)]);
      for (const agent of [unknown, chats]) expect(await mandatesOf(agent)).toEqual([given(agent, null)]);
      // Neither the account of a deleted agent nor one that belongs to no agent.
      for (const accountId of [deleted.accountId, other.id]) expect(await mandatesOf({ accountId })).toEqual([]);
      expect(await rest()).toEqual(before);

      const first = await rows();
      await migrateCloudAgents();
      expect(await rows()).toEqual(first);
    });

    test("the next start leaves a stopped one stopped, and a lost one comes back stopped while its account is disabled", async () => {
      const anna = await agents.addPerson();
      const agent = await agents.addPersonal(anna);
      valueOf(await serviceAccounts.setStatus({ id: agent.accountId, status: "disabled" }));
      await migrateCloudAgents();
      expect(await stateOf(agent)).toBe("paused 2");
      await takeMandates();
      await migrateCloudAgents();
      expect(await stateOf(agent)).toBe("paused 1");
    });

    /** Whose mandate, of which type, and whether it still waits for its application. Without an id of the work it gets a new one. */
    type Other = {
      of: Agent | string;
      creator: string;
      type: "workshop.job" | "agent";
      state?: "paused";
      waits?: boolean;
      workloadId?: string;
    };
    /** As an earlier build let somebody do: another mandate for the account of an agent, or one of this type for anybody. */
    const addOther = async ({ of, creator, type, state, waits = false, workloadId = crypto.randomUUID() }: Other) => {
      const ownerAppId = type === "agent" ? "core" : "workshop";
      const [userId, accountId] = typeof of === "string" ? [of, null] : [null, of.accountId];
      const id = await sql.begin(async (tx) => {
        await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
        await tx`ALTER TABLE auth.mandates DISABLE TRIGGER agent_mandate_only`;
        const [row] = await tx<{ id: string }[]>`INSERT INTO auth.mandates (subject_kind, subject_user_id, subject_service_account_id,
            owner_app_id, workload_type, workload_id, policy, state, confirmed_at, confirmation_deadline, created_by_user_id)
          VALUES (${userId ? "user" : "service_account"}, ${userId}::uuid, ${accountId}::uuid, ${ownerAppId}, ${type}, ${workloadId},
            '{"version": 1}'::jsonb, ${state ?? "active"}, CASE WHEN ${waits} THEN NULL ELSE now() END,
            CASE WHEN ${waits} THEN now() + interval '10 minutes' END, ${creator}::uuid)
          RETURNING id`;
        await tx`ALTER TABLE auth.mandates ENABLE TRIGGER agent_mandate_only`;
        return row!.id;
      });
      const subject = accountId ? { serviceAccountId: accountId } : { userId };
      return { id, metadata: { automatic: true, ...subject, ownerAppId, workloadType: type, workloadId } };
    };

    test("one start ends every mandate that is in the way, with an entry in the log, and each agent has exactly its own", async () => {
      const [anna, ben, clara] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
      const converted = [await agents.addPersonal(anna), await share(anna)];
      const before = [await agents.addPersonal(ben), await share(ben), await agents.addPersonal(ben), await share(ben)];
      const all = [...converted.map((agent) => ({ agent, person: anna })), ...before.map((agent) => ({ agent, person: ben }))];
      // The agents of Anna have got their mandate already, the ones of Ben get it now.
      await takeMandates();
      await sql`SELECT ai.give_agent_mandates(${`{${converted.map(({ id }) => id).join(",")}}`}::uuid[])`;
      const others: Awaited<ReturnType<typeof addOther>>[] = [];
      for (const { agent, person } of all)
        for (const kind of [
          { type: "workshop.job" },
          { type: "workshop.job", state: "paused" },
          { type: "workshop.job", waits: true },
        ] as const)
          others.push(await addOther({ of: agent, creator: person, ...kind }));
      // One of this type with the id of an agent takes the place of its mandate: at the account of the agent, and at a person.
      for (const [index, { shortId }] of before.entries()) {
        const of = index < 2 ? before[index]! : clara;
        others.push(await addOther({ of, creator: index < 2 ? ben : clara, type: "agent", workloadId: shortId }));
      }
      for (const kind of [{}, { state: "paused" }] as const)
        others.push(await addOther({ of: clara, creator: clara, type: "agent", ...kind }));
      others.push(await addOther({ of: converted[0]!, creator: anna, type: "agent" }));
      // Everybody else keeps what they have, also a person whose registration still waits.
      const key = valueOf(await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna }));
      const kept = await sql<{ id: string }[]>`INSERT INTO auth.mandates
          (subject_kind, subject_user_id, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', NULL, ${key.id}::uuid, 'workshop', 'workshop.job', 'key', '{"version": 1}'::jsonb, ${anna}::uuid),
          ('user', ${clara}::uuid, NULL, 'workshop', 'agent', 'person', '{"version": 1}'::jsonb, ${clara}::uuid) RETURNING id`;
      const waits = await addOther({ of: clara, creator: clara, type: "agent", waits: true, workloadId: before[0]!.shortId });
      const notEnded = async (agent: Agent) => (await mandatesOf(agent)).filter(({ state }) => state !== "revoked");
      // The situations are there: two of them work, and the place of an agent without a mandate is taken.
      for (const agent of converted)
        expect((await notEnded(agent)).filter(({ state, confirmed }) => state === "active" && confirmed).length).toBeGreaterThan(1);
      await sql`SELECT ai.give_agent_mandates(${`{${before.map(({ id }) => id).join(",")}}`}::uuid[])`;
      for (const agent of before) expect((await notEnded(agent)).filter(({ policy }) => policy === null)).toEqual([]);

      const reason = "Only Cloud gives an agent its mandate, and an agent has exactly one";
      const read = async (id: string) => {
        const [row] = await sql<{ state: string; revision: number; reason: string | null }[]>`
          SELECT state, revision::int AS revision, revoke_reason AS reason FROM auth.mandates WHERE id = ${id}::uuid`;
        return row && { ...row };
      };
      const ended = async () => {
        for (const { agent, person } of all) expect(await notEnded(agent)).toEqual([given(agent, person)]);
        for (const { id, metadata } of others) {
          expect(await read(id)).toEqual({ state: "revoked", revision: 2, reason });
          const log =
            await sql`SELECT action, outcome, reason, metadata FROM audit.events WHERE target_type = 'mandate' AND target_id = ${id}`;
          expect(log.map((row: object) => ({ ...row }))).toEqual([{ action: "mandate.revoke", outcome: "allowed", reason, metadata }]);
        }
        for (const { id } of [...kept, waits]) expect(await read(id)).toEqual({ state: "active", revision: 1, reason: null });
      };
      await migrateCloudAgents();
      await ended();
      const first = await rows();
      await migrateCloudAgents();
      await ended();
      expect(await rows()).toEqual(first);
    });

    test("two Cores that start at the same moment write each mandate once", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const all = [await agents.addPersonal(anna), await agents.addPersonal(ben), await agents.addTeam()];
      await takeMandates();
      const ids = `{${all.map(({ id }) => id).join(",")}}`;
      // Both have read which agents have none, and then the second one waits for the first.
      const give = async (db: SQL) => db`SELECT ai.give_agent_mandates(${ids}::uuid[])`;
      await race(give, async () => {
        await give(sql);
      });
      for (const agent of all) expect(await stateOf(agent)).toBe("active 1");
    });
  });

  test("neither a person, an administrator nor an app creates, changes or ends one through Cloud", async () => {
    const [anna, admin] = [await agents.addPerson(), await agents.addPerson()];
    const [personal, team, chats] = [await agents.addPersonal(anna), await share(anna), await share(anna, "private_chats")];
    const own = [
      { kind: "interactive", userId: anna },
      { kind: "admin", userId: admin },
      { kind: "admin", userId: anna },
    ] as const;
    const refused = (status: number) => ({ ok: false, error: { status } });
    for (const agent of [personal, team, chats]) {
      const before = await mandateOf(agent);
      const change = { mandateId: before.id, expectedRevision: before.revision };
      const policy = { version: 1, apps: ["mail"], operations: ["capability.query:message.read"], actions: "deny" };
      const authorities: MandateMutationAuthority[] = [
        ...own,
        { kind: "workload", ownerAppId: "core" },
        { kind: "workload", ownerAppId: "workshop" },
      ];
      for (const authority of authorities) {
        const call = { ...change, authority };
        const answers = [
          await mandates.update({ ...call, policy }),
          await mandates.updatePolicy({ ...call, policy }),
          await mandates.pause(call),
          ...(authority.kind === "workload" ? [] : [await mandates.resume({ ...change, authority })]),
          await mandates.revoke({ ...call, reason: "Not needed" }),
        ];
        for (const said of answers) expect(said, JSON.stringify(authority)).toMatchObject(refused(403));
      }
      for (const ownerAppId of ["core", "workshop"])
        expect(await mandates.confirm({ ...change, authority: { kind: "workload", ownerAppId } })).toMatchObject(refused(403));
      for (const authority of own)
        for (const kind of ["create", "createPending"] as const)
          for (const [given, workloadId] of [
            [policy, agent.shortId],
            [null, "another"],
          ] as const)
            expect(
              await mandates[kind]({
                subject: { type: "service_account", id: agent.accountId },
                ownerAppId: "core",
                workloadType: "agent",
                workloadId,
                policy: given,
                authority,
              }),
            ).toMatchObject(refused(403));
      expect(await mandatesOf(agent)).toEqual([before]);
    }
  });

  test("the account of an agent gets no second mandate of another type, which would go around the rules of the agent", async () => {
    const [anna, admin] = [await agents.addPerson(), await agents.addPerson()];
    await sql`UPDATE auth.users SET admin = true WHERE id = ${admin}::uuid`;
    const other = valueOf(await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna }));
    for (const agent of [await agents.addPersonal(anna), await share(anna), await agents.addPrivateChats()]) {
      const before = await mandateOf(agent);
      for (const authority of [
        { kind: "interactive", userId: anna },
        { kind: "admin", userId: admin },
      ] as const)
        for (const kind of ["create", "createPending"] as const)
          expect(
            await mandates[kind]({
              subject: { type: "service_account", id: agent.accountId },
              ownerAppId: "workshop",
              workloadType: "workshop.job",
              workloadId: "job",
              policy: { version: 1, apps: ["mail"], operations: ["capability.query:message.read"], actions: "deny" },
              authority,
            }),
          ).toMatchObject({ ok: false, error: { status: 403 } });
      const add = (accountId: string) => sql`INSERT INTO auth.mandates
          (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${accountId}::uuid, 'workshop', 'workshop.job', ${agent.shortId}, '{"version": 1}'::jsonb, ${anna}::uuid)
        RETURNING id`;
      const second = "23514 The account of an agent has only the mandate of this agent";
      expect(await answer(add(agent.accountId).execute())).toBe(second);
      const [job] = await add(other.id);
      const move = sql`UPDATE auth.mandates SET subject_service_account_id = ${agent.accountId}::uuid WHERE id = ${job.id}::uuid`;
      expect(await answer(move.execute())).toBe(second);
      expect(await mandatesOf(agent)).toEqual([before]);
    }
  });

  test("an account that has a mandate already never becomes the one of a shared agent", async () => {
    const anna = await agents.addPerson();
    const shortId = createAiShortId();
    const add = (withMandate: boolean) =>
      sql.begin(async (tx) => {
        const [account] = await tx<{ id: string }[]>`INSERT INTO auth.service_accounts
            (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access)
          VALUES ('Example', 'resource_bound', 'core', 'agent', ${shortId}, ${AGENT_RESOURCE_TYPE}, ${shortId}, 'own') RETURNING id`;
        if (withMandate)
          await tx`INSERT INTO auth.mandates
              (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
            VALUES ('service_account', ${account!.id}::uuid, 'workshop', 'workshop.job', ${shortId}, '{"version": 1}'::jsonb, ${anna}::uuid)`;
        await tx`UPDATE auth.service_accounts SET managed_by_app = 'core', managed_for_type = ${AGENT_RESOURCE_TYPE}, managed_for_id = ${shortId}
          WHERE id = ${account!.id}::uuid`;
        const [agent] = await tx<Agent[]>`INSERT INTO ai.agents (short_id, private_chats, account_id, name)
          VALUES (${shortId}, false, ${account!.id}::uuid, 'Example') RETURNING id, short_id AS "shortId", account_id AS "accountId"`;
        made.push(agent!.id);
        return { ...agent! };
      });
    expect(await answer(add(true))).toBe("23514 The account of an agent must be a new one, made for exactly this agent");
    // The same steps without the mandate go through, so nothing else refused them.
    const agent = await add(false);
    expect(await mandatesOf(agent)).toEqual([given(agent, null)]);
  });

  test("people and administrators see it in their lists, with an empty policy", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [personal, team] = [await agents.addPersonal(anna), await share(anna)];
    const listed = async (scope: Parameters<typeof mandates.list>[0]["scope"]) =>
      (await mandates.list({ scope, pagination: { page: 1, perPage: 100 } })).items;
    const [ofPersonal, ofTeam] = [await mandateOf(personal), await mandateOf(team)];
    expect(await listed({ kind: "user", userId: anna })).toMatchObject([
      { id: ofPersonal.id, policy: null, workloadType: "agent", workloadId: personal.shortId, personId: anna, state: "active" },
    ]);
    expect(await listed({ kind: "user", userId: ben })).toEqual([]);
    const all = await listed({ kind: "admin" });
    expect(all.map(({ id }) => id).toSorted()).toEqual([ofPersonal.id, ofTeam.id].toSorted());
    for (const mandate of all) expect(mandate.policy).toBeNull();
    expect(await mandates.get(ofTeam.id)).toMatchObject({ policy: null, personId: null, subject: { id: team.accountId } });
  });

  test("the database refuses whoever writes it directly, as an older copy of Cloud or a role of its own does", async () => {
    const anna = await agents.addPerson();
    const other = valueOf(await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna }));
    const [job] = await sql<{ id: string }[]>`INSERT INTO auth.mandates
        (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
      VALUES ('service_account', ${other.id}::uuid, 'workshop', 'workshop.job', 'job', '{"version": 1}'::jsonb, ${anna}::uuid) RETURNING id`;
    const role = `agent_mandates_${crypto.randomUUID().slice(0, 8)}`;
    await sql
      .unsafe(`CREATE ROLE ${role}; GRANT USAGE, CREATE ON SCHEMA auth TO ${role}; GRANT USAGE ON SCHEMA ai TO ${role};
        GRANT SELECT, INSERT, UPDATE, DELETE ON auth.mandates TO ${role};
        CREATE TABLE auth.example_detour (id int);
        CREATE FUNCTION auth.example_detour() RETURNS trigger AS $$ BEGIN DELETE FROM auth.mandates WHERE workload_type = 'agent'; RETURN NULL; END $$
          LANGUAGE plpgsql;
        CREATE TRIGGER example_detour AFTER INSERT ON auth.example_detour FOR EACH ROW EXECUTE FUNCTION auth.example_detour();
        GRANT INSERT ON auth.example_detour TO ${role}`)
      .simple();
    // The connection of a process that has never heard of this type. The setting of Core is not even empty there.
    const older = createSql({ max: 1 });
    try {
      for (const agent of [await agents.addPersonal(anna), await agents.addTeam()]) {
        const before = await mandateOf(agent);
        const at = `WHERE id = '${before.id}'`;
        const writes = {
          pause: `UPDATE auth.mandates SET state = 'paused', revision = revision + 1, updated_at = now() ${at}`,
          revoke: `UPDATE auth.mandates SET state = 'revoked', revision = revision + 1, revoked_at = now(), revoke_reason = 'Example' ${at}`,
          policy: `UPDATE auth.mandates SET policy = '{"version": 1}' ${at}`,
          end: `UPDATE auth.mandates SET expires_at = now() + interval '1 day' ${at}`,
          creator: `UPDATE auth.mandates SET created_by_user_id = NULL ${at}`,
          "another type": `UPDATE auth.mandates SET workload_type = 'example', policy = '{"version": 1}' ${at}`,
          "into this type": `UPDATE auth.mandates SET owner_app_id = 'core', workload_type = 'agent' WHERE id = '${job!.id}'`,
          remove: `DELETE FROM auth.mandates ${at}`,
          add: `INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
            VALUES ('service_account', '${agent.accountId}', 'core', 'agent', 'another', NULL, ${agent.ownerUserId ? `'${anna}'` : "NULL"})`,
        };
        for (const [what, statement] of Object.entries(writes)) {
          expect(await older`SELECT current_setting('cloud.agent_mandates', true) AS setting`.values()).toEqual([[null]]);
          expect(await answer(older.unsafe(statement).execute()), what).toBe(WRITTEN_BY_NOBODY);
          // Somebody else's role gains nothing with the setting of Core, and nothing with a trigger of its own.
          const asRole = sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL ROLE ${role}`);
            await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
            await tx.unsafe(statement);
          });
          expect(await answer(asRole), `${what}, by the role`).toBe(WRITTEN_BY_NOBODY);
        }
        const detour = sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${role}`);
          await tx`INSERT INTO auth.example_detour VALUES (1)`;
        });
        expect(await answer(detour)).toBe(WRITTEN_BY_NOBODY);
        const functionOfCore = sql.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${role}`);
          await tx`SELECT ai.give_agent_mandates(ARRAY[${agent.id}::uuid])`;
        });
        expect(await answer(functionOfCore)).toStartWith("42501 ");
        expect(await mandatesOf(agent)).toEqual([before]);
        // Cloud's own pause still works, and so does everything with another mandate.
        if (!agent.ownerUserId) continue;
        valueOf(await serviceAccounts.setStatus({ id: agent.accountId, status: "disabled" }));
        expect(await stateOf(agent)).toBe("paused 2");
      }
      const others = sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${role}`);
        await tx`UPDATE auth.mandates SET state = 'paused', revision = revision + 1 WHERE id = ${job!.id}::uuid`;
        await tx`DELETE FROM auth.mandates WHERE id = ${job!.id}::uuid`;
      });
      expect(await answer(others)).toBe("accepted");
    } finally {
      await older.close();
      await sql
        .unsafe(`DROP TABLE auth.example_detour; DROP FUNCTION auth.example_detour(); DROP OWNED BY ${role}; DROP ROLE ${role}`)
        .simple();
    }
  });

  describe("a registration of this type that somebody made before it belonged to agents", () => {
    const policy = { version: 1, apps: ["mail", "workshop"], operations: ["capability.query:message.read"], actions: "deny" };
    /** As the API stored one that waits for its application. */
    const register = async (userId: string, values: { ownerAppId?: string; type?: string; expired?: boolean } = {}) => {
      const { ownerAppId = "core", type = "agent", expired = false } = values;
      const waiting = valueOf(
        await mandates.createPending({
          subject: { type: "user", id: userId },
          ownerAppId,
          workloadType: "example.job",
          workloadId: crypto.randomUUID(),
          policy,
          authority: { kind: "interactive", userId },
        }),
      );
      await sql.begin(async (tx) => {
        await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
        await tx`UPDATE auth.mandates SET workload_type = ${type} WHERE id = ${waiting.id}::uuid`;
        if (expired)
          await tx`UPDATE auth.mandates SET created_at = now() - interval '2 days', confirmation_deadline = now() - interval '1 day'
            WHERE id = ${waiting.id}::uuid`;
      });
      return waiting.id;
    };
    const read = async (id: string) => {
      const mandate = await mandates.get(id);
      if (!mandate) throw new Error("No mandate");
      return mandate;
    };

    test("the cleanup ends it together with the expired ones of others", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const own = await mandateOf(await agents.addPersonal(anna));
      const old = await register(anna, { expired: true });
      const other = await register(ben, { ownerAppId: "workshop", type: "workshop.job", expired: true });
      const waits = await register(anna);
      expect(await read(old)).toMatchObject({ ownerAppId: "core", workloadType: "agent", state: "active", confirmedAt: null, policy });

      expect(await mandates.reconcileUnconfirmed()).toBe(2);
      for (const id of [old, other]) {
        expect(await read(id)).toMatchObject({ state: "revoked", revokeReason: "Workload registration was not confirmed" });
        expect((await auditOf(id)).at(-1)?.action).toBe("mandate.orphan.revoke");
      }
      expect((await read(waits)).state).toBe("active");
      expect(await read(own.id)).toMatchObject({ state: "active", revision: 1 });
      expect(await mandates.reconcileUnconfirmed()).toBe(0);
    });

    test("its person and an administrator pause and end it, and nobody lets it work", async () => {
      const [anna, admin] = [await agents.addPerson(), await agents.addPerson()];
      const denied = { ok: false, error: { status: 403 } };
      for (const authority of [
        { kind: "interactive", userId: anna },
        { kind: "admin", userId: admin },
        { kind: "workload", ownerAppId: "core" },
      ] as const) {
        const mandateId = await register(anna);
        const confirm = async () =>
          mandates.confirm({
            mandateId,
            expectedRevision: (await read(mandateId)).revision,
            authority: { kind: "workload", ownerAppId: "core" },
          });
        expect(await confirm()).toMatchObject(denied);
        expect(valueOf(await mandates.pause({ mandateId, expectedRevision: 1, authority })).state).toBe("paused");
        for (const by of [anna, admin])
          expect(
            await mandates.resume({
              mandateId,
              expectedRevision: 2,
              authority: { kind: by === anna ? "interactive" : "admin", userId: by },
            }),
          ).toMatchObject(denied);
        expect(await confirm()).toMatchObject(denied);
        expect(valueOf(await mandates.revoke({ mandateId, expectedRevision: 2, authority, reason: "Not needed" })).state).toBe("revoked");
      }
    });

    test("the database lets everything through that ends it or takes something away, and refuses what would make it work", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const agent = await agents.addTeam();
      const set = (id: string, change: string) => answer(sql.unsafe(`UPDATE auth.mandates SET ${change} WHERE id = '${id}'`).execute());
      const ends = {
        pause: "state = 'paused', revision = revision + 1, updated_at = now()",
        // Removing an app, and a capability with a new meaning, change the list.
        narrow: `policy = jsonb_set(policy, '{apps}', '["mail"]'), revision = revision + 1`,
        creator: "created_by_user_id = NULL",
        revoke: "state = 'revoked', revision = revision + 1, revoked_at = now(), revoke_reason = 'Example'",
      };
      const waiting = await register(anna);
      for (const [what, change] of Object.entries(ends)) expect(await set(waiting, change), what).toBe("accepted");
      expect(await read(waiting)).toMatchObject({ state: "revoked", revision: 4, policy: { apps: ["mail"] } });
      expect(await answer(sql`DELETE FROM auth.mandates WHERE id = ${waiting}::uuid`.execute())).toBe("accepted");

      const paused = await register(anna);
      expect(await set(paused, ends.pause)).toBe("accepted");
      const before = await read(paused);
      const works = {
        resume: "state = 'active'",
        confirm: "confirmed_at = now(), confirmation_deadline = NULL",
        "without a list": "policy = NULL",
        "another person": `subject_user_id = '${ben}'`,
        "the account of an agent": `subject_kind = 'service_account', subject_user_id = NULL, subject_service_account_id = '${agent.accountId}'`,
        "the id of an agent": `workload_id = '${agent.shortId}'`,
      };
      for (const [what, change] of Object.entries(works)) expect(await set(paused, change), what).toBe(WRITTEN_BY_NOBODY);
      expect(await read(paused)).toEqual(before);

      // Whoever removes the person takes it along.
      expect(await removePerson(anna)).toBe("ok");
      expect(await mandates.get(paused)).toBeNull();
    });
  });

  test("only for Code and for agents the database takes a mandate without a list", async () => {
    const anna = await agents.addPerson();
    const add = (owner: string, type: string, policy: "NULL" | "'{}'") =>
      answer(
        sql
          .unsafe(`INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy)
          VALUES ('user', '${anna}', '${owner}', '${type}', 'example', ${policy})`)
          .execute(),
      );
    for (const [owner, type] of [
      ["core", "ai.example"],
      ["workshop", "agent"],
      ["runner", "agent"],
      ["core", "code.version"],
    ] as const)
      expect(await add(owner, type, "NULL"), `${owner} ${type}`).toContain("mandates_code_entry_policy_check");
    expect(await add("workshop", "agent", "'{}'")).toContain("policy");
    expect(await add("runner", "code.version", "NULL")).toBe("accepted");
  });

  test("an account of a person with rights of its own still gets no mandate, with a list or without one", async () => {
    const anna = await agents.addPerson();
    const own = valueOf(await serviceAccounts.createOwnOfPerson({ name: "Backup script", userId: anna, createdBy: anna }));
    const input = {
      subject: { type: "service_account" as const, id: own.id },
      workloadId: "example",
      policy: { version: 1, apps: ["mail"], operations: ["capability.query:message.read"], actions: "deny" },
      authority: { kind: "admin" as const, userId: anna },
    };
    for (const [ownerAppId, workloadType] of [
      ["workshop", "workshop.job"],
      ["core", "agent"],
    ] as const)
      expect(await mandates.create({ ...input, ownerAppId, workloadType })).toMatchObject({ ok: false, error: { status: 403 } });
    const add = (owner: string, type: string, policy: string | null) =>
      answer(
        sql`INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
          VALUES ('service_account', ${own.id}::uuid, ${owner}, ${type}, 'example', ${policy}::text::jsonb, ${anna}::uuid)`.execute(),
      );
    expect(await add("workshop", "workshop.job", '{"version": 1}')).toStartWith("23514 ");
    expect(await add("runner", "code.version", null)).toStartWith("23514 ");
    expect(await add("core", "agent", null)).toStartWith("23514 ");
    expect(await mandatesOf({ accountId: own.id })).toEqual([]);
  });

  test("the retired routines stay switched off, also without a list", async () => {
    const anna = await agents.addPerson();
    for (const policy of [null, '{"version": 1}'])
      expect(
        await answer(
          sql`INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
            VALUES ('user', ${anna}::uuid, 'core', 'ai.chat-task', 'example', ${policy}::text::jsonb, ${anna}::uuid)`.execute(),
        ),
      ).toContain("Scheduled chat routines are retired");
  });

  describe("stops and goes on:", () => {
    const stops = {
      "the person is locked": {
        stop: (person: string, _agent: Agent, db?: SQL) => setPerson(person, "locked", db),
        undo: (person: string) => setPerson(person, "active"),
        reasons: ["The person was locked"],
      },
      "the person is removed from their account source": {
        stop: (person: string, _agent: Agent, db: SQL = sql) => db`UPDATE auth.users SET status = 'removed' WHERE id = ${person}::uuid`,
        undo: (person: string) => setPerson(person, "active"),
        reasons: ["The person was removed from their account source"],
      },
      "the account of the person is ended": {
        stop: (person: string, _agent: Agent, db?: SQL) => setPerson(person, "expired", db),
        undo: (person: string) => setPerson(person, "not expired"),
        reasons: ["The account of the person has expired"],
      },
    };
    for (const [what, { stop, undo, reasons }] of Object.entries(stops))
      test(`${what}: all their agents stop, and go on when the person opens their agents`, async () => {
        const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
        const three = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addPersonal(anna)];
        const [ofBen, team] = [await agents.addPersonal(ben), await share(anna)];
        expect(await agentsAreReady(anna)).toBe(true);

        await stop(anna, three[0]!);
        for (const agent of three) expect(await stateOf(agent)).toBe("paused 2");
        expect(await agentsAreReady(anna)).toBe(false);
        // While the cause is there, opening changes nothing, and neither does its end.
        await resumeAgentMandates(anna);
        await undo(anna);
        for (const agent of three) expect(await stateOf(agent)).toBe("paused 2");

        await resumeAgentMandates(anna);
        for (const agent of three) {
          expect(await stateOf(agent)).toBe("active 3");
          expect(await auditOf((await mandateOf(agent)).id)).toEqual([
            ...reasons.map((reason) => ({ action: "mandate.pause", reason, actor: null })),
            { action: "mandate.resume", reason: "The person opened their agents", actor: anna },
          ]);
        }
        expect(await agentsAreReady(anna)).toBe(true);
        // Once more, as in a second window, changes and writes nothing.
        await resumeAgentMandates(anna);
        expect(await stateOf(three[0]!)).toBe("active 3");
        for (const agent of [ofBen, team]) expect(await stateOf(agent)).toBe("active 1");
      });

    test("an agent whose account an administrator has disabled stays stopped, and the others go on", async () => {
      const anna = await agents.addPerson();
      const [one, disabled] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
      valueOf(await serviceAccounts.setStatus({ id: disabled.accountId, status: "disabled" }));
      // It does not keep the page asking Core at every opening.
      expect(await agentsAreReady(anna)).toBe(true);
      await setPerson(anna, "locked");
      await setPerson(anna, "active");
      await resumeAgentMandates(anna);
      expect([await stateOf(one), await stateOf(disabled)]).toEqual(["active 3", "paused 2"]);
      valueOf(await serviceAccounts.setStatus({ id: disabled.accountId, status: "active" }));
      expect(await agentsAreReady(anna)).toBe(false);
      await resumeAgentMandates(anna);
      expect(await stateOf(disabled)).toBe("active 3");
    });

    test("an account that runs out by itself writes nothing: more time stops the agents, and then the person opens them", async () => {
      const anna = await agents.addPerson();
      const agent = await agents.addPersonal(anna);
      // What time does: the date lies in the past, and no change of the row says so.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await setPerson(anna, "expired", tx);
      });
      expect(await stateOf(agent)).toBe("active 1");
      await setPerson(anna, "not expired");
      expect(await stateOf(agent)).toBe("paused 2");
      await resumeAgentMandates(anna);
      expect(await stateOf(agent)).toBe("active 3");
    });

    describe("a person who expires at exactly this moment", () => {
      /** The time of the person runs out while their mandate is written, before the database checks an active one. */
      const expiresMeanwhile = async (person: string, write: () => Promise<unknown>) => {
        await sql
          .unsafe(`CREATE SEQUENCE public.example_expiries;
            CREATE FUNCTION public.example_expiry() RETURNS trigger AS $$ BEGIN PERFORM nextval('public.example_expiries');
              UPDATE auth.users SET account_expires = clock_timestamp() WHERE id = NEW.created_by_user_id; RETURN NEW; END $$ LANGUAGE plpgsql;
            CREATE TRIGGER example_expiry BEFORE INSERT OR UPDATE ON auth.mandates FOR EACH ROW
              WHEN (NEW.created_by_user_id = '${person}' AND NEW.state = 'active') EXECUTE FUNCTION public.example_expiry()`)
          .simple();
        try {
          await write();
          // A sequence counts on also when the write is taken back.
          expect(await sql`SELECT is_called FROM public.example_expiries`.values()).toEqual([[true]]);
        } finally {
          await sql
            .unsafe(
              "DROP TRIGGER example_expiry ON auth.mandates; DROP FUNCTION public.example_expiry(); DROP SEQUENCE public.example_expiries",
            )
            .simple();
        }
      };
      const people = async () => [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()] as const;
      const states = (group: readonly string[]) => Promise.all(group.map(async (person) => stateOf((await agentsOf(person))[0]!)));

      test("gets a paused mandate and stops neither the start of Core nor the others of a batch", async () => {
        const before = await people();
        for (const person of before) await agents.addPersonal(person);
        await takeMandates();
        await expiresMeanwhile(before[1], () => migrateCloudAgents());
        const added = await people();
        await expiresMeanwhile(added[1], () => sql.begin((tx) => giveDefaultAgents(tx, added)));
        for (const group of [before, added]) {
          expect(await states(group)).toEqual(["active 1", "paused 1", "active 1"]);
          // More time alone brings nothing back, and then the person does.
          await setPerson(group[1], "not expired");
          expect(await states(group)).toEqual(["active 1", "paused 1", "active 1"]);
          await resumeAgentMandates(group[1]);
          expect(await states(group)).toEqual(["active 1", "active 2", "active 1"]);
        }
      });

      test("gets a paused mandate also if the transaction that gives it began before", async () => {
        const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
        await sql.begin(async (tx) => {
          await tx`SELECT now()`;
          await sql`UPDATE auth.users SET account_expires = clock_timestamp() WHERE id = ${anna}::uuid`;
          expect(await giveDefaultAgents(tx, [anna, ben])).toBe(2);
        });
        expect(await states([anna, ben])).toEqual(["paused 1", "active 1"]);
      });

      test("keeps stopped agents when they open the Assistant, and the opening does not fail", async () => {
        const stopped = async () => {
          const anna = await agents.addPerson();
          await agents.addPersonal(anna);
          await agents.addPersonal(anna);
          for (const status of ["locked", "active"] as const) await setPerson(anna, status);
          return anna;
        };
        const resumed = async (person: string) =>
          (await Promise.all((await agentsOf(person)).map(async (agent) => auditOf((await mandateOf(agent)).id))))
            .flat()
            .filter(({ action }) => action === "mandate.resume");
        const stay = async (person: string) => {
          for (const agent of await agentsOf(person)) expect(await stateOf(agent)).toBe("paused 2");
          expect(await resumed(person)).toEqual([]);
        };
        const anna = await stopped();
        await expiresMeanwhile(anna, () => resumeAgentMandates(anna));
        await stay(anna);

        // The opening already waits for the person when their time runs out.
        const ben = await stopped();
        let opening: Promise<void> | undefined;
        await sql.begin(async (tx) => {
          await tx`SELECT 1 FROM auth.users WHERE id = ${ben}::uuid FOR UPDATE`;
          opening = resumeAgentMandates(ben);
          opening.catch(() => {});
          await untilBlocked(tx);
          await tx`UPDATE auth.users SET account_expires = clock_timestamp() WHERE id = ${ben}::uuid`;
        });
        await opening;
        await stay(ben);

        for (const person of [anna, ben]) {
          await setPerson(person, "not expired");
          await resumeAgentMandates(person);
          for (const agent of await agentsOf(person)) expect(await stateOf(agent)).toBe("active 3");
        }
      });
    });

    test("a lock or a disabled account at the moment of the opening wins, whoever comes first", async () => {
      const ends: Record<string, (person: string, agent: Agent) => (tx: SQL) => Promise<unknown>> = {
        lock: (person) => async (tx) => setPerson(person, "locked", tx),
        disable: (_person, agent) => async (tx) =>
          tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${agent.accountId}::uuid`,
      };
      for (const [what, end] of Object.entries(ends))
        for (const endFirst of [true, false]) {
          const anna = await agents.addPerson();
          const agent = await agents.addPersonal(anna);
          await setPerson(anna, "locked");
          await setPerson(anna, "active");
          const change = end(anna, agent);
          const open = () => resumeAgentMandates(anna);
          const both = [() => sql.begin(change), open];
          if (!endFirst) both.reverse();
          // Both are under way before one of them is done. Whoever comes first waits for a row of which the other one needs
          // the lock too: the opening for the mandate, behind which it holds the person and the account.
          await inLockOrder(
            (holder) =>
              !endFirst
                ? holder`SELECT 1 FROM auth.mandates WHERE subject_service_account_id = ${agent.accountId}::uuid FOR UPDATE`
                : what === "lock"
                  ? holder`SELECT 1 FROM auth.users WHERE id = ${anna}::uuid FOR UPDATE`
                  : holder`SELECT 1 FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid FOR UPDATE`,
            both,
          );
          // Stopped once before. If the opening came first, the agent went on in between.
          expect(await stateOf(agent), `${what}, ${endFirst ? "first" : "second"}`).toBe(endFirst ? "paused 2" : "paused 4");
        }
    });

    test("only Core lets agents go on", async () => {
      const anna = await agents.addPerson();
      const agent = await agents.addPersonal(anna);
      await setPerson(anna, "locked");
      await setPerson(anna, "active");
      const previous = getProcessApplicationId();
      clearProcessApplicationId();
      bindProcessApplicationId("assistant");
      try {
        // Every application may ask.
        expect(await agentsAreReady(anna)).toBe(false);
        await expect(resumeAgentMandates(anna)).rejects.toThrow("only in Core");
      } finally {
        clearProcessApplicationId();
        if (previous) bindProcessApplicationId(previous);
      }
      expect(await stateOf(agent)).toBe("paused 2");
    });
  });

  test("a signed call counts only while its mandate works, also if that ends after the call has read the account", async () => {
    const claimsOf = async (agent: Agent): Promise<InvocationPrincipalClaims> => {
      const { id, revision, workload_type, workload_id } = await mandateOf(agent);
      return {
        sub: agent.accountId,
        principal_type: "service_account",
        access_subject_type: agent.ownerUserId ? "user" : "service_account",
        access_subject_id: agent.ownerUserId ?? agent.accountId,
        act: { sub: "app:core" },
        credential_kind: "mandate",
        scopes: [],
        jti: crypto.randomUUID(),
        exp: 4_102_444_800,
        mandate_id: id,
        mandate_revision: revision,
        workload_type,
        workload_id,
      };
    };
    /** What the call gets if `change` happens after it has read the account and before it reads the mandate. */
    const counts = async (claims: InvocationPrincipalClaims, change: () => Promise<unknown> = async () => {}) => {
      const read: string[] = [];
      const query = new Proxy(sql, {
        async apply(target, receiver, args) {
          const table = String(args[0]).includes("FROM auth.mandates") ? "mandate" : "account";
          read.push(table);
          if (table === "mandate") await change();
          return Reflect.apply(target, receiver, args);
        },
      });
      const authority = await resolveInvocationAuthority(claims, query);
      expect(read.slice(0, 2)).toEqual(["account", "mandate"]);
      return authority !== null;
    };
    const anna = await agents.addPerson();
    const [agent, deleted, team] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addTeam()];
    const lock = () => setPerson(anna, "locked");
    const goOn = async () => {
      await setPerson(anna, "active");
      await resumeAgentMandates(anna);
    };

    const beforeLock = await claimsOf(agent);
    expect(await counts(beforeLock)).toBe(true);
    expect(await counts(beforeLock, lock)).toBe(false);
    await goOn();
    expect(await counts(beforeLock)).toBe(false);
    const afterLock = await claimsOf(agent);
    expect(await counts(afterLock)).toBe(true);
    const lockAndGoOn = async () => {
      await lock();
      await goOn();
    };
    expect(await counts(afterLock, lockAndGoOn)).toBe(false);

    const ofDeleted = await claimsOf(deleted);
    expect(await counts(ofDeleted)).toBe(true);
    expect(await counts(ofDeleted, async () => valueOf(await deletePersonalAgent({ userId: anna, shortId: deleted.shortId })))).toBe(false);

    const ofTeam = await claimsOf(team);
    expect(await counts(ofTeam)).toBe(true);
    const { mandate_id, mandate_revision } = await claimsOf(agent);
    expect(await counts({ ...ofTeam, mandate_id, mandate_revision })).toBe(false);
    expect(await counts(ofTeam, () => sql`DELETE FROM ai.agents WHERE id = ${team.id}::uuid`)).toBe(false);
  });

  test("a deletion and a call that is being signed wait for each other and never fail, whoever comes first", async () => {
    const sign = async (agent: Agent, mandateId: string, during: () => Promise<unknown> = async () => {}) => {
      const signed = await mandates.withIssueAuthority(
        {
          mandateId,
          ownerAppId: "core",
          targetAppId: "mail",
          operation: "capability.query:message.read",
          agentDecision: { level: "auto", reason: "query" },
        },
        async (authority) => {
          await during();
          return authority.subject.id === agent.accountId;
        },
      );
      return signed.ok ? signed.data : signed.error.status;
    };
    const anna = await agents.addPerson();
    const ofAnna = async () => {
      const person = await agents.addPerson();
      await agents.addPersonal(person);
      return { person, agent: await agents.addPersonal(person) };
    };
    const cases: Record<string, () => Promise<{ agent: Agent; end: () => Promise<unknown>; raw: (tx: SQL) => Promise<unknown> }>> = {
      "a personal agent": async () => {
        const { person, agent } = await ofAnna();
        return {
          agent,
          end: async () => valueOf(await deletePersonalAgent({ userId: person, shortId: agent.shortId })),
          raw: async (tx) => tx`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`,
        };
      },
      "a shared agent": async () => {
        const [agent, authority] = [await share(anna), await inBrowser(anna)];
        return {
          agent,
          end: async () => valueOf(await deleteSharedAgent({ shortId: agent.shortId }, { authority })),
          raw: async (tx) => tx`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`,
        };
      },
      "a person": async () => {
        const { person, agent } = await ofAnna();
        return {
          agent,
          end: async () => expect(await removePerson(person)).toBe("ok"),
          raw: async (tx) => tx`DELETE FROM auth.users WHERE id = ${person}::uuid`,
        };
      },
    };
    for (const [what, prepare] of Object.entries(cases)) {
      const signedFirst = await prepare();
      const { id } = await mandateOf(signedFirst.agent);
      let ending: Promise<unknown> | undefined;
      const said = await sign(signedFirst.agent, id, async () => {
        ending = signedFirst.end();
        ending.catch(() => {});
        const deadline = performance.now() + 5_000;
        // The deletion waits for the mandate, and for nothing else of the call.
        while (
          !(
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND cardinality(pg_blocking_pids(pid)) > 0`
          ).length
        ) {
          if (performance.now() >= deadline) throw new Error("The deletion does not wait");
          await Bun.sleep(10);
        }
      });
      expect(said, `${what}, signed first`).toBe(true);
      await ending;
      expect(await sql`SELECT 1 FROM auth.mandates WHERE id = ${id}::uuid AND state <> 'revoked'`, what).toHaveLength(0);
      expect(await sign(signedFirst.agent, id), what).toBe(403);

      const deletedFirst = await prepare();
      const mandate = await mandateOf(deletedFirst.agent);
      expect(await race(deletedFirst.raw, () => sign(deletedFirst.agent, mandate.id)), `${what}, deleted first`).toBe(403);
    }
  });
});
