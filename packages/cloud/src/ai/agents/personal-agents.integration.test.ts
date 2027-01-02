import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../../_internal/process-identity";
import { sql } from "../../runtime/clients";
import * as localUsers from "../../services/providers/local/users";
import { serviceAccounts } from "../../services/service-accounts";
import { mandateOf, prepareAgents } from "./agents.test-fixture";
import type { Agent } from "./contracts";
import { prepareJobs } from "./jobs.test-fixture";
import { createPersonalAgent, deletePersonalAgent, ensureDefaultAgent, hasDefaultAgent, makeDefaultAgent } from "./personal-agents";

type Answer = { ok: true; data: unknown } | { ok: false; error: { status?: number; message: string } };
const said = (answer: Answer) => (answer.ok ? "ok" : (answer.error.status ?? 0));

databaseSuite()("the personal agents of a person", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  const jobs = prepareJobs(agents);
  beforeAll(async () => {
    database = await useMigratedDatabase("personal_agents");
  });
  afterEach(() => jobs.cleanUp());
  afterAll(async () => {
    await database?.drop();
  });

  const create = async (userId: string, name = "Example", createShortId?: () => string): Promise<Agent> => {
    const created = await createPersonalAgent({ userId, name }, createShortId ? { createShortId } : {});
    if (!created.ok) throw new Error(created.error.message);
    return created.data;
  };
  const three = async (userId: string) =>
    [await create(userId, "One"), await create(userId, "Two"), await create(userId, "Three")] as const;
  const accountOf = async (agent: Pick<Agent, "accountId">) => {
    const [row] = await sql`SELECT name, kind, status, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id
      FROM auth.service_accounts WHERE id = ${agent.accountId}::uuid`;
    return row ? { ...row } : null;
  };
  /** Every agent of the person by name, the default one marked, and how many accounts of agents the person has. */
  const stateOf = async (userId: string) => {
    const rows = await sql<{ name: string; is_default: boolean }[]>`SELECT name, is_default FROM ai.agents
      WHERE owner_user_id = ${userId}::uuid ORDER BY name`;
    return rows.map((row) => (row.is_default ? `${row.name} (default)` : row.name));
  };
  const accountsOf = async (userId: string) =>
    (
      await sql<{ name: string; status: string }[]>`SELECT name, status FROM auth.service_accounts
        WHERE owned_by_user_id = ${userId}::uuid ORDER BY name`
    ).map((row) => `${row.name} ${row.status}`);
  const removePerson = async (id: string): Promise<Answer> => {
    const removed = await localUsers.remove({ id, actor: { userId: crypto.randomUUID(), uid: "example-admin" } });
    return removed.ok ? { ok: true, data: null } : { ok: false, error: { status: removed.status, message: removed.error } };
  };
  /** Holds the row of the person, so the changes pass it one after the other in the given order. */
  const inOrder = (userId: string, ...changes: (() => Promise<Answer>)[]) =>
    inLockOrder((holder: SQL) => holder`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid FOR UPDATE`, changes);

  test("an agent gets an account of its own that belongs to the person, and the first agent is the default", async () => {
    const anna = await agents.addPerson();
    const [one, two, last] = await three(anna);
    expect(await stateOf(anna)).toEqual(["One (default)", "Three", "Two"]);
    expect(new Set([one, two, last].map((agent) => agent.accountId)).size).toBe(3);
    for (const agent of [one, two, last])
      expect(await accountOf(agent)).toEqual({
        name: agent.name,
        kind: null,
        status: "active",
        owned_by_user_id: anna,
        account_access: "owner",
        managed_by_app: "core",
        managed_for_type: "core.agent",
        managed_for_id: agent.shortId,
      });
    expect(two).toMatchObject({
      ownerUserId: anna,
      privateChats: false,
      avatar: null,
      summary: "",
      instructions: "",
      model: null,
      revision: 1,
    });
  });

  test("a name that is missing or too long and a person who does not exist get an answer, and nothing is left behind", async () => {
    const anna = await agents.addPerson();
    for (const name of ["", "  ", "x".repeat(121)]) expect(said(await createPersonalAgent({ userId: anna, name }))).toBe(400);
    const nobody = { userId: crypto.randomUUID(), shortId: "gone" };
    expect(said(await createPersonalAgent({ ...nobody, name: "Example" }))).toBe(404);
    for (const act of [ensureDefaultAgent, makeDefaultAgent, deletePersonalAgent]) expect(said(await act(nobody))).toBe(404);
    expect(await accountsOf(anna)).toEqual([]);
  });

  test("the id of an agent that is gone is drawn again", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [first, gone] = [await create(anna), await create(anna)];
    expect(await deletePersonalAgent({ userId: anna, shortId: gone.shortId })).toMatchObject({ ok: true });
    for (const person of [anna, ben]) {
      const ids = [gone.shortId, first.shortId, `free-${person.slice(0, 8)}`];
      expect((await create(person, "Again", () => ids.shift()!)).shortId).toStartWith("free-");
    }
    await expect(createPersonalAgent({ userId: ben, name: "Example" }, { createShortId: () => gone.shortId })).rejects.toMatchObject({
      constraint: "uniq_service_accounts_agent",
    });
    expect(await stateOf(ben)).toEqual(["Again (default)"]);
  });

  test("the default agent is Gustav for somebody who has none, and the chosen one for everybody else", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    expect(await hasDefaultAgent({ userId: anna })).toBe(false);
    const first = await ensureDefaultAgent({ userId: anna });
    const second = await ensureDefaultAgent({ userId: anna });
    expect(first).toEqual(second);
    expect(first).toMatchObject({ ok: true, data: { name: "Gustav", isDefault: true, avatar: null } });
    expect(await hasDefaultAgent({ userId: anna })).toBe(true);
    const own = await create(ben, "Helper");
    expect(await ensureDefaultAgent({ userId: ben })).toMatchObject({ ok: true, data: { id: own.id } });
    expect(await stateOf(ben)).toEqual(["Helper (default)"]);
  });

  test("only Core creates, chooses and deletes agents", async () => {
    const anna = await agents.addPerson();
    const { shortId } = await create(anna);
    const previous = getProcessApplicationId();
    clearProcessApplicationId();
    bindProcessApplicationId("assistant");
    try {
      for (const act of [
        () => createPersonalAgent({ userId: anna, name: "Example" }),
        () => ensureDefaultAgent({ userId: anna }),
        () => makeDefaultAgent({ userId: anna, shortId }),
        () => deletePersonalAgent({ userId: anna, shortId }),
      ])
        await expect(act()).rejects.toThrow("only in Core");
      // Every application may ask.
      expect(await hasDefaultAgent({ userId: anna })).toBe(true);
    } finally {
      clearProcessApplicationId();
      if (previous) bindProcessApplicationId(previous);
    }
    expect(await stateOf(anna)).toEqual(["Example (default)"]);
  });

  test("another agent becomes the default, and the default itself cannot be deleted", async () => {
    const anna = await agents.addPerson();
    const [one, two, last] = await three(anna);
    const ben = await agents.addPerson();
    const ofBen = await create(ben);
    for (const shortId of [two.shortId, two.shortId]) expect(said(await makeDefaultAgent({ userId: anna, shortId }))).toBe("ok");
    expect(await stateOf(anna)).toEqual(["One", "Three", "Two (default)"]);
    const refused = await deletePersonalAgent({ userId: anna, shortId: two.shortId });
    expect(refused).toMatchObject({
      ok: false,
      error: { status: 409, message: "This is the default agent. Make another agent the default first." },
    });
    // Neither by the person who owns no such agent nor for a shared one.
    const team = await agents.addTeam();
    for (const shortId of [ofBen.shortId, team.shortId, "missing"])
      for (const act of [makeDefaultAgent, deletePersonalAgent]) expect(said(await act({ userId: anna, shortId }))).toBe(404);
    for (const { shortId } of [one, last]) expect(said(await deletePersonalAgent({ userId: anna, shortId }))).toBe("ok");
    expect(said(await deletePersonalAgent({ userId: anna, shortId: two.shortId }))).toBe(409);
    expect(await accountsOf(anna)).toEqual(["One disabled", "Three disabled", "Two active"]);
  });

  test("the account of a deleted agent stays disabled, and an administrator who enables it reads why", async () => {
    const anna = await agents.addPerson();
    const [, two] = await three(anna);
    for (const status of ["disabled", "active"] as const)
      expect(await serviceAccounts.setStatus({ id: two.accountId, status })).toMatchObject({ ok: true });
    await deletePersonalAgent({ userId: anna, shortId: two.shortId });
    expect(await serviceAccounts.setStatus({ id: two.accountId, status: "active" })).toMatchObject({
      ok: false,
      error: {
        code: "SERVICE_ACCOUNT_AGENT_ENDED",
        status: 409,
        message: "The agent of this account was deleted, so the account stays disabled.",
      },
    });
    expect(said(await serviceAccounts.setStatus({ id: two.accountId, status: "disabled" }))).toBe("ok");
    expect(said(await serviceAccounts.delete({ id: two.accountId }))).toBe(404);
    expect(await accountOf(two)).toMatchObject({ status: "disabled", name: "Two" });
  });

  test("an agent takes its own chats along, and those of the other agents stay", async () => {
    const anna = await agents.addPerson();
    const [one, two] = await three(anna);
    const addChat = (agent: Agent) =>
      sql`INSERT INTO ai.conversations (short_id, title, agent_id)
        VALUES (${`chat-${agent.shortId}`}, 'Example', ${agent.id}::uuid)`;
    for (const agent of [one, two]) await addChat(agent);
    expect(said(await deletePersonalAgent({ userId: anna, shortId: two.shortId }))).toBe("ok");
    expect(await sql`SELECT short_id FROM ai.conversations WHERE short_id LIKE 'chat-%' AND NOT is_main`.values()).toEqual([
      [`chat-${one.shortId}`],
    ]);
    // Its main chat went with it as well, and that of every other agent stays.
    const mainChats = await sql`SELECT agent_id FROM ai.conversations chat JOIN ai.agents agent ON agent.id = chat.agent_id
      WHERE agent.owner_user_id = ${anna}::uuid AND chat.is_main`;
    expect(mainChats).toHaveLength(2);
    expect(await sql`SELECT 1 FROM ai.conversations WHERE agent_id = ${two.id}::uuid`).toHaveLength(0);
    expect(await accountOf(two)).toMatchObject({ status: "disabled" });
  });

  test("the jobs of an agent end with it, and a job that it gave to another agent stays", async () => {
    const anna = await agents.addPerson();
    const [first, second] = [await create(anna, "First"), await create(anna, "Second")];
    const team = await agents.addTeam();
    const byAnna = { kind: "person", id: anna } as const;
    const states = ["queued", "running", "waiting", "done"] as const;
    const jobsOf = async (agent: Agent) => {
      const ids: string[] = [];
      for (const state of states) {
        const job = await jobs.add({ agentId: agent.id, givenBy: byAnna, state });
        await jobs.addMessage(job);
        await jobs.addTurn(job);
        ids.push(job.id);
      }
      return ids;
    };
    const ofFirst = await jobsOf(first);
    await jobsOf(second);
    const given = await jobs.add({ agentId: team.id, source: "agent", givenBy: { kind: "service_account", id: second.accountId } });
    const left = async () => (await sql`SELECT id FROM ai.agent_jobs ORDER BY id`.values()).flat();

    expect(said(await deletePersonalAgent({ userId: anna, shortId: first.shortId }))).toBe(409);
    expect(await deletePersonalAgent({ userId: anna, shortId: second.shortId })).toMatchObject({ ok: true });
    expect(await left()).toEqual([...ofFirst, given.id].sort());
    expect(await accountsOf(anna)).toEqual(["First active", "Second disabled"]);

    expect(await removePerson(anna)).toMatchObject({ ok: true });
    expect(await left()).toEqual([given.id]);
    expect(await accountsOf(anna)).toEqual([]);
    expect(await sql`SELECT given_by_id FROM ai.agent_jobs`.values()).toEqual([[second.accountId]]);
  });

  test("what an agent may do for its person at any time stops with the agent, and goes with the person", async () => {
    const anna = await agents.addPerson();
    const [one, two] = await three(anna);
    const mandates = [(await mandateOf(one.accountId))?.mandate_id, (await mandateOf(two.accountId))?.mandate_id];
    const left = async () =>
      (await sql<{ id: string; state: string }[]>`SELECT id, state FROM auth.mandates`)
        .filter(({ id }) => mandates.includes(id))
        .map(({ id, state }) => `${id === mandates[0] ? "One" : "Two"} ${state}`)
        .toSorted();

    expect(said(await deletePersonalAgent({ userId: anna, shortId: two.shortId }))).toBe("ok");
    expect(await left()).toEqual(["One active", "Two revoked"]);
    expect(said(await removePerson(anna))).toBe("ok");
    expect(await left()).toEqual([]);
  });

  test("removing a person ends their agents and all accounts of these, and a shared agent continues", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [, two] = await three(anna);
    await deletePersonalAgent({ userId: anna, shortId: two.shortId });
    const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: anna }, level: "admin" }] });
    await create(ben, "Of Ben");
    expect(await accountsOf(anna)).toEqual(["One active", "Three active", "Two disabled"]);

    expect(said(await removePerson(anna))).toBe("ok");
    expect(await stateOf(anna)).toEqual([]);
    expect(await accountsOf(anna)).toEqual([]);
    expect(await sql`SELECT 1 FROM auth.deleted_service_accounts WHERE person_id = ${anna}::uuid`).toHaveLength(0);
    expect(await stateOf(ben)).toEqual(["Of Ben (default)"]);
    expect(await accountOf(team)).toMatchObject({ status: "active" });
    expect(await sql`SELECT 1 FROM ai.agents WHERE id = ${team.id}::uuid`).toHaveLength(1);
  });

  test("two windows that open Cloud for the first time get the same one agent", async () => {
    const anna = await agents.addPerson();
    const open = () => ensureDefaultAgent({ userId: anna });
    const [one, other] = await inOrder(anna, open, open);
    expect(one).toMatchObject({ ok: true, data: { name: "Gustav" } });
    expect(other).toEqual(one!);
    expect(await stateOf(anna)).toEqual(["Gustav (default)"]);
    expect(await accountsOf(anna)).toEqual(["Gustav active"]);

    const ben = await agents.addPerson();
    const many = await Promise.all(Array.from({ length: 8 }, () => ensureDefaultAgent({ userId: ben })));
    expect(new Set(many.map((agent) => (agent.ok ? agent.data.id : "failed"))).size).toBe(1);
    expect(await stateOf(ben)).toEqual(["Gustav (default)"]);
  });

  test("of two choices at the same moment the later one counts", async () => {
    const anna = await agents.addPerson();
    const [, two, last] = await three(anna);
    const choose = (agent: Agent) => () => makeDefaultAgent({ userId: anna, shortId: agent.shortId });
    expect((await inOrder(anna, choose(two), choose(last))).map(said)).toEqual(["ok", "ok"]);
    expect(await stateOf(anna)).toEqual(["One", "Three (default)", "Two"]);
    expect((await inOrder(anna, choose(last), choose(two))).map(said)).toEqual(["ok", "ok"]);
    expect(await stateOf(anna)).toEqual(["One", "Three", "Two (default)"]);
  });

  test("choosing an agent and deleting it at the same moment, in both orders", async () => {
    const anna = await agents.addPerson();
    const [, two, last] = await three(anna);
    const choose = (agent: Agent) => () => makeDefaultAgent({ userId: anna, shortId: agent.shortId });
    const remove = (agent: Agent) => () => deletePersonalAgent({ userId: anna, shortId: agent.shortId });
    expect((await inOrder(anna, remove(two), choose(two))).map(said)).toEqual(["ok", 404]);
    expect(await stateOf(anna)).toEqual(["One (default)", "Three"]);
    expect((await inOrder(anna, choose(last), remove(last))).map(said)).toEqual(["ok", 409]);
    expect(await stateOf(anna)).toEqual(["One", "Three (default)"]);
  });

  test("deleting the default while another one takes its place, in both orders", async () => {
    const anna = await agents.addPerson();
    const [one, two] = await three(anna);
    const choose = () => makeDefaultAgent({ userId: anna, shortId: two.shortId });
    const remove = () => deletePersonalAgent({ userId: anna, shortId: one.shortId });
    expect((await inOrder(anna, remove, choose)).map(said)).toEqual([409, "ok"]);
    await makeDefaultAgent({ userId: anna, shortId: one.shortId });
    expect((await inOrder(anna, choose, remove)).map(said)).toEqual(["ok", "ok"]);
    expect(await stateOf(anna)).toEqual(["Three", "Two (default)"]);
    expect(await accountsOf(anna)).toEqual(["One disabled", "Three active", "Two active"]);
  });

  test("whatever happens to an agent while its person is removed, nothing is left and everybody gets an answer", async () => {
    const changes: Record<string, (userId: string, agent: Agent | undefined) => Promise<Answer>> = {
      create: (userId) => createPersonalAgent({ userId, name: "Late" }),
      open: (userId) => ensureDefaultAgent({ userId }),
      choose: (userId, agent) => makeDefaultAgent({ userId, shortId: agent!.shortId }),
      delete: (userId, agent) => deletePersonalAgent({ userId, shortId: agent!.shortId }),
    };
    for (const [what, change] of Object.entries(changes)) {
      for (const removedFirst of [true, false]) {
        const person = await agents.addPerson();
        // For the first opening the person has no agent yet.
        const agent = what === "open" ? undefined : (await three(person))[1];
        const steps = [() => removePerson(person), () => change(person, agent)];
        if (!removedFirst) steps.reverse();
        const answers = (await inOrder(person, ...steps)).map(said);
        const label = `${what}, removed ${removedFirst ? "first" : "second"}`;
        expect(answers, label).toEqual(removedFirst ? ["ok", 404] : ["ok", "ok"]);
        expect(await stateOf(person), label).toEqual([]);
        expect(await accountsOf(person), label).toEqual([]);
      }
    }
  });
});
