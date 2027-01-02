import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { accessRevision } from "../../server/services/access-revision";
import * as localGroups from "../../services/accounts/local-groups";
import * as localUsers from "../../services/providers/local/users";
import { serviceAccounts } from "../../services/service-accounts";
import { agentAccess } from "./agent-access";
import { grantAgentAccess, listAgentGrants, revokeAgentAccess, updateAgentAccess } from "./agent-grants";
import { prepareAgents } from "./agents.test-fixture";
import { asAccount, inBrowser, inEveryWay } from "./chat-access.test-fixture";
import type { Agent, AgentAccessLevel } from "./contracts";
import { renameAgent } from "./shared-agents";

type Statement = { execute(): Promise<unknown> };
const answerOf = (run: Promise<unknown>) =>
  run.then(
    () => "accepted",
    (error: { errno?: string; constraint?: string; message: string }) => `${error.errno} ${error.constraint ?? error.message}`,
  );
/** What the database says to a statement: `accepted`, or the code with the constraint or the words of the rule. */
const answer = (statement: Statement) => answerOf(statement.execute());
type Answer = { ok: true } | { ok: false; error: { status: number; code: string; message: string } };
const said = (result: Answer) => (result.ok ? "ok" : `${result.error.status} ${result.error.code}`);

const LAST_MANAGER = "23514 ai_agent_access_last_manager";
const RECIPIENT = "23514 ai_agent_access_recipient";
/** A transaction can let the rules that wait for the commit run at once instead. No rule may be easier there. */
const MODES = {
  "at the commit": "",
  "at once": "SET CONSTRAINTS ALL IMMEDIATE",
  "at once, named one by one": "SET CONSTRAINTS ai.agent_manager_kept, ai.agent_access_recipient, auth.agent_access_recipient IMMEDIATE",
};
/** What the database says when these steps are one transaction in this mode. */
const inMode = (mode: string, steps: (tx: SQL) => Promise<unknown>) =>
  answerOf(
    sql.begin(async (tx) => {
      if (mode) await tx.unsafe(mode);
      await steps(tx);
    }),
  );
const TEAM = "team";
const PRIVATE = "private chats";

