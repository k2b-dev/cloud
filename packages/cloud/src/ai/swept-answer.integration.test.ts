import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { z } from "zod";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import type { User } from "../contracts";
import { sql } from "../runtime/clients";
import { approvals } from "../services/approvals";
import { AiTurnExecutor } from "./executor";
import { aiModelAccess } from "./model-access";
import { buildBlocksFromMessages } from "./protocol";
import { createAiProvider } from "./provider";
import { aiConversations } from "./store";
import * as stream from "./stream";
import { defineAiTool } from "./tools";
import type { AiChatTurnRunConfig, AiModelProfile, AiRuntimeTool } from "./types";
import type { validateAiTurnRequest } from "./validate";

/**
 * A person answered a step, and Cloud ended the turn before the model read the answer (#7771). Whoever ends the turn, a
 * worker or the sweep, the chat keeps the answer and the next message gives it to the model. Checked against the real
 * database and the requests that reach a model server of its own.
 */

const MODEL_ID = "mock-swept-answer";
type ModelMessage = { role: string; content?: unknown; tool_calls?: { id: string }[]; tool_call_id?: string };
let server: ReturnType<typeof Bun.serve> | undefined;
let requests: { messages: ModelMessage[] }[] = [];
let answers: object[][] = [];

const say = (text: string) => [
  { choices: [{ delta: { role: "assistant", content: text } }] },
  { choices: [{ delta: {}, finish_reason: "stop" }] },
];
const call = (name: string, args: unknown) => [
  {
    choices: [{ delta: { tool_calls: [{ index: 0, id: "step", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
  },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];
const question = {
  title: "Choose",
  questions: [
    {
      type: "single",
      id: "choice",
      label: "Which one?",
      options: [
        { value: "A", label: "A" },
        { value: "B", label: "B" },
      ],
    },
  ],
};
const answered = { submitted: true, answers: { choice: "A" } };

/** Every effect a tool of this test carried out. */
let effects: string[] = [];
const note = { inputSchema: z.object({ text: z.string() }), outputSchema: z.object({ sent: z.boolean() }) };
const tools: AiRuntimeTool[] = [
  defineAiTool({ ...note, name: "send_note", description: "Cloud asks before the step starts", approval: "once" }).server(async () => {
    effects.push("send_note");
    return { sent: true };
  }),
  defineAiTool({ ...note, name: "publish_note", description: "The step asks twice while it runs", approval: "never" }).server(
    async (_, context) => {
      for (const part of ["first", "second"]) {
        if (!(await context.requestApproval(`Publish the ${part} part?`))) throw new Error(`The person declined the ${part} part.`);
        effects.push(`publish_note ${part}`);
      }
      return { sent: true };
    },
  ),
];

const validateTurn: typeof validateAiTurnRequest = async () => {
  const profile: AiModelProfile = {
    id: MODEL_ID,
    modelId: MODEL_ID,
    providerId: MODEL_ID,
    label: "Mock",
    variantLabel: "Standard",
    description: "",
    icon: { kind: "provider" },
    showInPicker: true,
    provider: "openai-compatible",
    model: "mock",
    enabled: true,
    capabilities: ["tools"],
    dataBoundary: "private",
    baseURL: `http://localhost:${server?.port}/v1`,
  };
  return {
    settings: {
      assignments: [{ slot: "balanced", variantId: MODEL_ID, revision: 1, updatedAt: "2026-10-16T00:00:00.000Z", updatedBy: null }],
      ok: true,
      enabled: true,
      globalInstructions: "",
      localClientInstructions: "",
      compactionInstructions: "",
      maxToolResultChars: 2_000,
      firecrawlConfigured: false,
      profiles: [profile],
    },
    resolved: { model: { id: profile.id }, profile, provider: createAiProvider(profile, "test") },
  };
};

databaseSuite()("an answer the model had not read when its turn ended", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let person: User;
  let conversationId = "";
  let spies: { mockRestore: () => void }[] = [];

  beforeAll(async () => {
    database = await useMigratedDatabase("swept_answer");
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        requests.push((await request.json()) as (typeof requests)[number]);
        const chunks = [...(answers.shift() ?? say("Done")), "[DONE]"];
        return new Response(chunks.map((chunk) => `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`).join(""), {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES ('swept-answer', 'local', 'user', 'Swept Answer', 'swept-answer@example.test') RETURNING id`;
    if (!row) throw new Error("Missing fixture user");
    person = {
      id: row.id,
      uid: "swept-answer",
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Swept",
      sn: "Answer",
      displayName: "Swept Answer",
      mail: "swept-answer@example.test",
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    spies = [
      spyOn(aiModelAccess, "assertAllowed").mockResolvedValue(),
      spyOn(stream, "subscribeAiTurnInterrupts").mockResolvedValue(async () => {}),
    ];
  }, 30_000);
  beforeEach(async () => {
    requests = [];
    answers = [];
    effects = [];
    conversationId = (
      await aiConversations.createConversation({
        asker: { storedPersonId: person.id },
        preloadTools: ["survey", "send_note", "publish_note"],
      })
    ).id;
  });
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    server?.stop(true);
    await database?.drop();
  });

  const submit = async (text: string) => {
    const runConfig: AiChatTurnRunConfig = {
      kind: "chat",
      input: text,
      actor: { kind: "user", user: person },
      locale: "en",
      toolSource: { kind: "default", appTools: false },
    };
    const userMessage = { role: "user" as const, content: [{ type: "text" as const, text }] };
    return (await aiConversations.submitChatTurn({ conversationId, modelId: MODEL_ID, runConfig, userMessage })).turn.id;
  };
  const claimTurn = (turnId: string, from: "queue" | "waiting", leaseOwner = `worker-${crypto.randomUUID()}`) =>
    aiConversations.claimTurn({ conversationId, turnId, leaseOwner, leaseMs: 30_000, from, maxAttempts: 5, runBudgetMs: 60_000 });
  const run = async (turnId: string, from: "queue" | "waiting" = "queue") => {
    const leaseOwner = `worker-${crypto.randomUUID()}`;
    const claim = await claimTurn(turnId, from, leaseOwner);
    if (!claim) throw new Error("Expected a claim");
    await new AiTurnExecutor({
      leaseOwner,
      tools,
      heartbeatMs: 5_000,
      validateTurn,
      enqueueContinuation: async () => {},
      providerRetryDelaysMs: [1, 1],
    }).run({ conversationId, turnId, claim, signal: new AbortController().signal });
  };
  const statusOf = async (turnId: string) => (await aiConversations.getTurn({ conversationId, turnId }))?.status;
  /** Starts a turn whose model calls one tool, and lets it run until it waits for the person. */
  const ask = async (name: string, args: unknown) => {
    answers = [call(name, args)];
    const turnId = await submit("Start");
    await run(turnId);
    expect(await statusOf(turnId)).toBe("waiting_for_action");
    return turnId;
  };
  const pendingCall = async (turnId: string) => {
    const [pending] = await aiConversations.listPendingActionRecords({ conversationId, turnId });
    if (!pending) throw new Error("Missing open step");
    return pending;
  };
  /** Answers the open step as a person does in the chat: an approval is decided where Cloud keeps it, then told to the turn. */
  const reply = async (turnId: string, answer: boolean | object) => {
    const { callId, approvalId } = await pendingCall(turnId);
    if (approvalId)
      expect(await approvals.decide(approvalId, { approved: answer === true }, { userId: person.id, via: "web_session" })).toMatchObject({
        ok: true,
      });
    const event =
      typeof answer === "boolean"
        ? { type: "approval_response" as const, callId, approved: answer }
        : { type: "tool_result" as const, callId, result: answer };
    expect(await aiConversations.resolvePendingTurnAction({ signedInSession: true, conversationId, turnId, callId, event })).not.toBeNull();
  };
  const turnMessages = (turnId: string) => aiConversations.listTurnMessages({ conversationId, loopId: turnId });
  const results = async (turnId: string) => (await turnMessages(turnId)).filter(({ message }) => message.role === "tool_result");
  const step = async (turnId: string) =>
    buildBlocksFromMessages((await turnMessages(turnId)).filter(({ message }) => message.role !== "user")).find(
      (block) => block.kind === "tool",
    );
  const loseWorker = (turnId: string) => sql`UPDATE ai.turns SET lease_expires_at = now() - interval '1 second' WHERE id = ${turnId}::uuid`;
  const passDeadline = (turnId: string) => sql`UPDATE ai.turns SET deadline = now() - interval '1 second' WHERE id = ${turnId}::uuid`;

  const endings = {
    "a worker ends it as failed": async (turnId: string) => {
      const leaseOwner = "worker-fails";
      expect(await claimTurn(turnId, "waiting", leaseOwner)).not.toBeNull();
      const end = { conversationId, turnId, leaseOwner, status: "failed" as const, error: "x", turnError: { code: "failed" as const } };
      expect(await aiConversations.completeTurn(end)).toBe("completed");
      return { status: "failed", code: "failed" };
    },
    "every further attempt is lost": async (turnId: string) => {
      let attempts = 0;
      for (let from: "queue" | "waiting" = "waiting"; await claimTurn(turnId, from); from = "queue") {
        attempts++;
        await loseWorker(turnId);
        await aiConversations.sweepTurns();
      }
      expect(attempts).toBe(5);
      return { status: "failed", code: "interrupted" };
    },
    "its time limit passes": async (turnId: string) => {
      expect(await claimTurn(turnId, "waiting")).not.toBeNull();
      await loseWorker(turnId);
      await passDeadline(turnId);
      await aiConversations.sweepTurns();
      return { status: "failed", code: "time_limit" };
    },
    "no worker takes it up before the wait ends": async (turnId: string) => {
      await passDeadline(turnId);
      await aiConversations.sweepTurns();
      return { status: "aborted", code: "wait_expired" };
    },
  };
  const endingNames = Object.keys(endings) as (keyof typeof endings)[];

  /** Ends the turn, sweeps again, and sends the next message. Returns what the model then reads for the step. */
  const endAndContinue = async (turnId: string, ending: keyof typeof endings) => {
    const expected = await endings[ending](turnId);
    await aiConversations.sweepTurns();
    expect(await statusOf(turnId)).toBe(expected.status as never);
    expect((await turnMessages(turnId)).at(-1)?.meta?.turnError).toMatchObject({ code: expected.code });
    requests = [];
    const next = await submit("Continue");
    await run(next);
    expect(await statusOf(next)).toBe("completed");
    expect(requests).toHaveLength(1);
    const messages = requests[0]?.messages.filter(({ role }) => role !== "system") ?? [];
    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "tool", "user"]);
    expect(messages[2]?.tool_call_id).toBe(messages[1]?.tool_calls?.[0]?.id as string);
    return String(messages[2]?.content);
  };

  for (const ending of endingNames) {
    test(`${ending}: the answer to a question stays and the model reads it`, async () => {
      const turnId = await ask("survey", question);
      await reply(turnId, answered);
      expect(JSON.parse(await endAndContinue(turnId, ending))).toEqual(answered);
      expect((await results(turnId)).map(({ message }) => message.role === "tool_result" && message.result)).toEqual([answered]);
      expect(await step(turnId)).toMatchObject({ status: "completed", result: answered });
    });

    test.each(["send_note", "publish_note"])(`${ending}: a declined %s stays declined and the model reads that`, async (name) => {
      const turnId = await ask(name, { text: "Hello" });
      await reply(turnId, false);
      expect(await endAndContinue(turnId, ending)).toStartWith("User denied this action");
      expect(await results(turnId)).toHaveLength(1);
      expect(await step(turnId)).toMatchObject({ status: "rejected", isError: true });
      expect(effects).toEqual([]);
    });

    test.each(["send_note", "publish_note"])(`${ending}: an approved %s that did not run never looks as if it had`, async (name) => {
      const turnId = await ask(name, { text: "Hello" });
      const { approvalId } = await pendingCall(turnId);
      await reply(turnId, true);
      expect(await endAndContinue(turnId, ending)).toContain("may or may not have run");
      // Nothing can use the approval later: the same step asks again.
      expect(await approvals.get(approvalId as string)).toMatchObject({ status: "cancelled" });
      expect(await results(turnId)).toHaveLength(0);
      expect(await step(turnId)).toMatchObject({ status: "running", approved: true });
      expect(effects).toEqual([]);
    });
  }

  test("a step that asked twice keeps the last answer, and the model hears that an earlier part may have run", async () => {
    const turnId = await ask("publish_note", { text: "Hello" });
    await reply(turnId, true);
    await run(turnId, "waiting");
    expect(effects).toEqual(["publish_note first"]);
    await reply(turnId, false);
    expect(await endAndContinue(turnId, "every further attempt is lost")).toContain("Check any earlier effects");
    expect(await results(turnId)).toHaveLength(1);
    expect(await step(turnId)).toMatchObject({ status: "rejected" });
  });

  test("a question still open after a declined one leaves the step without a result, as before", async () => {
    const turnId = await ask("publish_note", { text: "Hello" });
    const { callId } = await pendingCall(turnId);
    await reply(turnId, false);
    await aiConversations.savePendingTurnAction({
      turnId,
      conversationId,
      callId: callId.replace(/-0$/, "-1"),
      kind: "custom_approval",
      status: "pending",
      name: "publish_note",
      args: {},
      approvalScope: "publish_note",
      allowAlways: false,
      resolvedEvent: null,
    });
    await endings["its time limit passes"](turnId);
    expect(await results(turnId)).toHaveLength(0);
    expect(await step(turnId)).toMatchObject({ status: "running", approved: false });
  });

  test.each([
    ["text_editor", { submitted: true, text: "Edited" }],
    ["code_secret", { configured: true, name: "TOKEN" }],
    ["local_bash", { status: "completed", stdout: "ok" }],
  ])("the result of %s from the person's window or computer stays", async (name, result) => {
    const turnId = await submit("Start");
    expect(await claimTurn(turnId, "queue", "worker")).not.toBeNull();
    await aiConversations
      .createSessionStore({ conversationId, turnId, leaseOwner: "worker" })
      .append({ role: "assistant", content: [{ type: "tool_call", id: "own", name, args: {} }], stopReason: "tool_use" });
    await aiConversations.savePendingTurnAction({
      turnId,
      conversationId,
      callId: "own",
      kind: "client_tool",
      status: "pending",
      name,
      args: {},
      approvalScope: name,
      allowAlways: false,
      resolvedEvent: null,
    });
    await reply(turnId, result);
    await loseWorker(turnId);
    await passDeadline(turnId);
    await aiConversations.sweepTurns();
    await aiConversations.sweepTurns();
    expect((await results(turnId)).map(({ message }) => message)).toEqual([{ role: "tool_result", callId: "own", name, result }]);
  });

  test("a step nobody answered ends as before", async () => {
    const turnId = await ask("survey", question);
    expect(await endAndContinue(turnId, "no worker takes it up before the wait ends")).toContain("may or may not have run");
    expect(await results(turnId)).toHaveLength(0);
    expect(await step(turnId)).toMatchObject({ status: "running" });
  });

  test.each([
    ["survey", question, answered],
    ["send_note", { text: "Hello" }, false],
  ] as const)("a turn the person stopped after they answered %s ends as before", async (name, args, answer) => {
    const turnId = await ask(name, args);
    await reply(turnId, answer);
    await aiConversations.requestTurnAbort({ conversationId, turnId });
    await aiConversations.sweepTurns();
    expect(await statusOf(turnId)).toBe("aborted");
    expect(await results(turnId)).toHaveLength(0);
    expect((await turnMessages(turnId)).at(-1)).toMatchObject({ loopDoneReason: "aborted" });
    expect((await turnMessages(turnId)).at(-1)?.meta?.turnError).toBeUndefined();
  });

  /** Runs `change` in a transaction of another worker that ends only when the sweep waits for it. */
  const whileSweepWaits = async (turnId: string, change: (tx: SQL) => Promise<unknown>) => {
    const writer = new SQL(process.env.DATABASE_URL ?? "", { max: 1 });
    try {
      const { sweep } = await writer.begin(async (tx) => {
        await tx`SELECT id FROM ai.turns WHERE id = ${turnId}::uuid FOR UPDATE`;
        const [own] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        const sweep = aiConversations.sweepTurns();
        for (let waits = false; !waits; ) {
          const [waiting] = await sql`SELECT 1 FROM pg_stat_activity WHERE ${own?.pid ?? 0} = ANY(pg_blocking_pids(pid))`;
          waits = waiting !== undefined;
        }
        await change(tx);
        return { sweep };
      });
      return await sweep;
    } finally {
      await writer.close();
    }
  };
  const answeredAndOverdue = async () => {
    const turnId = await ask("survey", question);
    await reply(turnId, answered);
    expect(await claimTurn(turnId, "waiting", "worker")).not.toBeNull();
    await loseWorker(turnId);
    await passDeadline(turnId);
    return turnId;
  };

  test.each([
    ["finishes", "completed", "status = 'completed', completed_at = now(), lease_owner = NULL, lease_expires_at = NULL"],
    ["takes up", "running", "attempt = attempt + 1, lease_owner = 'other', lease_expires_at = now() + interval '30 seconds'"],
    [
      "suspends",
      "waiting_for_action",
      "status = 'waiting_for_action', lease_owner = NULL, lease_expires_at = NULL, deadline = now() + interval '1 day'",
    ],
  ] as const)("a turn that a worker %s while the sweep runs is left alone", async (_, status, change) => {
    const turnId = await answeredAndOverdue();
    const sweep = await whileSweepWaits(turnId, (tx) => tx.unsafe(`UPDATE ai.turns SET ${change} WHERE id = '${turnId}'`));
    expect(sweep.failed.map((turn) => turn.turnId)).not.toContain(turnId);
    expect(await statusOf(turnId)).toBe(status);
    expect(await results(turnId)).toHaveLength(0);
    expect((await turnMessages(turnId)).at(-1)?.meta?.turnError).toBeUndefined();
  });

  test("a worker that comes back after the sweep ended its turn changes nothing", async () => {
    const turnId = await answeredAndOverdue();
    await aiConversations.sweepTurns();
    const end = { conversationId, turnId, status: "failed" as const, error: "x", turnError: { code: "failed" as const } };
    expect(await aiConversations.completeTurn({ ...end, leaseOwner: "worker" })).toBe("lost");
    expect(await claimTurn(turnId, "queue")).toBeNull();
    expect(await results(turnId)).toHaveLength(1);
    expect((await turnMessages(turnId)).at(-1)?.meta?.turnError).toMatchObject({ code: "time_limit" });
  });

  test("several sweeps and a worker that end the same turn at once keep the answer once", async () => {
    const turnId = await answeredAndOverdue();
    const end = { conversationId, turnId, leaseOwner: "worker", status: "failed" as const, turnError: { code: "failed" as const } };
    const [first, second, worker] = await Promise.all([
      aiConversations.sweepTurns(),
      aiConversations.sweepTurns(),
      aiConversations.completeTurn(end),
    ]);
    const ends = [...first.failed, ...second.failed].filter((turn) => turn.turnId === turnId).length + (worker === "completed" ? 1 : 0);
    expect(ends).toBe(1);
    expect(await results(turnId)).toHaveLength(1);
  });

  test("an answer that Cloud accepts while the sweep ends the turn stays in the chat", async () => {
    const turnId = await ask("survey", question);
    await sql`UPDATE ai.turns SET status = 'running', lease_owner = 'worker' WHERE id = ${turnId}::uuid`;
    await loseWorker(turnId);
    await passDeadline(turnId);
    const { callId } = await pendingCall(turnId);
    const event = JSON.stringify({ type: "tool_result", callId, result: answered });
    const sweep = await whileSweepWaits(
      turnId,
      (tx) => tx`UPDATE ai.pending_actions SET status = 'resolved', resolved_event = ${event}::text::jsonb, resolved_at = now()
        WHERE turn_id = ${turnId}::uuid AND call_id = ${callId} AND status = 'pending'`,
    );
    expect(sweep.failed.map((turn) => turn.turnId)).toContain(turnId);
    expect((await results(turnId)).map(({ message }) => message.role === "tool_result" && message.result)).toEqual([answered]);
  });

  test("a turn that cannot be ended stays whole for the next sweep and does not hold up the others", async () => {
    const broken = await answeredAndOverdue();
    await sql.unsafe(`CREATE FUNCTION ai.reject_answer_fixture() RETURNS trigger AS $$ BEGIN
      IF NEW.conversation_id='${conversationId}'::uuid THEN RAISE EXCEPTION 'fixture'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await sql`CREATE TRIGGER reject_answer_fixture BEFORE INSERT ON ai.messages FOR EACH ROW EXECUTE FUNCTION ai.reject_answer_fixture()`.simple();
    const brokenChat = conversationId;
    try {
      conversationId = (await aiConversations.createConversation({ asker: { storedPersonId: person.id }, preloadTools: ["survey"] })).id;
      const healthy = await answeredAndOverdue();
      const sweep = await aiConversations.sweepTurns();
      expect(sweep.failed.map((turn) => turn.turnId)).toEqual([healthy]);
      expect(await results(healthy)).toHaveLength(1);
    } finally {
      await sql`DROP TRIGGER reject_answer_fixture ON ai.messages`.simple();
      await sql`DROP FUNCTION ai.reject_answer_fixture()`.simple();
    }
    conversationId = brokenChat;
    expect(await statusOf(broken)).toBe("running");
    await aiConversations.sweepTurns();
    expect(await statusOf(broken)).toBe("failed");
    expect(await results(broken)).toHaveLength(1);
  });

  test("a sweep costs one statement more for a turn it ends without an answer, besides its own transaction", async () => {
    await aiConversations.sweepTurns();
    const turnId = await submit("Start");
    const meter = await meterSql();
    try {
      // Nothing to end, the normal case: as many statements as there are kinds of turns to look for.
      expect(await meter.during(async () => void (await aiConversations.sweepTurns()))).toHaveLength(6);
      await sql`UPDATE ai.turns SET attempt = 5 WHERE id = ${turnId}::uuid`;
      const statements = await meter.during(async () => void (await aiConversations.sweepTurns()));
      expect(await statusOf(turnId)).toBe("failed");
      expect(
        statements.filter((statement) => statement.includes("resolved_at,call_id") || statement.includes("SELECT action.*")),
      ).toHaveLength(1);
      expect(statements).toHaveLength(17);
    } finally {
      await meter.close();
    }
  });
});
