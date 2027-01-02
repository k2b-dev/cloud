import { afterAll, beforeAll, expect, test } from "bun:test";
import { measureSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { approvals } from "../../services/approvals";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { countAiOpenQuestions, listAiOpenQuestions, openQuestionsByAgentSql } from "../open-questions";
import { createAiShortId } from "../short-id";
import { agentsWithWaiting, listAgents } from "./agent-list";
import { prepareAgents } from "./agents.test-fixture";
import { addChat, asAccount, inBrowser, inEveryWay } from "./chat-access.test-fixture";

/** The numbers at the agents are the same set as "Waits for you": an approval waits for one person, a secret for the people of its chat. */
databaseSuite()("what waits for a person at each agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_waiting");
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const turns = new Map<string, string>();
  /** The one turn of a chat that waits. Several things can wait in it. */
  const turnOf = async (chatId: string): Promise<string> => {
    const open = turns.get(chatId);
    if (open) return open;
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config)
      VALUES (${createAiShortId()}, ${chatId}::uuid, 'waiting_for_action', '{"kind":"chat"}'::jsonb) RETURNING id`;
    if (!turn) throw new Error("The prepared turn is missing");
    turns.set(chatId, turn.id);
    return turn.id;
  };
  /** An agent asks this person before it goes on. */
  const addApproval = async (chatId: string, approverUserId: string): Promise<string> => {
    const [turnId, callId] = [await turnOf(chatId), crypto.randomUUID()];
    const request = await approvals.request({
      appId: "mail",
      action: "draft.send",
      requester: { kind: "assistant_turn", appId: "assistant", ref: `${turnId}/${callId}` },
      subjectId: approverUserId,
      approverUserId,
      assurance: "standard",
      sentence: "Send this draft",
      input: {},
      expiresInMs: 600_000,
    });
    if (!request.ok) throw new Error("The prepared approval is missing");
    await sql`INSERT INTO ai.pending_actions (approval_id, conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope)
      VALUES (${request.id}::uuid, ${chatId}::uuid, ${turnId}::uuid, ${callId}, 'approval', 'pending', 'mail.draft.send', '{}'::jsonb, 'draft')`;
    return request.id;
  };
  const addSecret = async (chatId: string): Promise<void> => {
    const turnId = await turnOf(chatId);
    const block = { kind: "tool", name: "code_secret", callId: "secret", status: "awaiting_client" };
    await sql`UPDATE ai.turns SET live_blocks = ${JSON.stringify([block])}::text::jsonb WHERE id = ${turnId}::uuid`;
    await sql`INSERT INTO ai.pending_actions (conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope)
      VALUES (${chatId}::uuid, ${turnId}::uuid, 'secret', 'client_tool', 'pending', 'code_secret', '{"name":"EXAMPLE"}'::jsonb, 'code_secret')`;
  };
  const use = (...people: string[]) => ({
    grants: people.map((userId) => ({ principal: { type: "user" as const, userId }, level: "read" as const })),
  });

  /** What the route answers, and that its numbers add up to the count of "Waits for you". */
  const waitingOf = async (asker: RequestAuthority) => {
    const questions = await listAiOpenQuestions({ asker, locale: "en", timeZone: "UTC" });
    const list = agentsWithWaiting(await listAgents(asker, { locale: "en" }), questions);
    const atAgents = list.agents.reduce((sum, { waiting }) => sum + waiting, 0);
    expect(list.waiting).toBe(questions.count);
    expect(await countAiOpenQuestions(asker)).toBe(questions.count);
    // No agent of the answer is unknown to the list.
    expect(Object.keys(questions.agents ?? {}).filter((id) => !list.agents.some((agent) => agent.id === id))).toEqual([]);
    return {
      agents: Object.fromEntries(list.agents.map(({ name, waiting }) => [name, waiting])),
      withoutAgent: questions.count - atAgents,
      all: questions.count,
    };
  };

  test("two people at the same shared agents have their own numbers, and each sum is the number of Waits for you", async () => {
    const [anna, ben, clara] = [await agents.addPerson("Anna"), await agents.addPerson("Ben"), await agents.addPerson("Clara")];
    const own = await agents.addPersonal(anna, { name: "Gustav" });
    const [team, support] = [
      await agents.addTeam({ name: "Invoices", ...use(anna, ben) }),
      await agents.addPrivateChats({ name: "Support", ...use(anna, ben) }),
    ];
    const old = await addChat({ userId: anna });
    const ownChat = await addChat({ agentId: own.id });
    const teamChats = [await addChat({ agentId: team.id }), await addChat({ agentId: team.id })];
    const privateChat = await addChat({ agentId: support.id, privateTo: anna });

    await addApproval(old, anna);
    await addApproval(ownChat, anna);
    await addApproval(ownChat, anna);
    // At the shared agent two things wait for Anna, one for Ben, and a secret that both of them can give.
    await addApproval(teamChats[0]!, anna);
    await addApproval(teamChats[1]!, anna);
    await addApproval(teamChats[0]!, ben);
    await addSecret(teamChats[1]!);
    await addSecret(privateChat);
    // Clara may not use the agent, so nothing there waits for her, although she was asked.
    await addApproval(teamChats[0]!, clara);

    expect(await waitingOf(await inBrowser(anna))).toEqual({ agents: { Gustav: 2, Invoices: 3, Support: 1 }, withoutAgent: 1, all: 7 });
    expect(await waitingOf(await inBrowser(ben))).toEqual({ agents: { Invoices: 2, Support: 0 }, withoutAgent: 0, all: 2 });
    expect(await waitingOf(await inBrowser(clara))).toEqual({ agents: {}, withoutAgent: 0, all: 0 });

    // A program of Anna counts what she counts.
    for (const [way, request] of Object.entries(await inEveryWay(anna, own.accountId)))
      expect({ way, ...(await waitingOf(request)) }).toEqual({
        way,
        agents: { Gustav: 2, Invoices: 3, Support: 1 },
        withoutAgent: 1,
        all: 7,
      });
  });

  test("with the access its number goes as well, and so do an answer and a locked person", async () => {
    const anna = await agents.addPerson("Anna");
    const [team, other] = [await agents.addTeam({ name: "Invoices", ...use(anna) }), await agents.addTeam({ name: "Stock", ...use(anna) })];
    const [chat, otherChat] = [await addChat({ agentId: team.id }), await addChat({ agentId: other.id })];
    await addApproval(chat, anna);
    await addSecret(chat);
    const answered = await addApproval(otherChat, anna);
    const request = await inBrowser(anna);
    expect(await waitingOf(request)).toEqual({ agents: { Invoices: 2, Stock: 1 }, withoutAgent: 0, all: 3 });

    await approvals.cancel([answered]);
    expect(await waitingOf(request)).toEqual({ agents: { Invoices: 2, Stock: 0 }, withoutAgent: 0, all: 2 });
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${anna}::uuid`;
    expect(await waitingOf(request)).toEqual({ agents: {}, withoutAgent: 0, all: 0 });
    await sql`UPDATE auth.users SET status = 'active' WHERE id = ${anna}::uuid`;
    expect((await waitingOf(request)).all).toBe(2);
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid)`;
    expect(await waitingOf(request)).toEqual({ agents: { Stock: 0 }, withoutAgent: 0, all: 0 });
  });

  test("nothing waits for a service account, whatever waits in the chats of its agent", async () => {
    const anna = await agents.addPerson("Anna");
    const [machine] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES ('Example account', 'standalone') RETURNING id`;
    const team = await agents.addTeam({
      name: "Invoices",
      grants: [
        { principal: { type: "service_account", serviceAccountId: machine!.id }, level: "read" },
        { principal: { type: "user", userId: anna }, level: "read" },
      ],
    });
    const chat = await addChat({ agentId: team.id });
    await addSecret(chat);
    await addApproval(chat, anna);
    expect(await waitingOf(await asAccount(machine!.id))).toEqual({ agents: { Invoices: 0 }, withoutAgent: 0, all: 0 });
    expect((await waitingOf(await inBrowser(anna))).agents).toEqual({ Invoices: 2 });
  });

  test("the number of queries does not grow with the agents, also with 300 of them and 20 groups of which one is in another one", async () => {
    const anna = await agents.addPerson("Anna");
    const request = await inBrowser(anna);
    const groups: string[] = [];
    for (let index = 0; index < 20; index++) {
      const name = `example-${crypto.randomUUID()}`;
      const [group] = await sql<
        { id: string }[]
      >`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
      groups.push(group!.id);
      if (index > 0) await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna}::uuid, ${group!.id}::uuid)`;
    }
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${groups[0]!}::uuid, ${groups[1]!}::uuid)`;
    const read = () => listAiOpenQuestions({ asker: request, locale: "en", timeZone: "UTC" });
    const before = await measureSingleConnectionSql(read);
    const made: string[] = [];
    for (let index = 0; index < 300; index++) {
      const principal = { type: "group" as const, groupId: groups[index % groups.length]! };
      made.push((await agents.addTeam({ name: `Agent ${index}`, grants: [{ principal, level: "read" }] })).id);
    }
    await sql`INSERT INTO ai.conversations (short_id, title, agent_id)
      SELECT 'w' || row_number() OVER (), 'Chat', agent.id FROM ai.agents agent, generate_series(1, 20) n WHERE agent.id IN ${sql(made)}`;
    for (const agentId of made.slice(0, 40)) await addApproval(await addChat({ agentId }), anna);
    await addSecret(await addChat({ agentId: made[0]! }));
    await sql
      .unsafe("ANALYZE ai.agents, ai.agent_access, ai.conversations, ai.pending_actions, ai.turns, auth.access, approvals.requests")
      .simple();

    let questions: Awaited<ReturnType<typeof read>> | undefined;
    const after = await measureSingleConnectionSql(async () => {
      questions = await read();
    });
    expect(after).toHaveLength(before.length);
    expect(questions?.count).toBe(41);
    expect(Object.keys(questions?.agents ?? {})).toHaveLength(40);
    for (const counted of [openQuestionsByAgentSql.approval(anna, request), openQuestionsByAgentSql.secret(request)]) {
      const plan = await sql<{ "QUERY PLAN": string }[]>`EXPLAIN (ANALYZE, COSTS OFF, BUFFERS) ${counted}`;
      const text = plan.map((line) => line["QUERY PLAN"]).join("\n");
      if (process.env.SHOW_AGENT_PLAN) console.log(text);
      // It starts at what waits and looks up the chats of it, never all chats.
      expect(text).not.toContain("Seq Scan on conversations");
    }
  }, 60_000);
});

test("the number of an agent that is gone from the list meanwhile counts nowhere", () => {
  const facts = {
    picture: null,
    kind: "team",
    owned: false,
    privateChats: false,
    threads: true,
    isDefault: false,
    working: false,
  } as const;
  const listed = [{ id: "one", name: "Invoices", ...facts }];
  expect(agentsWithWaiting(listed, { count: 6, agents: { one: 2, gone: 3 } })).toEqual({
    agents: [{ ...listed[0]!, waiting: 2 }],
    waiting: 3,
  });
  expect(agentsWithWaiting([], { count: 1 })).toEqual({ agents: [], waiting: 1 });
});