databaseSuite()("the access to a shared agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  let count = 0;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_grants");
  });
  afterEach(() => agents.cleanUp());
  afterAll(async () => {
    await database?.drop();
  });

  const addGroup = async (...members: string[]) => {
    const name = `example-group-${++count}`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    for (const member of members)
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member}::uuid, ${group!.id}::uuid)`;
    return group!.id;
  };
  const addAccount = async () => {
    const created = await serviceAccounts.createStandalone({ name: `Example program ${++count}` });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.id;
  };
  const person = (userId: string): Principal => ({ type: "user", userId });
  const group = (groupId: string): Principal => ({ type: "group", groupId });
  const manage = (principal: Principal) => ({ principal, level: "admin" as const });
  const use = (principal: Principal) => ({ principal, level: "read" as const });
  const removePerson = (id: string) => localUsers.remove({ id, actor: { userId: crypto.randomUUID(), uid: "example-admin" } });

  /** The ids in `auth.access` of the entries at an agent, in no order. */
  const entriesAt = async (agent: Agent) =>
    (
      await sql<{ access_id: string }[]>`SELECT link.access_id FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
        WHERE link.agent_id = ${agent.id}::uuid`
    ).map((row) => row.access_id);
  /** The entry of a person or a group. */
  const entryOf = async (agent: Agent, holder: string): Promise<string> => {
    const [entry] = await sql<{ id: string }[]>`SELECT held.id FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
      WHERE link.agent_id = ${agent.id}::uuid AND ${holder}::uuid IN (held.user_id, held.group_id)`;
    if (!entry) throw new Error("The entry is missing");
    return entry.id;
  };
  const managersOf = async (agent: Agent) =>
    (
      await sql`SELECT 1 FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
        WHERE link.agent_id = ${agent.id}::uuid AND held.permission = 'admin' AND (held.user_id IS NOT NULL OR held.group_id IS NOT NULL)`
    ).length;

  describe("who can stand in an entry", () => {
    const rows: {
      who: string;
      principal: () => Promise<Principal>;
      level: AgentAccessLevel;
      at: string;
      allowed: boolean;
      says?: string;
      status?: number;
    }[] = [
      ...[TEAM, PRIVATE].flatMap((at) =>
        (["read", "admin"] as const).flatMap((level) => [
          { who: "a person", principal: async () => person(await agents.addPerson()), level, at, allowed: true },
          { who: "a group", principal: async () => group(await addGroup()), level, at, allowed: true },
          {
            who: "all signed-in people",
            principal: async (): Promise<Principal> => ({ type: "authenticated" }),
            level,
            at,
            allowed: level === "read",
            says: "All signed-in people can use an agent",
          },
          {
            who: "a service account",
            principal: async (): Promise<Principal> => ({ type: "service_account", serviceAccountId: await addAccount() }),
            level,
            at,
            allowed: level === "read" && at === TEAM,
            says: at === TEAM ? "A service account can use an agent" : "only people can use it",
          },
          {
            who: "everyone without signing in",
            principal: async (): Promise<Principal> => ({ type: "public" }),
            level,
            at,
            allowed: false,
            says: "cannot be public",
          },
        ]),
      ),
      ...[TEAM, PRIVATE].map((at) => ({
        who: "an account with the rights of its person",
        principal: async (): Promise<Principal> => {
          const owner = await agents.addPerson();
          const key = await serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: owner });
          if (!key.ok) throw new Error(key.error.message);
          return { type: "service_account", serviceAccountId: key.data.id };
        },
        level: "read" as const,
        at,
        allowed: false,
        // Nobody else learns that the account exists and whose it is.
        ...(at === TEAM ? { says: "This service account cannot be added here.", status: 403 } : { says: "only people can use it" }),
      })),
    ];
    const insertEntry = (db: SQL, principal: Principal, level: string) => db<{ id: string }[]>`
      INSERT INTO auth.access (user_id, group_id, service_account_id, authenticated_only, permission) VALUES (
        ${principal.type === "user" ? principal.userId : null}::uuid, ${principal.type === "group" ? principal.groupId : null}::uuid,
        ${principal.type === "service_account" ? principal.serviceAccountId : null}::uuid, ${principal.type === "authenticated"}, ${level})
      RETURNING id`;

    for (const { who, principal, level, at, allowed, says, status = 400 } of rows)
      test(`${who} with ${level === "read" ? "Use" : "Manage"} at an agent with ${at}: ${allowed ? "yes" : "no"}`, async () => {
        const anna = await agents.addPerson();
        const grants = [manage(person(anna))];
        const agent = at === TEAM ? await agents.addTeam({ grants }) : await agents.addPrivateChats({ grants });
        const [bySql, byChange, byFunction] = [await principal(), await principal(), await principal()];

        // Past every function: a new entry, and an entry that changes after it was linked.
        const linked = answerOf(
          sql.begin(async (tx) => {
            const [entry] = await insertEntry(tx, bySql, level);
            await tx`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry!.id}::uuid, 'example')`;
          }),
        );
        expect(await linked).toBe(allowed ? "accepted" : RECIPIENT);
        const ben = await agents.addPerson();
        const [entry] = await insertEntry(sql, person(ben), "read");
        await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry!.id}::uuid, 'changes')`;
        const changed = sql`UPDATE auth.access SET permission = ${level},
          user_id = ${byChange.type === "user" ? byChange.userId : null}::uuid,
          group_id = ${byChange.type === "group" ? byChange.groupId : null}::uuid,
          service_account_id = ${byChange.type === "service_account" ? byChange.serviceAccountId : null}::uuid,
          authenticated_only = ${byChange.type === "authenticated"} WHERE id = ${entry!.id}::uuid`;
        const after = await answer(changed);
        if (allowed) expect(after).toBe("accepted");
        else expect(after).toStartWith("23514 ");

        const granted = await grantAgentAccess(
          { shortId: agent.shortId, principal: byFunction, permission: level },
          { authority: await inBrowser(anna) },
        );
        if (allowed && byFunction.type !== "authenticated")
          expect(granted).toMatchObject({ ok: true, data: { access: { permission: level } } });
        // The same recipient as in the entry above.
        else if (allowed) expect(said(granted)).toBe("409 CONFLICT");
        else expect(granted).toMatchObject({ ok: false, error: { status, message: expect.stringContaining(says!) } });
      });

    /** What `auth.access` holds for a recipient, as SQL. The recipients are ids that the test made itself. */
    const columnsOf = (principal: Principal) => ({
      user_id: principal.type === "user" ? `'${principal.userId}'::uuid` : "NULL::uuid",
      group_id: principal.type === "group" ? `'${principal.groupId}'::uuid` : "NULL::uuid",
      service_account_id: principal.type === "service_account" ? `'${principal.serviceAccountId}'::uuid` : "NULL::uuid",
      authenticated_only: String(principal.type === "authenticated"),
    });
    /** Every way in which an entry that stands at an agent becomes one for this recipient with this level. */
    const waysToChange = (id: string, principal: Principal, level: string): Record<string, string> => {
      const columns = { ...columnsOf(principal), permission: `'${level}'::auth.permission_level` };
      const [names, values] = [Object.keys(columns).join(", "), Object.values(columns).join(", ")];
      const changes = Object.entries(columns)
        .map(([name, value]) => `${name} = ${value}`)
        .join(", ");
      const entry = `id = '${id}'`;
      return {
        "change it": `UPDATE auth.access SET ${changes} WHERE ${entry}`,
        "change every entry of the agent": `UPDATE auth.access SET ${changes} WHERE user_id IS NOT NULL AND id IN (SELECT access_id FROM ai.agent_access
          WHERE agent_id = (SELECT agent_id FROM ai.agent_access WHERE access_id = '${id}')) AND permission = 'read'`,
        "give it a new id and put another one under the old one": `WITH moved AS (UPDATE auth.access SET id = gen_random_uuid() WHERE ${entry} RETURNING 1)
          INSERT INTO auth.access (id, ${names}) SELECT '${id}'::uuid, ${values} FROM moved`,
        "delete it and insert another one under its id": `WITH gone AS (DELETE FROM auth.access WHERE ${entry} RETURNING 1)
          INSERT INTO auth.access (id, ${names}) SELECT '${id}'::uuid, ${values} FROM gone`,
        "insert it again and change it on the conflict": `INSERT INTO auth.access (id, ${names}) VALUES ('${id}'::uuid, ${values})
          ON CONFLICT (id) DO UPDATE SET ${changes}`,
        "merge it": `MERGE INTO auth.access USING (SELECT '${id}'::uuid AS wanted) source ON id = source.wanted
          WHEN MATCHED THEN UPDATE SET ${changes} WHEN NOT MATCHED THEN DO NOTHING`,
        "point the agent to another entry": `WITH other AS (INSERT INTO auth.access (${names}) VALUES (${values}) RETURNING id)
          UPDATE ai.agent_access SET access_id = other.id FROM other WHERE access_id = '${id}'`,
      };
    };
    test("no way to change an entry brings in a recipient that must not stand there, at the commit and at once", async () => {
      const { ben, ways } = { ben: await agents.addPerson(), ways: new Set<string>() };
      for (const at of [TEAM, PRIVATE]) {
        const grants = [manage(person(await agents.addPerson()))];
        const agent = at === TEAM ? await agents.addTeam({ grants }) : await agents.addPrivateChats({ grants });
        for (const row of rows.filter((item) => item.at === at)) {
          const recipient = await row.principal();
          for (const way of Object.keys(waysToChange("", recipient, row.level)))
            for (const [when, mode] of Object.entries(MODES)) {
              const [entry] = await insertEntry(sql, person(ben), "read");
              await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry!.id}::uuid, 'ways')`;
              const said = await inMode(mode, (tx) => tx.unsafe(waysToChange(entry!.id, recipient, row.level)[way]!));
              const what = `${row.who} with ${row.level} at an agent with ${at}: ${way}, ${when}`;
              if (row.allowed) expect(said, what).toBe("accepted");
              // The deleted entry takes its place at the agent along, and the new one has none.
              else if (way.startsWith("delete it"))
                expect(await sql`SELECT 1 FROM ai.agent_access WHERE short_id = 'ways'`, what).toHaveLength(0);
              // The rule about the levels of everybody runs before the one about the agent.
              else expect(said, what).toStartWith("23514 ");
              ways.add(way);
              await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE short_id = 'ways')`;
            }
        }
      }
      expect(ways.size).toBe(7);
    }, 60_000);

    test("an account with Use does not turn into one with all rights of its person", async () => {
      const [anna, program] = [await agents.addPerson(), await addAccount()];
      const agent = await agents.addTeam({
        grants: [manage(person(anna)), use({ type: "service_account", serviceAccountId: program })],
      });
      for (const [when, mode] of Object.entries(MODES))
        expect(
          await inMode(
            mode,
            (tx) => tx`UPDATE auth.service_accounts SET kind = 'user_delegated', account_access = 'owner', owned_by_user_id = ${anna}::uuid,
              delegated_user_id = ${anna}::uuid WHERE id = ${program}::uuid`,
          ),
          when,
        ).toBe(RECIPIENT);
      expect(await entriesAt(agent)).toHaveLength(2);
    });

    test("an account gets Use and turns into one with all rights of its person at the same moment: never both", async () => {
      for (const grantFirst of [true, false]) {
        const [anna, program] = [await agents.addPerson(), await addAccount()];
        const agent = await agents.addTeam({ grants: [manage(person(anna))] });
        const steps = [
          () =>
            answerOf(
              sql.begin(async (tx) => {
                const [entry] = await insertEntry(tx, { type: "service_account", serviceAccountId: program }, "read");
                await tx`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry!.id}::uuid, 'both')`;
                await tx`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR NO KEY UPDATE`;
              }),
            ),
          () =>
            answerOf(
              sql.begin(async (tx) => {
                await tx`UPDATE auth.service_accounts SET kind = 'user_delegated', account_access = 'owner', owned_by_user_id = ${anna}::uuid,
                  delegated_user_id = ${anna}::uuid WHERE id = ${program}::uuid`;
                await tx`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR NO KEY UPDATE`;
              }),
            ),
        ];
        if (!grantFirst) steps.reverse();
        // Both have written their row and wait. Then they commit one after the other.
        const answers = await inLockOrder((holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`, steps);
        expect(
          answers.filter((said) => said === "accepted"),
          `the grant first: ${grantFirst}`,
        ).toHaveLength(1);
      }
    });

    test("an account does not turn into one with all rights of its person in a transaction that cannot see its new Use", async () => {
      const [anna, program] = [await agents.addPerson(), await addAccount()];
      const agent = await agents.addTeam({ grants: [manage(person(anna))] });
      const turn = sql.begin(async (tx) => {
        await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
        await tx`SELECT 1 FROM auth.service_accounts LIMIT 1`;
        await sql.begin(async (other) => {
          const [entry] = await insertEntry(other, { type: "service_account", serviceAccountId: program }, "read");
          await other`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${entry!.id}::uuid, 'unseen')`;
        });
        await tx`UPDATE auth.service_accounts SET kind = 'user_delegated', account_access = 'owner', owned_by_user_id = ${anna}::uuid,
          delegated_user_id = ${anna}::uuid WHERE id = ${program}::uuid`;
      });
      // A rule of Core about the mandates of such an account refuses it for every older view.
      expect(await answerOf(turn)).toStartWith("25000 ");
    });

    test("one statement that adds an account, an agent and an entry gets past none of the rules", async () => {
      const all = (level: string, privateChats: boolean) => sql`
        WITH ids AS (SELECT ${`one-${++count}`}::text AS short_id),
        account AS (INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
            account_access, managed_by_app, managed_for_type, managed_for_id)
          SELECT 'Example', 'resource_bound', 'core', 'agent', short_id, 'core.agent', short_id, 'own', 'core', 'core.agent', short_id FROM ids
          RETURNING id),
        program AS (INSERT INTO auth.service_accounts (name, kind) SELECT ${`Example program ${count}`}, 'standalone' RETURNING id),
        agent AS (INSERT INTO ai.agents (short_id, private_chats, account_id, name)
          SELECT short_id, ${privateChats}, account.id, 'Example' FROM ids, account RETURNING id),
        entry AS (INSERT INTO auth.access (service_account_id, permission) SELECT id, ${level} FROM program RETURNING id)
        INSERT INTO ai.agent_access (agent_id, access_id, short_id) SELECT agent.id, entry.id, 'one' FROM agent, entry`;
      expect(await answer(all("admin", false))).toBe(RECIPIENT);
      expect(await answer(all("read", true))).toBe(RECIPIENT);
      expect(await answer(all("read", false))).toBe("accepted");
      await sql`DELETE FROM ai.agents WHERE name = 'Example' AND short_id LIKE 'one-%'`;
    });
  });

  describe("the last manager", () => {
    const waysToLose = (other: Agent, ben: string, program: string): Record<string, (id: string, db: SQL) => Statement> => ({
      "delete the entry": (id, db) => db`DELETE FROM auth.access WHERE id = ${id}::uuid`,
      "lower the entry": (id, db) => db`UPDATE auth.access SET permission = 'read' WHERE id = ${id}::uuid`,
      "turn it into one for all signed-in people": (id, db) =>
        db`UPDATE auth.access SET user_id = NULL, group_id = NULL, authenticated_only = true, permission = 'read' WHERE id = ${id}::uuid`,
      "turn it into one for a service account": (id, db) =>
        db`UPDATE auth.access SET user_id = NULL, group_id = NULL, service_account_id = ${program}::uuid, permission = 'read' WHERE id = ${id}::uuid`,
      "turn it into one of somebody else with Use": (id, db) =>
        db`UPDATE auth.access SET user_id = ${ben}::uuid, group_id = NULL, permission = 'read' WHERE id = ${id}::uuid`,
      "give it a new id and put another one under the old one": (id, db) =>
        db`WITH moved AS (UPDATE auth.access SET id = gen_random_uuid() WHERE id = ${id}::uuid RETURNING 1)
          INSERT INTO auth.access (id, user_id, permission) SELECT ${id}::uuid, ${ben}::uuid, 'read' FROM moved`,
      "delete it and insert another one under its id": (id, db) =>
        db`WITH gone AS (DELETE FROM auth.access WHERE id = ${id}::uuid RETURNING 1)
          INSERT INTO auth.access (id, user_id, permission) SELECT ${id}::uuid, ${ben}::uuid, 'read' FROM gone`,
      "insert it again and lower it on the conflict": (id, db) =>
        db`INSERT INTO auth.access (id, user_id, permission) VALUES (${id}::uuid, ${ben}::uuid, 'read')
          ON CONFLICT (id) DO UPDATE SET permission = 'read'`,
      "lower it with MERGE": (id, db) =>
        db`MERGE INTO auth.access USING (SELECT ${id}::uuid AS wanted) source ON id = source.wanted
          WHEN MATCHED THEN UPDATE SET permission = 'read' WHEN NOT MATCHED THEN DO NOTHING`,
      "delete it with MERGE": (id, db) =>
        db`MERGE INTO auth.access USING (SELECT ${id}::uuid AS wanted) source ON id = source.wanted
          WHEN MATCHED THEN DELETE WHEN NOT MATCHED THEN DO NOTHING`,
      "lower every entry of its agent": (id, db) =>
        db`UPDATE auth.access SET permission = 'read' WHERE id IN (SELECT access_id FROM ai.agent_access
          WHERE agent_id = (SELECT agent_id FROM ai.agent_access WHERE access_id = ${id}::uuid))`,
      "delete every entry of its agent": (id, db) =>
        db`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access
          WHERE agent_id = (SELECT agent_id FROM ai.agent_access WHERE access_id = ${id}::uuid))`,
      "unlink it": (id, db) => db`DELETE FROM ai.agent_access WHERE access_id = ${id}::uuid`,
      "move it to another agent": (id, db) =>
        db`UPDATE ai.agent_access SET agent_id = ${other.id}::uuid, short_id = 'moved' WHERE access_id = ${id}::uuid`,
    });

    test("no writer takes it away, whether it is a person or a group", async () => {
      const [anna, ben, program] = [await agents.addPerson(), await agents.addPerson(), await addAccount()];
      const other = await agents.addTeam();
      const groupId = await addGroup(anna);
      for (const [holder, last] of [
        [anna, manage(person(anna))],
        [groupId, manage(group(groupId))],
      ] as const) {
        const grants = [last, use(person(ben))];
        for (const agent of [await agents.addTeam({ grants }), await agents.addPrivateChats({ grants })]) {
          const id = await entryOf(agent, holder);
          for (const [what, lose] of Object.entries(waysToLose(other, ben, program))) {
            for (const [when, mode] of Object.entries(MODES))
              expect(await inMode(mode, (tx) => lose(id, tx).execute()), `${what}, ${when}`).toBeOneOf(
                // At once, the rule about the recipient can be the first one to refuse it.
                what.includes("service account") && mode ? [LAST_MANAGER, RECIPIENT] : [LAST_MANAGER],
              );
            // The same in a transaction that says at its start what every other rule wants to hear.
            const later = sql.begin(async (tx) => {
              await tx`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`;
              await lose(id, tx).execute();
              await tx`UPDATE ai.agents SET summary = 'Example' WHERE id = ${agent.id}::uuid`;
            });
            expect(await answerOf(later), what).toBe(LAST_MANAGER);
          }
          // Two of them in one statement: Postgres itself refuses it, or the rule does.
          expect(
            await answer(
              sql`WITH unlinked AS (DELETE FROM ai.agent_access WHERE access_id = ${id}::uuid)
                UPDATE auth.access SET permission = 'read' WHERE id = ${id}::uuid`,
            ),
          ).not.toBe("accepted");
          expect(await managersOf(agent)).toBe(1);
        }
      }
    });

    test("one statement that takes two managers is refused, and one that leaves a manager is not", async () => {
      const [anna, ben, clara] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
      for (const [when, mode] of Object.entries(MODES)) {
        const agent = await agents.addTeam({ grants: [manage(person(anna)), manage(person(ben)), use(person(clara))] });
        const both = `{${await entryOf(agent, anna)},${await entryOf(agent, ben)}}`;
        for (const take of [
          (tx: SQL) => tx`UPDATE auth.access SET permission = 'read' WHERE id = ANY(${both}::uuid[])`,
          (tx: SQL) => tx`DELETE FROM auth.access WHERE id = ANY(${both}::uuid[])`,
          (tx: SQL) => tx`WITH lowered AS (UPDATE auth.access SET permission = 'read' WHERE id = ${both.slice(1, 37)}::uuid)
            DELETE FROM auth.access WHERE id = ${both.slice(38, 74)}::uuid`,
        ])
          expect(await inMode(mode, take), when).toBe(LAST_MANAGER);
        expect(await managersOf(agent)).toBe(2);
        const swap = (
          tx: SQL,
        ) => tx`UPDATE auth.access SET permission = CASE WHEN user_id = ${clara}::uuid THEN 'admin' ELSE 'read' END::auth.permission_level
          WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid)`;
        expect(await inMode(mode, swap), when).toBe("accepted");
        expect(await managersOf(agent)).toBe(1);
      }
    });

    test("an entry that points to another one of its owner takes no manager away unseen", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const agent = await agents.addTeam({ grants: [manage(person(anna))] });
      const [id] = await entriesAt(agent);
      const [weak] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission) VALUES (${ben}::uuid, 'read') RETURNING id`;
      expect(await answer(sql`UPDATE ai.agent_access SET access_id = ${weak!.id}::uuid WHERE access_id = ${id!}::uuid`)).toBe(LAST_MANAGER);
      // First unlinked and then changed, and the other way round, in one transaction.
      for (const steps of [
        (tx: SQL) => [
          tx`DELETE FROM ai.agent_access WHERE access_id = ${id!}::uuid`,
          tx`UPDATE auth.access SET permission = 'read' WHERE id = ${id!}::uuid`,
        ],
        (tx: SQL) => [
          tx`UPDATE auth.access SET permission = 'read' WHERE id = ${id!}::uuid`,
          tx`DELETE FROM ai.agent_access WHERE access_id = ${id!}::uuid`,
          tx`DELETE FROM auth.access WHERE id = ${id!}::uuid`,
        ],
      ])
        expect(
          await answerOf(
            sql.begin(async (tx) => {
              for (const step of steps(tx)) await step;
            }),
          ),
        ).toBe(LAST_MANAGER);
      expect(await managersOf(agent)).toBe(1);
    });

    test("a dialog that saves several changes at once can go through a state in between", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const agent = await agents.addTeam({ grants: [manage(person(anna)), use(person(ben))] });
      const [first, second] = [await entryOf(agent, anna), await entryOf(agent, ben)];
      await sql.begin(async (tx) => {
        await tx`DELETE FROM auth.access WHERE id = ${first}::uuid`;
        await tx`UPDATE auth.access SET permission = 'admin' WHERE id = ${second}::uuid`;
      });
      expect(await managersOf(agent)).toBe(1);
      expect(await answer(sql`UPDATE auth.access SET user_id = ${anna}::uuid WHERE id = ${second}::uuid`)).toBe("accepted");
      expect(await managersOf(agent)).toBe(1);
    });

    test("two people take Manage from each other at the same moment, and one succeeds", async () => {
      for (const serializable of [false, true]) {
        const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
        const agent = await agents.addTeam({ grants: [manage(person(anna)), manage(person(ben))] });
        const ids = [await entryOf(agent, anna), await entryOf(agent, ben)] as const;
        const take = (id: string, how: (tx: SQL) => Statement) => () =>
          answerOf(
            sql.begin(async (tx) => {
              if (serializable) await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
              await tx`SELECT 1 FROM auth.access WHERE id = ${id}::uuid`;
              await how(tx).execute();
            }),
          );
        const answers = await inLockOrder(
          (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
          [
            take(ids[0], (tx) => tx`DELETE FROM auth.access WHERE id = ${ids[0]}::uuid`),
            take(ids[1], (tx) => tx`UPDATE auth.access SET permission = 'read' WHERE id = ${ids[1]}::uuid`),
          ],
        );
        expect(answers[0]).toBe("accepted");
        expect(answers[1]).toBe(serializable ? "40001 could not serialize access due to concurrent update" : LAST_MANAGER);
        expect(await managersOf(agent)).toBe(1);
      }
    });

    test("the same two people through the functions: the second one reads why", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const agent = await agents.addTeam({ grants: [manage(person(anna)), manage(person(ben))] });
      const [asAnna, asBen] = [await inBrowser(anna), await inBrowser(ben)];
      const listed = await listAgentGrants({ shortId: agent.shortId }, { authority: asAnna });
      if (!listed.ok) throw new Error(listed.error.message);
      const idOf = (userId: string) =>
        listed.data.access.find((entry) => entry.principal.type === "user" && entry.principal.userId === userId)!.id;
      const revoke = (id: string, authority: typeof asAnna) => () =>
        revokeAgentAccess({ shortId: agent.shortId, id }, { authority, locale: "en" });
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
        [revoke(idOf(ben), asAnna), revoke(idOf(anna), asBen)],
      );
      // Ben lost the agent before his turn, so it does not exist for him any more.
      expect(answers.map(said)).toEqual(["ok", "404 NOT_FOUND"]);
      for (const [locale, words] of [
        ["en", "The last entry with “Manage” access can't be lowered or removed."],
        ["de", "Der letzte Eintrag mit Zugriff „Verwalten“ kann nicht herabgestuft oder entfernt werden."],
      ] as const)
        for (const change of [
          revokeAgentAccess({ shortId: agent.shortId, id: idOf(anna) }, { authority: asAnna, locale }),
          updateAgentAccess({ shortId: agent.shortId, id: idOf(anna), permission: "read" }, { authority: asAnna, locale }),
        ])
          expect(await change).toMatchObject({
            ok: false,
            error: { code: "LAST_MANAGER", status: 409, message: expect.stringContaining(words) },
          });
    });

    test("a person or a group is removed from Cloud as the last manager, and every other change goes on working", async () => {
      const [mia, tom, ben] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
      const groupId = await addGroup(tom);
      const [byPerson, byGroup] = [
        await agents.addTeam({ grants: [manage(person(mia)), use(person(ben))] }),
        await agents.addPrivateChats({ grants: [manage(group(groupId)), use(person(ben))] }),
      ];
      expect(await removePerson(mia)).toMatchObject({ ok: true });
      expect(await localGroups.remove({ id: groupId })).toMatchObject({ ok: true });
      for (const agent of [byPerson, byGroup]) {
        expect(await managersOf(agent)).toBe(0);
        const entry = await entryOf(agent, ben);
        expect(await sql`SELECT 1 FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid`).toHaveLength(1);
        const clara = await agents.addPerson();
        expect(
          await answerOf(
            sql.begin(async (tx) => {
              const [added] = await tx<
                { id: string }[]
              >`INSERT INTO auth.access (user_id, permission) VALUES (${clara}::uuid, 'read') RETURNING id`;
              await tx`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${added!.id}::uuid, 'later')`;
            }),
          ),
        ).toBe("accepted");
        expect(await answer(sql`DELETE FROM auth.access WHERE id = ${entry}::uuid`)).toBe("accepted");
        expect(await answer(sql`UPDATE ai.agents SET name = 'Other name' WHERE id = ${agent.id}::uuid`)).toBe("accepted");
        expect(await answer(sql`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`)).toBe("accepted");
      }
    });

    test("the removal of a person goes on while somebody changes the same agent, in both orders", async () => {
      for (const removedFirst of [true, false]) {
        const [mia, ben] = [await agents.addPerson(), await agents.addPerson()];
        const agent = await agents.addTeam({ grants: [manage(person(mia)), manage(person(ben))] });
        const ofBen = await entryOf(agent, ben);
        const steps = [
          async () => said((await removePerson(mia)) as Answer),
          () => answer(sql`DELETE FROM auth.access WHERE id = ${ofBen}::uuid`),
        ];
        if (!removedFirst) steps.reverse();
        const answers = await inLockOrder(
          (holder) => holder`SELECT 1 FROM auth.access held JOIN ai.agent_access link ON link.access_id = held.id
            WHERE link.agent_id = ${agent.id}::uuid FOR UPDATE OF held`,
          steps,
        );
        // Whoever comes second sees the first. The removal always succeeds.
        expect(answers[removedFirst ? 0 : 1]).toBe("ok");
        expect([LAST_MANAGER, "accepted"]).toContain(answers[removedFirst ? 1 : 0]!);
        expect(await sql`SELECT 1 FROM auth.users WHERE id = ${mia}::uuid`).toHaveLength(0);
      }
    });
  });

  describe("the functions", () => {
    test("a manager gives, changes and takes access, and the list is one for the access dialog", async () => {
      const [anna, ben] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
      const agent = await agents.addTeam({ grants: [manage(person(anna))] });
      const caller = { authority: await inBrowser(anna), locale: "en" };
      const { shortId } = agent;
      const granted = await grantAgentAccess({ shortId, principal: person(ben), permission: "read" }, caller);
      if (!granted.ok) throw new Error(granted.error.message);
      expect(granted.data.access).toMatchObject({ principal: person(ben), permission: "read", displayName: "Ben Example" });
      expect(said(await grantAgentAccess({ shortId, principal: person(ben), permission: "admin" }, caller))).toBe("409 CONFLICT");
      const { id } = granted.data.access;
      expect(said(await updateAgentAccess({ shortId, id, permission: "admin" }, caller))).toBe("ok");
      const listed = await listAgentGrants({ shortId }, caller);
      if (!listed.ok) throw new Error(listed.error.message);
      expect(listed.data.access.map(({ displayName, permission }) => [displayName, permission])).toEqual([
        ["Anna Example", "admin"],
        ["Ben Example", "admin"],
      ]);
      const seen = listed.data.revision;
      expect(seen).toBe(accessRevision(listed.data.access));
      // Each change answers what is there after it, so the same person goes on without reading the list again.
      const lowered = await updateAgentAccess({ shortId, id, permission: "read", expectedRevision: seen }, caller);
      if (!lowered.ok) throw new Error(lowered.error.message);
      const added = await grantAgentAccess(
        { shortId, principal: { type: "authenticated" }, permission: "read", expectedRevision: lowered.data.revision },
        caller,
      );
      if (!added.ok) throw new Error(added.error.message);
      const removed = await revokeAgentAccess({ shortId, id: added.data.access.id, expectedRevision: added.data.revision }, caller);
      expect(removed).toEqual(lowered);
      // What the person saw before is not what is there now.
      for (const late of [
        updateAgentAccess({ shortId, id, permission: "admin", expectedRevision: seen }, caller),
        revokeAgentAccess({ shortId, id, expectedRevision: seen }, caller),
        grantAgentAccess({ shortId, principal: { type: "authenticated" }, permission: "read", expectedRevision: seen }, caller),
      ])
        expect(said(await late)).toBe("409 CONFLICT");
      expect(said(await revokeAgentAccess({ shortId, id }, caller))).toBe("ok");
      expect(said(await revokeAgentAccess({ shortId, id }, caller))).toBe("404 NOT_FOUND");
      expect(await entriesAt(agent)).toHaveLength(1);
      expect(await sql`SELECT 1 FROM auth.access WHERE user_id = ${ben}::uuid`).toHaveLength(0);
    });

    test("an account of a person with rights of its own gets Use while this person manages the agent", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const agent = await agents.addTeam({ grants: [manage(person(anna)), manage(person(ben))] });
      const own = await serviceAccounts.createOwnOfPerson({ name: "Example program", userId: anna, createdBy: anna });
      if (!own.ok) throw new Error(own.error.message);
      const principal: Principal = { type: "service_account", serviceAccountId: own.data.id };
      const { shortId } = agent;
      const asBen = { authority: await inBrowser(ben) };
      const granted = await grantAgentAccess({ shortId, principal, permission: "read" }, { authority: await inBrowser(anna) });
      expect(granted).toMatchObject({ ok: true, data: { access: { permission: "read" } } });
      const levelOf = async () => (await agentAccess(await asAccount(own.data.id), agent.id)).level;
      expect(await levelOf()).toBe("use");
      const before = await listAgentGrants({ shortId }, asBen);
      if (!before.ok) throw new Error(before.error.message);
      const ofAnna = before.data.access.find((entry) => entry.principal.type === "user" && entry.principal.userId === anna)!;
      expect(said(await updateAgentAccess({ shortId, id: ofAnna.id, permission: "read" }, asBen))).toBe("ok");
      expect(await levelOf()).toBe("none");
      const resting = async () => {
        const listed = await listAgentGrants({ shortId }, asBen);
        return listed.ok
          ? listed.data.access.filter((entry) => entry.principal.type === "service_account").map((entry) => entry.atRest ?? false)
          : [];
      };
      expect(await resting()).toEqual([true]);
      // Without any access of Anna the entry of her account goes too.
      expect(said(await revokeAgentAccess({ shortId, id: ofAnna.id }, asBen))).toBe("ok");
      expect(await resting()).toEqual([]);
      expect(await levelOf()).toBe("none");
      // Anna manages the agent again, and only she can add her account again.
      expect(said(await grantAgentAccess({ shortId, principal: person(anna), permission: "admin" }, asBen))).toBe("ok");
      const byAnna = { authority: await inBrowser(anna) };
      expect(said(await grantAgentAccess({ shortId, principal, permission: "read" }, asBen))).toBe("403 ACCOUNT_NOT_AVAILABLE");
      expect(await resting()).toEqual([]);
      expect(said(await grantAgentAccess({ shortId, principal, permission: "read" }, byAnna))).toBe("ok");
      expect(await resting()).toEqual([false]);
      expect(await levelOf()).toBe("use");

      // Anna manages the agent through a group now. Her account rests until she adds it again, and Ben cannot do that either.
      const team = await grantAgentAccess({ shortId, principal: group(await addGroup(anna)), permission: "admin" }, asBen);
      expect(said(team)).toBe("ok");
      const after = await listAgentGrants({ shortId }, asBen);
      if (!after.ok) throw new Error(after.error.message);
      const herself = after.data.access.find((entry) => entry.principal.type === "user" && entry.principal.userId === anna)!;
      expect(said(await updateAgentAccess({ shortId, id: herself.id, permission: "read" }, asBen))).toBe("ok");
      expect([await resting(), await levelOf()]).toEqual([[true], "none"]);
      expect(said(await grantAgentAccess({ shortId, principal, permission: "read" }, asBen))).toBe("403 ACCOUNT_NOT_AVAILABLE");
      expect([await resting(), await levelOf()]).toEqual([[true], "none"]);
      expect(said(await grantAgentAccess({ shortId, principal, permission: "read" }, byAnna))).toBe("ok");
      expect([await resting(), await levelOf()]).toEqual([[false], "use"]);
      // More than "Use" is for people and groups, also when Anna asks for her own account.
      const raised = (await listAgentGrants({ shortId }, byAnna)) as Extract<Awaited<ReturnType<typeof listAgentGrants>>, { ok: true }>;
      const entry = raised.data.access.find((item) => item.principal.type === "service_account")!;
      expect(said(await updateAgentAccess({ shortId, id: entry.id, permission: "admin" }, byAnna))).toBe("400 BAD_INPUT");
      expect(await levelOf()).toBe("use");
    });

    test("whoever manages an agent learns nothing about the accounts of somebody else", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const { shortId } = await agents.addTeam({ grants: [manage(person(anna)), manage(person(ben))] });
      const made = async (created: ReturnType<typeof serviceAccounts.createUserDelegated>) => {
        const account = await created;
        if (!account.ok) throw new Error(account.error.message);
        return account.data.id;
      };
      const own = await made(serviceAccounts.createOwnOfPerson({ name: "Example program", userId: anna, createdBy: anna }));
      const key = await made(serviceAccounts.createUserDelegated({ name: "Example key", delegatedUserId: anna }));
      const stopped = await addAccount();
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${stopped}::uuid`;
      const add = async (serviceAccountId: string, who: string) =>
        grantAgentAccess(
          { shortId, principal: { type: "service_account", serviceAccountId }, permission: "read" },
          { authority: await inBrowser(who) },
        );
      const unknown = await add(crypto.randomUUID(), ben);
      expect(said(unknown)).toBe("403 ACCOUNT_NOT_AVAILABLE");
      for (const id of [own, key, stopped]) expect(await add(id, ben)).toEqual(unknown);
      // Anna hears why her key needs no access of its own, and her program gets it.
      expect(said(await add(key, anna))).toBe("403 ACCOUNT_USES_RIGHTS_OF_ITS_PERSON");
      expect(said(await add(own, anna))).toBe("ok");
    });

    test("only a person who manages the agent changes it, and nobody for them", async () => {
      const [anna, ben, tom] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
      const own = await agents.addPersonal(anna);
      const program = await addAccount();
      const groupId = await addGroup(anna);
      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${program}::uuid, ${groupId}::uuid)`;
      const agent = await agents.addTeam({ grants: [manage(group(groupId)), use(person(ben))] });
      const { shortId } = agent;
      const entry = (await sql<{ short_id: string }[]>`SELECT short_id FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid`)[0]!
        .short_id;
      const { browser, phone, ...others } = await inEveryWay(anna, own.accountId);
      const tried = async (authority: typeof browser) =>
        (
          await Promise.all([
            listAgentGrants({ shortId }, { authority }),
            grantAgentAccess({ shortId, principal: person(tom), permission: "read" }, { authority }),
            updateAgentAccess({ shortId, id: entry, permission: "read" }, { authority }),
            revokeAgentAccess({ shortId, id: entry }, { authority }),
            renameAgent({ shortId, name: "Taken over", revision: agent.revision }, { authority }),
          ])
        ).map(said);
      for (const [way, authority] of Object.entries({ ...others, "a service account in the group": await asAccount(program) }))
        expect(new Set(await tried(authority)), way).toEqual(new Set(["403 ONLY_IN_PERSON"]));
      expect(new Set(await tried(await inBrowser(ben)))).toEqual(new Set(["403 FORBIDDEN"]));
      expect(new Set(await tried(await inBrowser(tom)))).toEqual(new Set(["404 NOT_FOUND"]));
      expect(await sql`SELECT name FROM ai.agents WHERE id = ${agent.id}::uuid`.values()).toEqual([[agent.name]]);
      expect(await entriesAt(agent)).toHaveLength(2);
      for (const authority of [browser, phone]) expect((await listAgentGrants({ shortId }, { authority })).ok).toBe(true);
    });

    test("an agent of a person answers everybody like an agent that does not exist, its owner and their programs too", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const own = await agents.addPersonal(anna);
      const answers = async (shortId: string, authority: Awaited<ReturnType<typeof inBrowser>>) =>
        Promise.all([
          listAgentGrants({ shortId }, { authority, locale: "de" }),
          grantAgentAccess({ shortId, principal: person(ben), permission: "read" }, { authority, locale: "de" }),
          updateAgentAccess({ shortId, id: "example", permission: "read" }, { authority, locale: "de" }),
          revokeAgentAccess({ shortId, id: "example" }, { authority, locale: "de" }),
        ]);
      for (const [way, authority] of Object.entries({ ...(await inEveryWay(anna, own.accountId)), stranger: await inBrowser(ben) })) {
        const missing = await answers("zzzzzz", authority);
        expect(new Set(missing.map(said)), way).toEqual(new Set(["404 NOT_FOUND"]));
        expect(await answers(own.shortId, authority), way).toEqual(missing);
      }
      expect(await entriesAt(own)).toHaveLength(0);
    });
  });
});
