// What the start of Core finds in the database when it gives the agents their mandates, and a start that stops halfway.

import { afterAll, afterEach, beforeAll, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { mandates } from "../../services/mandates";
import { migrateAgentMandates } from "./agent-mandates-migrate";
import { prepareAgents } from "./agents.test-fixture";
import { migrateCloudAgents } from "./agents-migrate";
import type { Agent } from "./contracts";
import { deletePersonalAgent } from "./personal-agents";

databaseSuite()("the start of Core gives the agents their mandates", () => {
  useTestAppRegistry(["core", "mail", "workshop"]);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let core: Mock<typeof connectionState.connections>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_mandates_start");
  });
  beforeEach(() => {
    core = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
  });
  afterEach(async () => {
    core.mockRestore();
    await agents.cleanUp();
  });
  afterAll(async () => {
    await database?.drop();
  });

  /** Writes what the rules of today refuse, as an earlier build could. */
  const asBefore = (write: (tx: SQL) => Promise<unknown>) =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
      await tx`ALTER TABLE auth.mandates DISABLE TRIGGER agent_mandate_only`;
      await write(tx);
      await tx`ALTER TABLE auth.mandates ENABLE TRIGGER agent_mandate_only`;
    });
  const takeMandates = () => asBefore((tx) => tx`DELETE FROM auth.mandates WHERE workload_type = 'agent'`);
  /** The mandates at the account that have not ended: the one of the agent, or one with a list. */
  const live = async ({ accountId }: Pick<Agent, "accountId">) =>
    (
      await sql<{ policy: unknown; state: string }[]>`SELECT policy, state FROM auth.mandates
        WHERE subject_service_account_id = ${accountId}::uuid AND state <> 'revoked' ORDER BY created_at, id`
    ).map(({ policy, state }) => `${policy === null ? "agent" : "list"} ${state}`);
  const rows = async () =>
    (await sql`SELECT mandate.*, mandate.xmin::text AS written FROM auth.mandates mandate ORDER BY id`).map((row: object) => ({ ...row }));
  /** Runs while the database does this with a row that somebody adds there. */
  const whileAdding = async (place: string, body: string, run: () => Promise<unknown>) => {
    await sql
      .unsafe(`CREATE FUNCTION public.example_add() RETURNS trigger AS $$ BEGIN ${body}; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER example_add BEFORE INSERT ON ${place} EXECUTE FUNCTION public.example_add()`)
      .simple();
    try {
      await run();
    } finally {
      await sql.unsafe("DROP FUNCTION public.example_add() CASCADE").simple();
    }
  };

  test("also if a confirmed one from before has the id of the agent at its own account", async () => {
    const anna = await agents.addPerson();
    const agent = await agents.addPersonal(anna);
    await takeMandates();
    await asBefore(
      (
        tx,
      ) => tx`INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${agent.accountId}::uuid, 'core', 'agent', ${agent.shortId}, '{"version": 1}'::jsonb, ${anna}::uuid)`,
    );
    expect(await live(agent)).toEqual(["list active"]);
    for (let start = 0; start < 2; start++) {
      await migrateCloudAgents();
      expect(await live(agent)).toEqual(["agent active"]);
    }
  });

  test("also if a confirmed one of a person has the id of the agent", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const agent = await agents.addPersonal(anna);
    await takeMandates();
    await asBefore(
      (
        tx,
      ) => tx`INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('user', ${ben}::uuid, 'core', 'agent', ${agent.shortId}, '{"version": 1}'::jsonb, ${ben}::uuid)`,
    );
    const ofBen = () => sql`SELECT state FROM auth.mandates WHERE subject_user_id = ${ben}::uuid`.values();
    expect([await live(agent), await ofBen()]).toEqual([[], [["active"]]]);
    for (let start = 0; start < 2; start++) {
      await migrateCloudAgents();
      expect([await live(agent), await ofBen()]).toEqual([["agent active"], [["revoked"]]]);
    }
  });

  test("also if an older Core ran in between and left the mandate of a deleted agent behind", async () => {
    const anna = await agents.addPerson();
    const [kept, deleted, later] = [await agents.addPersonal(anna), await agents.addPersonal(anna), await agents.addPersonal(anna)];
    const all = async ({ accountId }: Pick<Agent, "accountId">) =>
      (
        await sql<{ state: string; revision: number }[]>`SELECT state, revision::int AS revision FROM auth.mandates
          WHERE subject_service_account_id = ${accountId}::uuid`
      ).map(({ state, revision }) => `${state} ${revision}`);
    const remove = async ({ shortId }: Pick<Agent, "shortId">) =>
      expect(await deletePersonalAgent({ userId: anna, shortId })).toMatchObject({ ok: true });
    // Every start writes the functions of its own version, and the one from before the mandates knows only the account.
    await sql
      .unsafe(`CREATE OR REPLACE FUNCTION ai.end_agent_account() RETURNS trigger AS $$
        BEGIN
          IF OLD.owner_user_id IS NULL THEN
            DELETE FROM auth.service_accounts WHERE id = OLD.account_id;
          ELSE
            UPDATE auth.service_accounts SET status = 'disabled' WHERE id = OLD.account_id;
          END IF;
          RETURN NULL;
        END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp`)
      .simple();
    await remove(deleted);
    expect([await all(kept), await all(deleted)]).toEqual([["active 1"], ["paused 2"]]);

    for (let start = 0; start < 2; start++) {
      await migrateCloudAgents();
      expect([await all(kept), await all(deleted)]).toEqual([["active 1"], ["revoked 3"]]);
    }
    expect(
      await sql`SELECT outcome, reason FROM audit.events
        WHERE action = 'mandate.revoke' AND metadata->>'serviceAccountId' = ${deleted.accountId}`.values(),
    ).toEqual([["allowed", "Only Cloud gives an agent its mandate, and an agent has exactly one"]]);
    // From now on a deleted agent ends its mandate again.
    await remove(later);
    expect(await all(later)).toEqual(["revoked 2"]);
  });

  test("two Cores that start at the same moment and meet the same ones in the way end each of them once", async () => {
    const made: { person: string; agent: Agent }[] = [];
    for (let index = 0; index < 6; index++) {
      const person = await agents.addPerson();
      made.push({ person, agent: await agents.addPersonal(person) });
    }
    await takeMandates();
    await asBefore(async (tx) => {
      for (const [index, { person, agent }] of made.entries()) {
        const account = index % 2 ? agent.accountId : null;
        await tx`INSERT INTO auth.mandates (subject_kind, subject_user_id, subject_service_account_id, owner_app_id, workload_type, workload_id, policy,
            created_by_user_id)
          VALUES (${account ? "service_account" : "user"}, ${account ? null : person}::uuid, ${account}::uuid, 'core', 'agent', ${agent.shortId},
            '{"version": 1}'::jsonb, ${person}::uuid)`;
      }
    });
    const start = () => migrateAgentMandates(sql);
    // Both have found the same rows and wait for them, and then the second one waits for the first.
    await inLockOrder((holder) => holder`SELECT 1 FROM auth.mandates WHERE workload_type = 'agent' FOR UPDATE`, [start, start]);
    for (const { agent } of made) expect(await live(agent)).toEqual(["agent active"]);
    const ids = `{${made.map(({ agent }) => agent.shortId).join(",")}}`;
    expect(
      await sql`SELECT count(*)::int, count(DISTINCT target_id)::int FROM audit.events
        WHERE action = 'mandate.revoke' AND metadata->>'workloadId' = ANY(${ids}::text[])`.values(),
    ).toEqual([[made.length, made.length]]);
    expect(
      await sql`SELECT DISTINCT state, revision::int FROM auth.mandates WHERE workload_id = ANY(${ids}::text[]) AND policy IS NOT NULL`.values(),
    ).toEqual([["revoked", 2]]);
  });

  test("a start that stops leaves no step half done, and the next one does the rest", async () => {
    const anna = await agents.addPerson();
    const [without, twice] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    await takeMandates();
    await asBefore(
      (
        tx,
      ) => tx`INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${twice.accountId}::uuid, 'workshop', 'workshop.job', 'job', '{"version": 1}'::jsonb, ${anna}::uuid)`,
    );
    const both = async () => [await live(without), await live(twice)];
    const start = async () => {
      await expect(migrateCloudAgents()).rejects.toThrow("example stop");
    };
    const before = await rows();
    await whileAdding("audit.events FOR EACH ROW WHEN (NEW.action = 'mandate.revoke')", "RAISE EXCEPTION 'example stop'", start);
    expect(await rows()).toEqual(before);
    expect(await both()).toEqual([[], ["list active"]]);

    // The other one has ended already, and neither agent has its mandate yet.
    await whileAdding(`auth.mandates FOR EACH ROW WHEN (NEW.workload_id = '${twice.shortId}')`, "RAISE EXCEPTION 'example stop'", start);
    expect(await both()).toEqual([[], []]);

    await migrateCloudAgents();
    expect(await both()).toEqual([["agent active"], ["agent active"]]);
    const after = await rows();
    await migrateCloudAgents();
    expect(await rows()).toEqual(after);
    expect(
      await sql`SELECT count(*)::int FROM audit.events WHERE action = 'mandate.revoke' AND metadata->>'serviceAccountId' = ${twice.accountId}`.values(),
    ).toEqual([[1]]);
  });

  test("a registration of a person that still waits stays as it is, and the cleanup ends it", async () => {
    const anna = await agents.addPerson();
    const agent = await agents.addPersonal(anna);
    await takeMandates();
    await asBefore(
      (tx) => tx`INSERT INTO auth.mandates (subject_kind, subject_user_id, owner_app_id, workload_type, workload_id, policy, confirmed_at,
          confirmation_deadline, created_at, created_by_user_id)
        VALUES ('user', ${anna}::uuid, 'core', 'agent', ${agent.shortId}, '{"version": 1, "apps": ["mail"], "operations": ["x"], "actions": "deny"}'::jsonb,
          NULL, now() - interval '1 minute', now() - interval '1 hour', ${anna}::uuid)`,
    );
    const waiting = async () => (await rows()).filter((row: object) => "subject_user_id" in row && row.subject_user_id === anna);
    const before = await waiting();
    expect(before).toMatchObject([{ state: "active", confirmed_at: null }]);
    await migrateCloudAgents();
    expect(await waiting()).toEqual(before);
    expect(await live(agent)).toEqual(["agent active"]);
    expect(await mandates.reconcileUnconfirmed()).toBe(1);
    expect(await waiting()).toMatchObject([{ state: "revoked" }]);
    expect(await live(agent)).toEqual(["agent active"]);
  });

  test("an agent that still has none does not stop the start, and the log names how many there are", async () => {
    const anna = await agents.addPerson();
    const [left, other] = [await agents.addPersonal(anna), await agents.addPersonal(anna)];
    await takeMandates();
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    const told = () => errors.mock.calls.map((line) => Bun.inspect(line)).filter((line) => line.includes("have no mandate"));
    try {
      await whileAdding(`auth.mandates FOR EACH ROW WHEN (NEW.workload_id = '${left.shortId}')`, "RETURN NULL", () => migrateCloudAgents());
      expect([await live(left), await live(other)]).toEqual([[], ["agent active"]]);
      expect(told()).toEqual([expect.stringMatching(/agents\W+1\b/)]);
      await migrateCloudAgents();
      expect(await live(left)).toEqual(["agent active"]);
      expect(told()).toHaveLength(1);
    } finally {
      errors.mockRestore();
    }
  });
});
