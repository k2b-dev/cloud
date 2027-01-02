import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as publicAi from "@k2b/cloud/ai";
import { aiConversations, aiWakeups, createAiProvider } from "@k2b/cloud/ai";
import { type AiChatTurnAdmission, enqueueAutomationChatMessage, type QueuedChatSubmission } from "@k2b/cloud/ai/runtime";
import type { RequestAuthority } from "@k2b/cloud/server";
import { accounts, coreSettings } from "@k2b/cloud/services";
import { giveChatTo } from "../../../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { AiTurnExecutor, aiModelFixture, aiSettingsFixture } from "../../../../../scripts/fixtures/code-platform";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { admitCodeChatTurn } from "./ai-chat-budget";
import { validateQueuedChatStart } from "./ai-chat-queue";
import { accountsOf, callersOf } from "./callers.test-fixture";
import { codeSettings } from "./code/settings";

const owner = "5d000000-0000-4000-8000-000000000001";
const other = "5d000000-0000-4000-8000-000000000002";
const now = new Date("2026-11-18T12:00:00Z");
const planned = "2026-11-18T12:01:00.000Z";
const profile = aiModelFixture({
  id: "alarm-admission",
  pricing: { inputPerMillion: 2.5, outputPerMillion: 10 },
  contextWindow: 128_000,
  maxOutputTokens: 4096,
});
const state = aiSettingsFixture({ profiles: [profile] });
const leaseOwner = "alarm-admission-worker";

