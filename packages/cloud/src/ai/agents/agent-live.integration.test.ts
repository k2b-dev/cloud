import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { Principal } from "../../contracts/shared";
import * as identityChanges from "../../events/app-access";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { createAccess } from "../../server/services/access";
import { serviceAccounts } from "../../services/service-accounts";
import { createAiShortId } from "../short-id";
import { aiConversations } from "../store";
import { grantAgentAccess, revokeAgentAccess, updateAgentAccess } from "./agent-grants";
import { defaultAgentId, prepareAgents } from "./agents.test-fixture";
import { mayUseSharedAgent, sharedAgentsOf } from "./chat-access";
import { addChat, inBrowser } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import { deleteSharedAgent } from "./shared-agents";

type Told = { key: string; access: boolean; chat: string | null };

databaseSuite()("who is told of a shared agent and its chats", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  let count = 0;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_live");
  });
  afterEach(() => agents.cleanUp());
  afterAll(async () => {
    await database?.drop();
  });

  const person = (userId: string): Principal => ({ type: "user", userId });
  const group = (groupId: string): Principal => ({ type: "group", groupId });
  const addGroup = async (...members: string[]) => {
    const name = `example-live-group-${++count}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    for (const member of members) await join(member, row!.id);
    return row!.id;
  };
  const join = (member: string, groupId: string) =>
    sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member}::uuid, ${groupId}::uuid)`;
  const nest = (child: string, parent: string) =>
    sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
  const caller = async (userId: string) => ({ authority: await inBrowser(userId) });
  /** What the database tells while this runs, without the identity events of Cloud itself. */
  const toldBy = async (run: () => Promise<unknown>): Promise<Told[]> => {
    await sql`DELETE FROM events.outbox`;
    await run();
    return sql<
      Told[]
    >`SELECT payload->>'k' AS key, COALESCE((payload->>'a')::boolean, false) AS access, payload->'d'->>'conversationId' AS chat
      FROM events.outbox WHERE kind = 'live' AND payload->>'k' NOT LIKE 'identity.%' ORDER BY created_at, id`;
  };
  const changed = (agent: Agent): Told => ({ key: `ai.agent:${agent.id}`, access: true, chat: null });
  const shortIdOf = async (chatId: string) => (await sql`SELECT short_id FROM ai.conversations WHERE id = ${chatId}::uuid`.values())[0]![0];

  test("every way to get or lose an agent tells of this agent, once for each transaction", async () => {
    const [anna, ben, clara] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
    const [outer, inner, other] = [await addGroup(), await addGroup(), await addGroup()];
    const agent = await agents.addTeam({
      grants: [
        { principal: person(anna), level: "admin" },
        { principal: group(outer), level: "read" },
      ],
    });
    const neighbour = await agents.addTeam({ grants: [{ principal: group(other), level: "admin" }] });
    const uses = async (userId: string) => (await sharedAgentsOf({ type: "user", userId })).includes(agent.id);
    const give = async () => {
      const access = await createAccess({ principal: person(ben), permission: "read" });
      if (!access.ok) throw new Error(access.error.message);
      await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${agent.id}::uuid, ${access.data.id}::uuid, 'ben')`;
    };
    // Each step: what happens, and whether Ben may use the agent afterwards.
    const steps: [name: string, run: () => Promise<unknown>, benMay: boolean][] = [
      ["a grant of his own", give, true],
      ["another level", async () => sql`UPDATE auth.access SET permission = 'admin' WHERE user_id = ${ben}::uuid`, true],
      ["the grant goes", async () => sql`DELETE FROM auth.access WHERE user_id = ${ben}::uuid`, false],
      ["he joins the group", () => join(ben, outer), true],
      ["he leaves it", async () => sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${ben}::uuid`, false],
      [
        "he joins a group inside it",
        () =>
          sql.begin(async (tx) => {
            await tx`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${outer}::uuid, ${inner}::uuid)`;
            await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${ben}::uuid, ${inner}::uuid)`;
          }),
        true,
      ],
      ["the group inside leaves it", async () => sql`DELETE FROM auth.group_groups_v2 WHERE child_group_id = ${inner}::uuid`, false],
      ["the group inside comes back", () => nest(inner, outer), true],
      ["the group inside is deleted", async () => sql`DELETE FROM auth.groups WHERE id = ${inner}::uuid`, false],
      ["he joins the group again", () => join(ben, outer), true],
      ["the group is deleted", async () => sql`DELETE FROM auth.groups WHERE id = ${outer}::uuid`, false],
    ];
    for (const [name, run, benMay] of steps) {
      expect({ name, told: await toldBy(run) }).toEqual({ name, told: [changed(agent)] });
      expect({ name, benMay: await uses(ben) }).toEqual({ name, benMay });
    }
    await give();
    expect(await toldBy(async () => sql`DELETE FROM auth.users WHERE id = ${ben}::uuid`)).toEqual([changed(agent)]);

    // What concerns neither the agent nor a group of it.
    const lonely = await addGroup();
    expect(await toldBy(() => join(clara, lonely))).toEqual([]);
    expect(await toldBy(() => createAccess({ principal: person(clara), permission: "read" }))).toEqual([]);
    expect(await toldBy(async () => sql`UPDATE auth.access SET permission = permission WHERE user_id = ${anna}::uuid`)).toEqual([]);
    expect(await toldBy(() => join(clara, other))).toEqual([changed(neighbour)]);
  });

  test("the changes in Cloud tell the same: a grant, its level, its end, and the end of the agent", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const by = await caller(anna);
    // Only Core ends an agent.
    using _ = spyOn(connectionState, "connections").mockReturnValue({ ...connectionState.connections(), appId: "core" });
    for (const kind of ["team", "private chats"]) {
      const input = { grants: [{ principal: person(anna), level: "admin" as const }] };
      const agent = kind === "team" ? await agents.addTeam(input) : await agents.addPrivateChats(input);
      const well = async <T>(run: Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>) => {
        const result = await run;
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      };
      const { shortId } = agent;
      let id = "";
      const steps = {
        grant: async () => {
          id = (await well(grantAgentAccess({ shortId, principal: person(ben), permission: "read" }, by))).access.id;
        },
        level: () => well(updateAgentAccess({ shortId, id, permission: "admin" }, by)),
        end: () => well(revokeAgentAccess({ shortId, id }, by)),
        "end of the agent": () => well(deleteSharedAgent({ shortId }, by)),
      };
      for (const [name, run] of Object.entries(steps)) {
        // An open window hears it right after the commit, and not with the next safety scan.
        using woken = spyOn(identityChanges, "wakeIdentityAccessChanged");
        const told = (await toldBy(run)).filter(({ access, key }) => access && !key.startsWith("ai.conversation:"));
        expect({ kind, name, told, woken: woken.mock.calls.length }).toEqual({ kind, name, told: [changed(agent)], woken: 1 });
      }
    }
  });

  test("a sync that writes all members of its groups again tells once of each agent of such a group", async () => {
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const groups = [await addGroup(anna), await addGroup(anna, ben), await addGroup(ben)];
    await nest(groups[1]!, groups[0]!);
    const shared = [
      await agents.addTeam({ grants: [{ principal: group(groups[0]!), level: "admin" }] }),
      await agents.addPrivateChats({ grants: [{ principal: group(groups[1]!), level: "admin" }] }),
    ];
    await agents.addTeam({ grants: [{ principal: person(anna), level: "admin" }] });
    const told = await toldBy(() =>
      sql.begin(async (tx) => {
        const members = await tx`DELETE FROM auth.user_groups_v2 RETURNING user_id, group_id`;
        const nested = await tx`DELETE FROM auth.group_groups_v2 RETURNING parent_group_id, child_group_id`;
        await tx`INSERT INTO auth.user_groups_v2 ${tx(members, "user_id", "group_id")}`;
        await tx`INSERT INTO auth.group_groups_v2 ${tx(nested, "parent_group_id", "child_group_id")}`;
      }),
    );
    const keys = (all: Told[]) => all.map(({ key }) => key).sort();
    expect(keys(told)).toEqual(keys(shared.map(changed)));
    expect(told.every(({ access }) => access)).toBe(true);
  });

  test("the channel asks the rule: the same agents for one person and for many at once", async () => {
    const [anna, ben, clara] = [await agents.addPerson(), await agents.addPerson(), await agents.addPerson()];
    const inner = await addGroup(ben);
    const outer = await addGroup();
    await nest(inner, outer);
    const program = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!program.ok) throw new Error(program.error.message);
    const team = await agents.addTeam({
      grants: [
        { principal: person(anna), level: "admin" },
        { principal: group(outer), level: "read" },
        { principal: { type: "service_account", serviceAccountId: program.data.id }, level: "read" },
      ],
    });
    const support = await agents.addPrivateChats({
      grants: [
        { principal: person(anna), level: "admin" },
        { principal: { type: "authenticated" }, level: "read" },
      ],
    });
    // Her own agent is no shared one: its chats are told under her own key.
    await defaultAgentId(anna);
    const subjects = {
      anna: { type: "user" as const, userId: anna },
      ben: { type: "user" as const, userId: ben },
      clara: { type: "user" as const, userId: clara },
      program: { type: "service_account" as const, serviceAccountId: program.data.id },
    };
    const agentsOf = {
      anna: [team.id, support.id],
      ben: [team.id, support.id],
      clara: [support.id],
      program: [team.id],
    };
    for (const [who, subject] of Object.entries(subjects))
      expect({ who, agents: (await sharedAgentsOf(subject)).sort() }).toEqual({
        who,
        agents: [...agentsOf[who as keyof typeof agentsOf]].sort(),
      });
    for (const agent of [team, support])
      expect(await mayUseSharedAgent(agent.id, Object.values(subjects))).toEqual(
        Object.values(agentsOf).map((ids) => ids.includes(agent.id)),
      );
    expect(await mayUseSharedAgent(await defaultAgentId(anna), Object.values(subjects))).toEqual([false, false, false, false]);
    expect(await mayUseSharedAgent(crypto.randomUUID(), Object.values(subjects))).toEqual([false, false, false, false]);
  });

  describe("a change in a chat", () => {
    /** Everything that changes a chat or a part of it, written the way in which it comes into the tables. */
    const changes: Record<string, (chatId: string) => Promise<unknown>> = {
      title: (chat) => sql`UPDATE ai.conversations SET title = 'Quote for linen' WHERE id = ${chat}::uuid`.execute(),
      done: (chat) => sql`UPDATE ai.conversations SET done = true WHERE id = ${chat}::uuid`.execute(),
      turn: (chat) =>
        sql`INSERT INTO ai.turns (short_id, conversation_id, status) VALUES (${createAiShortId()}, ${chat}::uuid, 'running')`.execute(),
      answer: (chat) => sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat}::uuid`.execute(),
      queue: (chat) =>
        sql`INSERT INTO ai.queued_messages (id, conversation_id, content, submission)
          VALUES (gen_random_uuid(), ${chat}::uuid, '[]'::jsonb, '{}'::jsonb)`.execute(),
      file: (chat) =>
        sql`INSERT INTO ai.files (conversation_id, path, bytes, size, origin)
          VALUES (${chat}::uuid, '/input/invoice.pdf', 'Invoice'::bytea, 7, 'user')`.execute(),
      source: (chat) =>
        sql`INSERT INTO ai.conversation_sources (conversation_id, kind, source_key, title)
          VALUES (${chat}::uuid, 'web', 'https://example.org', 'Example')`.execute(),
    };
    const archive = (chat: string) => sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chat}::uuid`.execute();
    const end = (chat: string) => sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid`.execute();

    test("in a team everybody who may use the agent is told under its key, and nobody under a key of their own", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const team = await agents.addTeam({
        grants: [
          { principal: person(anna), level: "admin" },
          { principal: person(ben), level: "read" },
        ],
      });
      const chat = await addChat({ agentId: team.id });
      const shortId = await shortIdOf(chat);
      for (const [name, change] of Object.entries({ ...changes, archive, end })) {
        const told = (await toldBy(() => change(chat))).filter(({ key }) => !key.startsWith("ai.conversation:"));
        expect({ name, heard: told.length > 0 }).toEqual({ name, heard: true });
        for (const each of told) expect({ name, ...each }).toEqual({ name, key: `ai.agent:${team.id}`, access: false, chat: shortId });
      }
    });

    test("in a private chat only its person is told, and nothing of it goes to the key of the agent", async () => {
      const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
      const support = await agents.addPrivateChats({
        grants: [
          { principal: person(anna), level: "read" },
          { principal: person(ben), level: "admin" },
        ],
      });
      let chat = "";
      const made = await toldBy(async () => {
        chat = await addChat({ agentId: support.id, privateTo: anna });
      });
      const shortId = await shortIdOf(chat);
      expect(made).toEqual([{ key: `u:${anna}`, access: false, chat: shortId }]);
      for (const [name, change] of Object.entries({ ...changes, end })) {
        const told = await toldBy(() => change(chat));
        const [everything] = await sql<{ all: string }[]>`SELECT string_agg(ordering_key || payload::text, ' ') AS all FROM events.outbox`;
        expect({ name, agent: everything!.all.includes(support.id) }).toEqual({ name, agent: false });
        const heard = told.filter(({ key }) => key !== `ai.conversation:${chat}`);
        expect({ name, heard: heard.length > 0 }).toEqual({ name, heard: true });
        for (const each of heard) expect({ name, ...each }).toEqual({ name, key: `u:${anna}`, access: false, chat: shortId });
      }
    });

    test("in a chat of their own only the person is told", async () => {
      const anna = await agents.addPerson();
      const { id, shortId } = await aiConversations.createConversation({ asker: { storedPersonId: anna } });
      for (const [name, change] of Object.entries({ ...changes, archive, end })) {
        const told = (await toldBy(() => change(id))).filter(({ key }) => !key.startsWith("ai.conversation:"));
        expect({ name, heard: told.length > 0 }).toEqual({ name, heard: true });
        for (const each of told) expect({ name, ...each }).toEqual({ name, key: `u:${anna}`, access: false, chat: shortId });
      }
    });
  });
});
