import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { z } from "zod";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat, inBrowser } from "./agents/chat-access.test-fixture";
import { aiChatMessages } from "./chat/messages";
import { aiTurnErrorText } from "./chat/turn-error";
import * as chatAsker from "./chat-asker";
import { AiTurnExecutor } from "./executor";
import { drainQueuedMessages } from "./message-queue";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { aiRoutes } from "./routes";
import * as aiSettings from "./settings";
import { aiConversations } from "./store";
import { defineAiTool } from "./tools";
import type { AiRuntimeTool } from "./types";
import { tickAiWakeups } from "./wakeup-tick";
import { aiWakeups } from "./wakeups";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_answer_needs_chat");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../../../scripts/fixtures/authorization-preload");

const MODEL = "mock-answers";
const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
/** The chunks of one answer of the model. */
const chunks = (delta: object, finish: string) =>
  [{ choices: [{ delta: { role: "assistant", ...delta } }] }, { choices: [{ delta: {}, finish_reason: finish }], usage }]
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .concat("data: [DONE]\n\n")
    .join("");
const says = (content: string) => chunks({ content }, "stop");
const calls = (id: string, name: string, args: object) =>
  chunks({ tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");

const survey = {
  title: "Width",
  questions: [{ type: "single", id: "width", label: "How wide?", options: ["3 m", "5 m"].map((label) => ({ value: label, label })) }],
};

/** What starts next: a turn that waits in the queue, or one that waited for a person. */
type From = "queue" | "waiting";
type Chat = Awaited<ReturnType<typeof aiConversations.createConversation>>;

// Between the message and its answer there is time, and the person can lose the chat meanwhile (#7686). Every test lets the
// same thing happen twice, once with the chat and once without it, and counts the requests that reach the model.
suiteFor(
  "database",
  "valkey",
  "nats",
)("an answer begins and goes on only while its person has the chat", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  const people = {} as Record<"anna" | "ben", { id: string; token: string }>;
  let annasKey: { authorization: string };
  let model: ReturnType<typeof Bun.serve>;
  let answers: string[] = [];
  let requests = 0;
  /** Happens while the model works on its next answer. */
  let meanwhile: (() => Promise<void>) | null = null;
  let settings: { mockRestore(): void };

  beforeAll(async () => {
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    for (const name of ["anna", "ben"] as const) {
      const id = await agents.addPerson(`Example ${name}`);
      people[name] = { id, token: await createTestSession(id) };
    }
    annasKey = (await personalApiKeys(people.anna.id, people.anna.token)).full;
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES (${MODEL})`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT ${MODEL}, id FROM entry`;
    model = Bun.serve({
      port: 0,
      fetch: async () => {
        requests++;
        const answer = answers.shift() ?? says("With pleasure.");
        await meanwhile?.();
        return new Response(answer, { headers: { "Content-Type": "text/event-stream" } });
      },
    });
  }, 120_000);
  afterAll(() => {
    model?.stop(true);
  });
  beforeEach(() => {
    answers = [];
    meanwhile = null;
    const profile = aiModelFixture({
      ...{ id: MODEL, modelId: MODEL, providerId: MODEL, model: MODEL },
      provider: "openai-compatible",
      baseURL: `http://localhost:${model?.port}/v1`,
      outputTokenLimit: 4_000,
      contextWindow: 200_000,
    });
    settings = spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
      aiSettingsFixture({ profiles: [profile], assignments: [aiAssignmentFixture("balanced", MODEL)] }),
    );
  });
  afterEach(() => settings?.mockRestore());

  /** A chat that Anna may use through this one grant. Ben stays at the agent. */
  const openChat = async (kind: "team" | "private"): Promise<Chat> => {
    const grants = [people.anna.id, people.ben.id].map((userId) => ({
      principal: { type: "user" as const, userId },
      level: "read" as const,
    }));
    const conversationId =
      kind === "team"
        ? await addChat({ agentId: (await agents.addTeam({ grants })).id })
        : await addChat({ agentId: (await agents.addPrivateChats({ grants })).id, privateTo: people.anna.id });
    const chat = await aiConversations.getConversationUnchecked({ conversationId });
    if (!chat) throw new Error("The prepared chat is missing");
    return chat;
  };
  const annaLoses = async (chat: Chat) => {
    const lost = await sql`DELETE FROM auth.access WHERE user_id = ${people.anna.id}::uuid AND id IN (
      SELECT entry.access_id FROM ai.agent_access entry JOIN ai.conversations chat USING (agent_id) WHERE chat.id = ${chat.id}::uuid) RETURNING id`;
    expect(lost).toHaveLength(1);
  };

  const request = async (sent: { authorization: string }, chat: Chat, method: string, path: string, body?: object) => {
    const response = await aiRoutes.request(`/conversations/${chat.shortId}${path}`, {
      method,
      headers: { ...sent, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  const as = (person: keyof typeof people) => ({ authorization: `Bearer ${people[person].token}` });
  const send = (chat: Chat, text: string, { by = as("anna"), queue }: { by?: { authorization: string }; queue?: true } = {}) =>
    request(by, chat, "POST", "/turns", { key: crypto.randomUUID(), content: [{ type: "text", text }], ...(queue ? { queue } : {}) });
  const activeTurn = async (chat: Chat) => {
    const active = await aiConversations.getActiveTurn({ conversationId: chat.id });
    if (!active) throw new Error("No answer is open");
    return active.turn;
  };
  /** Starts the message that waits first, as the worker of the queue does. */
  const startWaiting = (chat: Chat) =>
    drainQueuedMessages(
      async () => {},
      chat.id,
      async (submission) => submission,
    );
  const claim = async (chat: Chat, from: From) => {
    const target = { conversationId: chat.id, turnId: (await activeTurn(chat)).id };
    const claimed = await aiConversations.claimTurn({
      ...target,
      leaseOwner: "answers",
      leaseMs: 30_000,
      from,
      maxAttempts: 5,
      runBudgetMs: 60_000,
    });
    if (!claimed) throw new Error("Nothing to answer");
    return { ...target, claim: claimed };
  };
  /** Runs the open answer as the worker does, and returns how it ended. */
  const answer = async (chat: Chat, from: From = "queue", tools: readonly AiRuntimeTool[] = []) => {
    const job = await claim(chat, from);
    await new AiTurnExecutor({
      tools,
      leaseOwner: "answers",
      heartbeatMs: 5_000,
      enqueueContinuation: async () => {},
      providerRetryDelaysMs: [1],
      // Core admits an alarm here and gives it an allowance.
      beforeChatTurn: async ({ turnId, runConfig }) => {
        const automation = { codeId: "alarm", ownerKey: "alarm", timeZone: "UTC", codeLimit: 1, ownerLimit: 1 };
        const inferenceBudget = { inputTokens: 200_000, modelCalls: 5, unknownInputTokens: 10_000, automation };
        if (runConfig.wakeup)
          await sql`UPDATE ai.turns SET run_config = run_config || ${JSON.stringify({ inferenceBudget })}::text::jsonb WHERE id = ${turnId}::uuid`;
      },
    }).run({ ...job, signal: new AbortController().signal });
    const turn = await aiConversations.getTurn(job);
    return { status: turn?.status, error: turn?.error ?? null };
  };
  /** A question of Anna with its answer, long enough that a summary of it is shorter. */
  const talked = async (chat: Chat) => {
    await send(chat, "Where is the stand?");
    answers = [says(`In hall 4. ${"The way leads past the north entrance. ".repeat(40)}`)];
    expect(await answer(chat)).toEqual({ status: "completed", error: null });
  };
  /** Two messages of Anna: one is being answered, and the other waits behind it. Then the first answer ends. */
  const waited = async (chat: Chat): Promise<string> => {
    await send(chat, "Where is the stand?");
    const { id } = await send(chat, "And how wide is it?", { queue: true });
    await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat.id}::uuid`;
    return id;
  };

  /** Every way to an answer, up to the moment before it begins or goes on. */
  const ways: Record<string, (chat: Chat) => Promise<From>> = {
    "a new message": async (chat) => {
      await send(chat, "Where is the stand?");
      return "queue";
    },
    "a message of a program of the person": async (chat) => {
      await send(chat, "Where is the stand?", { by: annasKey });
      return "queue";
    },
    "a message that waited": async (chat) => {
      await waited(chat);
      await startWaiting(chat);
      return "queue";
    },
    "a waiting message that the person sends now": async (chat) => {
      const id = await waited(chat);
      // After a stop nothing starts by itself.
      await sql`UPDATE ai.conversations SET queue_held_at = now() WHERE id = ${chat.id}::uuid`;
      await request(as("anna"), chat, "POST", `/queue/${id}/send-now`);
      await startWaiting(chat);
      return "queue";
    },
    "another answer to the same message": async (chat) => {
      await talked(chat);
      const [first] = await aiConversations.listMessages({ conversationId: chat.id });
      await request(as("anna"), chat, "POST", `/messages/${first!.shortId}/retry`, {});
      return "queue";
    },
    "the rest of an answer after a question to the person": async (chat) => {
      await send(chat, "Ask me how wide it is.");
      answers = [calls("load", "load_tools", { names: ["survey"] }), calls("ask", "survey", survey)];
      expect(await answer(chat)).toEqual({ status: "waiting_for_action", error: null });
      const turn = await activeTurn(chat);
      const [card] = await aiConversations.listPendingActionRecords({ conversationId: chat.id, turnId: turn.id });
      await request(as("anna"), chat, "POST", `/turns/${turn.shortId}/actions/${card!.callId}`, {
        type: "tool_result",
        result: { submitted: true, answers: { width: "5 m" } },
      });
      return "waiting";
    },
    "an alarm": async (chat) => {
      const { actor, accessSubject } = await inBrowser(people.anna.id);
      const now = new Date();
      const due = new Date(+now + 60_000);
      const alarm = { at: due.toISOString(), note: "Look after the stand.", timezone: "UTC" };
      await aiWakeups.create(chat.shortId, alarm, { actor, accessSubject }, "en", now);
      await tickAiWakeups(async () => {}, { now: due });
      await startWaiting(chat);
      return "queue";
    },
    "a second attempt after the worker was gone": async (chat) => {
      await send(chat, "Where is the stand?");
      const { turnId } = await claim(chat, "queue");
      await sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${turnId}::uuid`;
      return "queue";
    },
    "a summary of the chat": async (chat) => {
      // The newest question and its answer always stay as they are, so only two of them leave something to sum up.
      await talked(chat);
      await talked(chat);
      await request(as("anna"), chat, "POST", "/compact", {});
      return "queue";
    },
  };
  /** The same words as for a chat whose model is not allowed any more. They tell nobody in the chat about Anna's access. */
  const refused = (way: string) => ({
    status: "failed" as const,
    error:
      way === "a summary of the chat"
        ? aiChatMessages("en").turnErrorReason({ code: "not_allowed" })
        : aiTurnErrorText({ code: "not_allowed" }, "en"),
  });

  test.each(Object.keys(ways))("in the chat of a team: %s", async (way) => {
    for (const loses of [false, true]) {
      const chat = await openChat("team");
      const from = await ways[way]!(chat);
      if (loses) await annaLoses(chat);
      requests = 0;
      const ended = await answer(chat, from);
      expect({ loses, ended, asksTheModel: requests > 0 }).toEqual({
        loses,
        ended: loses ? refused(way) : { status: "completed", error: null },
        asksTheModel: !loses,
      });
    }
  });

  test("in their private chat the person gets every answer while they have the agent, and none after that", async () => {
    for (const way of ["a new message", "a message that waited", "the rest of an answer after a question to the person"])
      for (const loses of [false, true]) {
        const chat = await openChat("private");
        const from = await ways[way]!(chat);
        if (loses) await annaLoses(chat);
        requests = 0;
        const { status } = await answer(chat, from);
        expect({ way, loses, status, asksTheModel: requests > 0 }).toEqual({
          way,
          loses,
          status: loses ? "failed" : "completed",
          asksTheModel: !loses,
        });
      }
  });

  // The model first loads the tool, then it calls it, and then it would write its answer.
  for (const moment of ["the tool runs", "the model asks for the tool"])
    test(`an answer that runs ends with its step when the person loses the chat while ${moment}`, async () => {
      for (const loses of [false, true]) {
        const chat = await openChat("team");
        let measured = 0;
        requests = 0;
        const measure = defineAiTool({
          name: "measure_stand",
          description: "Measures the stand",
          inputSchema: z.strictObject({}),
          outputSchema: z.strictObject({ width: z.string() }),
          approval: "never",
        }).server(async () => {
          if (loses && moment === "the tool runs") await annaLoses(chat);
          measured++;
          return { width: "Five metres" };
        });
        meanwhile = async () => {
          if (loses && moment === "the model asks for the tool" && requests === 2) await annaLoses(chat);
        };
        await send(chat, "How wide is the stand?");
        answers = [calls("load", "load_tools", { names: ["measure_stand"] }), calls("measure", "measure_stand", {})];
        const ended = await answer(chat, "queue", [measure]);
        // A tool that runs already is finished. One that the model only asked for does not start.
        const starts = !loses || moment === "the tool runs";
        expect({ loses, ended, measured, requests }).toEqual({
          loses,
          ended: loses ? refused("a new message") : { status: "completed", error: null },
          measured: starts ? 1 : 0,
          requests: loses ? 2 : 3,
        });
        // What was written until then stays for everybody else.
        // The record of each answer also keeps why it ended. Here only the words and the results of tools count.
        const messages = JSON.stringify((await aiConversations.listMessages({ conversationId: chat.id })).map((entry) => entry.message));
        expect(messages).toContain("How wide is the stand?");
        expect(messages.includes("Five metres")).toBe(starts);
        expect(messages.includes("This answer may not go on.")).toBe(!starts);
        expect(messages.includes("With pleasure.")).toBe(!loses);
      }
    });

  test("a tool of an answer that may not go on opens no card", async () => {
    for (const loses of [false, true]) {
      const chat = await openChat("team");
      requests = 0;
      const book = defineAiTool({
        name: "book_stand",
        description: "Books the stand",
        inputSchema: z.strictObject({}),
        outputSchema: z.strictObject({ booked: z.boolean() }),
        approval: "never",
      }).server(async (_, context) => ({ booked: await context.requestApproval("Book the stand?") }));
      meanwhile = async () => {
        if (loses && requests === 2) await annaLoses(chat);
      };
      await send(chat, "Book the stand.");
      answers = [calls("load", "load_tools", { names: ["book_stand"] }), calls("book", "book_stand", {})];
      const ended = await answer(chat, "queue", [book]);
      const cards = await sql`SELECT action.id FROM ai.pending_actions action JOIN ai.turns turn ON turn.id = action.turn_id
        WHERE turn.conversation_id = ${chat.id}::uuid`;
      expect({ loses, ended, cards: cards.length, requests }).toEqual({
        loses,
        ended: loses ? refused("a new message") : { status: "waiting_for_action", error: null },
        cards: loses ? 0 : 1,
        requests: 2,
      });
    }
  });

  test("an answer fails, and is not refused, when Cloud cannot find out whether its person has the chat", async () => {
    // The question when the answer begins, the one before the model works, and the one before its tool.
    for (const unanswered of [1, 2, 3]) {
      const chat = await openChat("team");
      await send(chat, "Where is the stand?");
      answers = [calls("load", "load_tools", { names: ["survey"] })];
      const mayRead = chatAsker.mayReadChat;
      let questions = 0;
      const question = spyOn(chatAsker, "mayReadChat").mockImplementation(async (input) => {
        if (++questions >= unanswered) throw new Error("Connection closed");
        return mayRead(input);
      });
      try {
        const ended = await answer(chat);
        expect({ unanswered, ended, asked: questions >= unanswered }).toEqual({
          unanswered,
          ended: { status: "failed", error: aiTurnErrorText({ code: "failed" }, "en") },
          asked: true,
        });
      } finally {
        question.mockRestore();
      }
    }
  });

  test("another answer runs for the person who asks for it, also to a message of somebody who lost the chat", async () => {
    const chat = await openChat("team");
    await talked(chat);
    await annaLoses(chat);
    const [first] = await aiConversations.listMessages({ conversationId: chat.id });
    await request(as("ben"), chat, "POST", `/messages/${first!.shortId}/retry`, {});
    expect(await answer(chat)).toEqual({ status: "completed", error: null });
  });

  test("the chat goes on for the others: a message that waits and the next one get their answers", async () => {
    const chat = await openChat("team");
    await send(chat, "Where is the stand?");
    await send(chat, "Who is there today?", { by: as("ben"), queue: true });
    await annaLoses(chat);
    expect(await answer(chat)).toEqual(refused("a new message"));
    await startWaiting(chat);
    expect(await answer(chat)).toEqual({ status: "completed", error: null });
    await send(chat, "And how wide is it?", { by: as("ben") });
    expect(await answer(chat)).toEqual({ status: "completed", error: null });
  });
});