suiteFor(
  "database",
  "valkey",
  "nats",
)("Core alarm queue and worker admission", () => {
  useTestAppRegistry(["core", "assistant"]);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let budgetSettings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let globalSettings: ReturnType<typeof spyOn<typeof coreSettings, "get">>;
  let selectModel: ReturnType<typeof spyOn<typeof publicAi, "selectAssistantAiModel">>;
  beforeAll(async () => {
    database = await useMigratedDatabase("ai_wakeup_admission");
    for (const id of [owner, other]) await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${id}::uuid,${id},'local','user')`;
  }, 30_000);
  beforeEach(async () => {
    setSystemTime(now);
    await sql`DELETE FROM ai.inference_calls WHERE task='wakeup'`;
    await sql`DELETE FROM code.chat_turn_budgets`;
    await sql`DELETE FROM code.ai_daily_budget`;
    await sql`DELETE FROM ai.conversations WHERE agent_id IN (SELECT id FROM ai.agents WHERE owner_user_id = ${owner}::uuid)`;
    await sql`UPDATE ai.cost_config SET enabled=false,rules='[]',background=NULL WHERE singleton`;
    budgetSettings = spyOn(codeSettings, "get").mockResolvedValue(1);
    globalSettings = spyOn(coreSettings, "get").mockResolvedValue("UTC");
    selectModel = spyOn(publicAi, "selectAssistantAiModel").mockResolvedValue({ id: profile.id });
  });
  afterEach(() => {
    selectModel?.mockRestore();
    globalSettings?.mockRestore();
    budgetSettings?.mockRestore();
    setSystemTime();
  });
  afterAll(async () => {
    await database?.drop();
  });

  const fixture = async (receiptMismatch?: "owner" | "origin" | "hash") => {
    const user = await accounts.users.get({ id: owner });
    if (!user) throw new Error("Alarm owner missing");
    const subject = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: owner } };
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: owner } });
    const alarm = await aiWakeups.create(chat.shortId, { at: planned, note: "Check later", timezone: "UTC" }, subject, "en", now);
    const messageId = crypto.randomUUID();
    const submission: QueuedChatSubmission = {
      conversationId: chat.id,
      modelId: profile.id,
      userMessage: { role: "user", content: [{ type: "text", text: alarm.note }] },
      runConfig: {
        kind: "chat",
        input: alarm.note,
        chatId: chat.shortId,
        actor: subject.actor,
        assistantChat: true,
        writerOrigin: { kind: "wakeup", id: alarm.id, scheduledAt: planned },
        turnTrigger: { kind: "wakeup", id: alarm.id },
        wakeup: { id: alarm.id, scheduledAt: planned, firedAt: planned, snoozes: 0 },
        send: { id: messageId, accountId: owner, keyHash: messageId, requestHash: messageId },
        toolSource: { kind: "default" },
        locale: "en",
      },
    };
    await sql.begin(async (db) => {
      await enqueueAutomationChatMessage(messageId, submission, [{ type: "text", text: alarm.note }], db);
      // Receipts are immutable. Insert the mismatching evidence once, keeping the queue/message ID
      // and every other field valid so both admission boundaries reach the receipt comparison.
      const origin = {
        ...submission.runConfig.writerOrigin,
        ...(receiptMismatch === "origin" ? { scheduledAt: "2026-11-18T13:00:00.000Z" } : {}),
      };
      await db`INSERT INTO ai.chat_send_receipts(id,account_id,operation,key_hash,input_hash,conversation_id,chat_id,origin,turn_trigger,queued_message_id)
        VALUES(${messageId}::uuid,${receiptMismatch === "owner" ? other : owner}::uuid,'ai.chat.send',${messageId},
          ${receiptMismatch === "hash" ? "changed" : messageId},${chat.id}::uuid,${chat.shortId},
          (${JSON.stringify(origin)}::text)::jsonb,(${JSON.stringify(submission.runConfig.turnTrigger)}::text)::jsonb,${messageId}::uuid)`;
    });
    await sql`UPDATE ai.wakeups SET status='done',next_at=NULL,last_message_id=${messageId}::uuid WHERE id=${alarm.id}::uuid`;
    const { turn } = await aiConversations.submitChatTurn({ ...submission, queuedMessageId: messageId });
    await sql`UPDATE ai.turns SET status='running',lease_owner=${leaseOwner},lease_expires_at=clock_timestamp()+interval '1 minute' WHERE id=${turn.id}::uuid`;
    const worker: Parameters<AiChatTurnAdmission>[0] = {
      turnId: turn.id,
      conversationId: chat.id,
      leaseOwner,
      runConfig: submission.runConfig,
      profile,
      signal: new AbortController().signal,
    };
    return { chat, alarm, submission, messageId, worker };
  };
  const validate = (f: Awaited<ReturnType<typeof fixture>>) =>
    sql.begin((db) => validateQueuedChatStart(f.submission, db, state, f.messageId));

  test("queue and worker leave a positive balance unreserved and install technical limits once", async () => {
    const f = await fixture();
    expect((await validate(f)).runConfig.actor).toMatchObject({ kind: "user", user: { id: owner } });
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${f.worker.turnId}::uuid`).toHaveLength(0);
    budgetSettings.mockResolvedValue(0.2);
    await admitCodeChatTurn(f.worker);
    await admitCodeChatTurn(f.worker);
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${f.worker.turnId}::uuid`).toHaveLength(0);
    const saved = await aiConversations.getTurnRunConfig({ conversationId: f.chat.id, turnId: f.worker.turnId });
    expect(saved).toMatchObject({
      inferenceBudget: { modelProfileId: profile.id, modelCalls: 12, automation: { codeId: `wakeup:${f.alarm.id}`, codeLimit: 0.2 } },
    });
  });

  test("deleting an alarm rejects both the queue and worker admission", async () => {
    const f = await fixture();
    await sql`UPDATE ai.wakeups SET status='deleted' WHERE id=${f.alarm.id}::uuid`;
    await expect(validate(f)).rejects.toMatchObject({ code: "source_restricted" });
    await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({ code: "not_allowed" });
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${f.worker.turnId}::uuid`).toHaveLength(0);
  });

  test("only the person in the browser set the alarm: a turn of an account or of the phone is refused at both boundaries", async () => {
    const f = await fixture();
    const user = await accounts.users.get({ id: owner });
    if (!user) throw new Error("Alarm owner missing");
    const { browser, phone } = callersOf(user);
    const as = ({ actor }: RequestAuthority) => {
      const runConfig = { ...f.submission.runConfig, actor };
      return { ...f, submission: { ...f.submission, runConfig }, worker: { ...f.worker, runConfig } };
    };
    const refused = [["phone", phone] as const, ...accountsOf(user)];
    for (const [who, authority] of refused) {
      const turn = as(authority);
      const answers = await Promise.allSettled([validate(turn), admitCodeChatTurn(turn.worker)]);
      expect([who, ...answers]).toMatchObject([
        who,
        { status: "rejected", reason: { code: "source_restricted" } },
        { status: "rejected", reason: { code: "not_allowed" } },
      ]);
    }
    const own = as(browser);
    await validate(own);
    await admitCodeChatTurn(own.worker);
  });

  test.each(["owner", "origin", "hash"] as const)("a changed receipt %s is rejected at both admission boundaries", async (field) => {
    const f = await fixture(field);
    await expect(validate(f)).rejects.toMatchObject({ code: "source_restricted" });
    await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({ code: "not_allowed" });
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${f.worker.turnId}::uuid`).toHaveLength(0);
  });

  test("an alarm in a chat that belongs to somebody else by now starts nothing", async () => {
    const f = await fixture();
    await giveChatTo(f.chat.id, other);
    await expect(validate(f)).rejects.toMatchObject({ code: "chat_unavailable" });
    await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({ code: "not_allowed" });
    await sql`DELETE FROM ai.conversations WHERE id=${f.chat.id}::uuid`;
  });

  test.each(["locked", "expired"] as const)("an alarm of a person who is %s starts nothing", async (state) => {
    const f = await fixture();
    await (state === "locked"
      ? sql`UPDATE auth.users SET status='locked' WHERE id=${owner}::uuid`
      : sql`UPDATE auth.users SET account_expires='2020-01-01T00:00:00Z' WHERE id=${owner}::uuid`);
    try {
      await expect(validate(f)).rejects.toMatchObject({ code: "source_restricted" });
      await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({ code: "not_allowed" });
    } finally {
      await sql`UPDATE auth.users SET status='active',account_expires=NULL WHERE id=${owner}::uuid`;
    }
  });

  // The worker asks at many places whether a person may use the chat. For an alarm, Core has to be the first one: it keeps the
  // alarm, so its owner can catch it up once they have the chat again.
  test.each(["keeps the chat", "lost the chat", "is locked", "is expired"] as const)(
    "the worker asks Core first for an alarm whose owner %s",
    async (state) => {
      const f = await fixture();
      // From here on the worker runs as in production, with the real clock and the real settings.
      setSystemTime();
      globalSettings.mockRestore();
      let requests = 0;
      const model = Bun.serve({
        port: 0,
        fetch: () => {
          requests++;
          const chunks = [
            { choices: [{ delta: { role: "assistant", content: "Good morning." } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
          ];
          return new Response([...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"].join(""), {
            headers: { "Content-Type": "text/event-stream" },
          });
        },
      });
      try {
        await sql`INSERT INTO ai.model_access_resources (model_id) VALUES (${profile.modelId}) ON CONFLICT DO NOTHING`;
        await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
          INSERT INTO ai.model_access (model_id, access_id) SELECT ${profile.modelId}, id FROM entry`;
        await sql`UPDATE ai.turns SET status='queued',lease_owner=NULL,lease_expires_at=NULL WHERE id=${f.worker.turnId}::uuid`;
        if (state === "lost the chat") await giveChatTo(f.chat.id, other);
        if (state === "is locked") await sql`UPDATE auth.users SET status='locked' WHERE id=${owner}::uuid`;
        if (state === "is expired") await sql`UPDATE auth.users SET account_expires='2020-01-01T00:00:00Z' WHERE id=${owner}::uuid`;
        const target = { conversationId: f.chat.id, turnId: f.worker.turnId };
        const claim = await aiConversations.claimTurn({
          ...target,
          leaseOwner,
          leaseMs: 30_000,
          from: "queue",
          maxAttempts: 5,
          runBudgetMs: 60_000,
        });
        if (!claim) throw new Error("The alarm has no turn to run");
        const answering = { ...profile, provider: "openai-compatible" as const, baseURL: `http://127.0.0.1:${model.port}/v1` };
        await new AiTurnExecutor({
          leaseOwner,
          heartbeatMs: 5_000,
          enqueueContinuation: async () => {},
          beforeChatTurn: admitCodeChatTurn,
          validateTurn: async () => ({
            settings: aiSettingsFixture({ profiles: [answering] }),
            resolved: { model: { id: profile.id }, profile: answering, provider: createAiProvider(answering, "test") },
          }),
        }).run({ ...target, claim, signal: new AbortController().signal });
        const [alarm] = await sql<{ status: string; missed_reason: string | null }[]>`
          SELECT status, missed_reason FROM ai.wakeups WHERE id = ${f.alarm.id}::uuid`;
        const reasons = await sql<{ code: string }[]>`
          SELECT meta#>>'{turnError,code}' AS code FROM ai.messages WHERE conversation_id = ${f.chat.id}::uuid AND meta ? 'turnError'`;
        const missed = await sql`
          SELECT 1 FROM ai.messages WHERE conversation_id = ${f.chat.id}::uuid AND meta#>>'{wakeupEvent,kind}' = 'missed'`;
        const keeps = state === "keeps the chat";
        expect({
          turn: (await aiConversations.getTurn(target))?.status,
          reasons: reasons.map(({ code }) => code),
          asksTheModel: requests > 0,
          alarm,
          missed: missed.length,
        }).toEqual({
          turn: keeps ? "completed" : "failed",
          reasons: keeps ? [] : ["not_allowed"],
          asksTheModel: keeps,
          alarm: keeps ? { status: "done", missed_reason: null } : { status: "missed", missed_reason: "access" },
          missed: keeps ? 0 : 1,
        });
      } finally {
        model.stop(true);
        await sql`UPDATE auth.users SET status='active',account_expires=NULL WHERE id=${owner}::uuid`;
        await sql`DELETE FROM ai.conversations WHERE id=${f.chat.id}::uuid`;
        await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.model_access WHERE model_id=${profile.modelId})`;
      }
    },
  );

  test("a worker budget refusal marks the occurrence missed and exposes host_budget_limit", async () => {
    const f = await fixture();
    await validate(f);
    budgetSettings.mockResolvedValue(0.2);
    await sql`INSERT INTO ai.inference_calls (id,kind,task,model_profile_id,provider_model,code_id,automation_owner,cost,lease_expires_at,finished_at)
      VALUES(gen_random_uuid(),'chat','wakeup',${profile.id},'test',${"wakeup:" + f.alarm.id},json_build_array('person',${owner}::text)::text,
        0.2,now(),now())`;
    await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({
      code: "host_budget_limit",
      message: "code_ai_owner_daily_budget_limit",
    });
    expect(
      await sql<
        { status: string; missed_reason: string | null }[]
      >`SELECT status,missed_reason FROM ai.wakeups WHERE id=${f.alarm.id}::uuid`,
    ).toEqual([{ status: "missed", missed_reason: "code_ai_owner_daily_budget_limit" }]);
    expect(
      await sql`SELECT 1 FROM ai.messages WHERE conversation_id=${f.chat.id}::uuid AND meta#>>'{wakeupEvent,kind}'='missed'`,
    ).toHaveLength(1);
  });

  test("lease loss neither marks the alarm missed nor creates a turn reservation", async () => {
    const f = await fixture();
    await sql`UPDATE ai.turns SET lease_owner='replacement-worker' WHERE id=${f.worker.turnId}::uuid`;
    await expect(admitCodeChatTurn(f.worker)).rejects.toMatchObject({ code: "not_allowed" });
    expect(
      await sql<
        { status: string; missed_reason: string | null }[]
      >`SELECT status,missed_reason FROM ai.wakeups WHERE id=${f.alarm.id}::uuid`,
    ).toEqual([{ status: "done", missed_reason: null }]);
    expect(
      await sql`SELECT 1 FROM ai.messages WHERE conversation_id=${f.chat.id}::uuid AND meta#>>'{wakeupEvent,kind}'='missed'`,
    ).toHaveLength(0);
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${f.worker.turnId}::uuid`).toHaveLength(0);
  });
});
