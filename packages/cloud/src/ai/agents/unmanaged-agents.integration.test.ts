import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { agentAccess } from "./agent-access";
import { grantAgentAccess } from "./agent-grants";
import { prepareAgents } from "./agents.test-fixture";
import { asAccount, inBrowser } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import { addAgentManager, listUnmanagedAgents } from "./unmanaged-agents";

type Answer = { ok: true } | { ok: false; error: { status: number; code: string } };
const said = (result: Answer) => (result.ok ? "ok" : `${result.error.status} ${result.error.code}`);
const HAS_MANAGERS = "This agent has managers. Ask one of them to add somebody";

databaseSuite()("an agent that nobody manages any more", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  let count = 0;
  beforeAll(async () => {
    database = await useMigratedDatabase("unmanaged_agents");
  });
  afterEach(() => agents.cleanUp());
  afterAll(async () => {
    await database?.drop();
  });

  const admin = async () => {
    const id = await agents.addPerson("Example admin");
    await sql`UPDATE auth.users SET admin = true WHERE id = ${id}::uuid`;
    return { id, authority: await inBrowser(id) };
  };
  const add = (agent: Pick<Agent, "shortId">, userId: string, by: { id: string; authority: RequestAuthority }) =>
    addAgentManager(
      { shortId: agent.shortId, userId },
      { authority: by.authority, actor: { userId: by.id, uid: "example-admin" }, requestId: null },
    );
  const addGroup = async (parent?: string) => {
    const name = `example-unmanaged-${++count}`;
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    if (parent) await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${group!.id}::uuid)`;
    return group!.id;
  };
  const managedBy = (principal: Principal) => ({ grants: [{ principal, level: "admin" as const }] });
  const listed = async () => (await listUnmanagedAgents()).map((agent) => agent.id);
  const auditOf = (agent: Pick<Agent, "shortId">) =>
    sql`SELECT actor_user_id, target_type, target_label, outcome, metadata FROM audit.events
      WHERE action = 'agent.manager.add' AND target_id = ${agent.shortId}`;

  test("it is one while no person with Manage can sign in, directly or through a group in a group", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const outer = await addGroup();
    const inner = await addGroup(outer);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ben}::uuid, ${inner}::uuid)`;
    const direct = await agents.addTeam(managedBy({ type: "user", userId: anna }));
    const byGroup = await agents.addPrivateChats(managedBy({ type: "group", groupId: outer }));
    const nobody = await agents.addTeam({ name: "Nobody", grants: [{ principal: { type: "user", userId: anna }, level: "read" }] });
    const empty = await agents.addTeam(managedBy({ type: "group", groupId: await addGroup() }));
    await agents.addPersonal(anna);
    const always = [nobody.shortId, empty.shortId];
    expect((await listed()).toSorted()).toEqual(always.toSorted());
    expect(await listUnmanagedAgents()).toContainEqual({ id: nobody.shortId, name: "Nobody", kind: "team" });
    for (const [person, agent] of [
      [anna, direct],
      [ben, byGroup],
    ] as const) {
      for (const change of [sql`status = 'locked'`, sql`account_expires = now() - interval '1 minute'`]) {
        await sql`UPDATE auth.users SET ${change} WHERE id = ${person}::uuid`;
        expect((await listed()).toSorted()).toEqual([...always, agent.shortId].toSorted());
        await sql`UPDATE auth.users SET status = 'active', account_expires = NULL WHERE id = ${person}::uuid`;
        expect((await listed()).toSorted()).toEqual(always.toSorted());
      }
    }
    // A service account in the group is nobody who manages.
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${ben}::uuid`;
    const [account] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Example program ${crypto.randomUUID()}`}, 'standalone') RETURNING id`;
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${account!.id}::uuid, ${inner}::uuid)`;
    expect(await listed()).toContain(byGroup.shortId);
  });

  test("an administrator gives one person Manage, and the audit log names who gave what to whom", async () => {
    const [root, clara] = [await admin(), await agents.addPerson("Clara Example")];
    for (const agent of [await agents.addTeam(), await agents.addPrivateChats()]) {
      const added = await add(agent, clara, root);
      expect(added).toEqual({
        ok: true,
        data: { id: agent.shortId, name: agent.name, kind: agent.privateChats ? "private_chats" : "team" },
      });
      expect(await agentAccess(await inBrowser(clara), agent.id)).toEqual({ level: "manage", reason: null });
      expect(await listed()).not.toContain(agent.shortId);
      const events = await auditOf(agent);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actor_user_id: root.id,
        target_type: "core.agent",
        target_label: agent.name,
        outcome: "allowed",
        metadata: { recipientUserId: clara, recipientUid: expect.stringContaining("agent-person-"), level: "admin" },
      });
      // Only once: somebody manages it now, also for the same administrator.
      expect(await add(agent, root.id, root)).toMatchObject({ ok: false, error: { status: 409, message: HAS_MANAGERS } });
      expect(await auditOf(agent)).toHaveLength(1);
    }
  });

  test("an administrator who takes Manage stands in the audit log too, and a person with Use gets the higher level", async () => {
    const root = await admin();
    const own = await agents.addTeam();
    expect(said(await add(own, root.id, root))).toBe("ok");
    expect((await auditOf(own))[0]).toMatchObject({ actor_user_id: root.id, metadata: { recipientUserId: root.id } });
    const ben = await agents.addPerson();
    const used = await agents.addTeam({ grants: [{ principal: { type: "user", userId: ben }, level: "read" }] });
    expect(said(await add(used, ben, root))).toBe("ok");
    expect(
      await sql`SELECT held.permission FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id WHERE link.agent_id = ${used.id}::uuid`.values(),
    ).toEqual([["admin"]]);
  });

  test("nobody else can do it, and nothing is written", async () => {
    const [root, clara] = [await admin(), await agents.addPerson()];
    const agent = await agents.addTeam();
    const [account] = await sql<
      { id: string }[]
    >`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Example program ${crypto.randomUUID()}`}, 'standalone') RETURNING id`;
    expect(said(await add(agent, clara, { id: clara, authority: await inBrowser(clara) }))).toBe("403 FORBIDDEN");
    expect(said(await add(agent, clara, { id: root.id, authority: await asAccount(account!.id) }))).toBe("403 FORBIDDEN");
    // The request still says administrator, and the role is gone or the account is locked.
    for (const change of [sql`admin = false`, sql`status = 'locked'`, sql`account_expires = now() - interval '1 minute'`]) {
      const late = await admin();
      await sql`UPDATE auth.users SET ${change} WHERE id = ${late.id}::uuid`;
      expect(said(await add(agent, clara, late))).toBe("403 FORBIDDEN");
    }
    expect(await listed()).toEqual([agent.shortId]);
    expect(await auditOf(agent)).toHaveLength(0);
  });

  test("the recipient is a person who can sign in, and the agent a shared one", async () => {
    const [root, locked, clara] = [await admin(), await agents.addPerson(), await agents.addPerson()];
    const [agent, own] = [await agents.addTeam(), await agents.addPersonal(clara)];
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${locked}::uuid`;
    expect(said(await add(agent, locked, root))).toBe("400 BAD_INPUT");
    expect((await add(agent, crypto.randomUUID(), root)).ok).toBe(false);
    for (const shortId of [own.shortId, "nothing"]) expect(said(await add({ shortId }, clara, root))).toBe("404 NOT_FOUND");
    expect(await listed()).toEqual([agent.shortId]);
    expect(await auditOf(agent)).toHaveLength(0);
  });

  test("without its entry in the audit log the change does not happen", async () => {
    const [root, clara] = [await admin(), await agents.addPerson()];
    const agent = await agents.addTeam();
    await sql`CREATE FUNCTION public.example_failure() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'example failure'; END $$ LANGUAGE plpgsql`;
    await sql`CREATE TRIGGER example_failure BEFORE INSERT ON audit.events FOR EACH ROW EXECUTE FUNCTION public.example_failure()`;
    try {
      await expect(add(agent, clara, root)).rejects.toThrow("example failure");
    } finally {
      await sql`DROP FUNCTION public.example_failure() CASCADE`;
    }
    expect(await listed()).toEqual([agent.shortId]);
  });

  test("while the groups of Cloud are being changed, the administrator hears it and nothing is written", async () => {
    const [root, clara] = [await admin(), await agents.addPerson()];
    const agent = await agents.addTeam();
    const group = await addGroup();
    await sql.begin(async (tx) => {
      await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${clara}::uuid, ${group}::uuid)`;
      await expect(add(agent, clara, root)).rejects.toMatchObject({
        status: 409,
        message: "Access permissions are being updated. Try again.",
      });
    });
    expect(await sql`SELECT 1 FROM ai.agent_access WHERE agent_id = ${agent.id}::uuid`).toHaveLength(0);
    expect(await auditOf(agent)).toHaveLength(0);
    expect(said(await add(agent, clara, root))).toBe("ok");
  }, 20_000);

  test("two administrators at the same moment: the second one hears that somebody manages it now", async () => {
    const [root, other, clara] = [await admin(), await admin(), await agents.addPerson()];
    const agent = await agents.addTeam();
    const answers = await inLockOrder(
      (holder) => holder`SELECT 1 FROM ai.agents WHERE id = ${agent.id}::uuid FOR UPDATE`,
      [() => add(agent, clara, root), () => add(agent, other.id, other)],
    );
    expect(answers.map(said)).toEqual(["ok", "409 CONFLICT"]);
    expect(await auditOf(agent)).toHaveLength(1);
    // From here on the normal way is open again.
    expect(
      said(
        await grantAgentAccess(
          { shortId: agent.shortId, principal: { type: "user", userId: other.id }, permission: "admin" },
          { authority: await inBrowser(clara) },
        ),
      ),
    ).toBe("ok");
  });
});
