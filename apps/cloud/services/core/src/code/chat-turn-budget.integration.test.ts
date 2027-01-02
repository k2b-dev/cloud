import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiConversations } from "@k2b/cloud/ai";
import { AUTOMATION_TURN_BUDGET } from "@k2b/cloud/ai/runtime";
import { accounts } from "@k2b/cloud/services";
import { estimateCost } from "@k2b/nessi";
import { aiModelFixture, beginAiCall, finishAiCall } from "../../../../../../scripts/fixtures/code-platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { admitCodeChatTurn } from "../ai-chat-budget";
import { accountsOf } from "../callers.test-fixture";
import { automationBudget, readCodeAiDay } from "./ai-budget";
import { installCodeChatBudget } from "./chat-turn-budget";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash } from "./store";

const owner = "5a000000-0000-4000-8000-000000000001";
const profile = aiModelFixture({
  id: "turn-budget",
  pricing: { inputPerMillion: 3, outputPerMillion: 6 },
  maxOutputTokens: 1000,
  contextWindow: 128000,
});
const codeId = "c_budget";
const versionId = "5a000000-0000-4000-8000-000000000002";
const runId = "5a000000-0000-4000-8000-000000000003";
const limits = { code: 1, owner: 1, timeZone: "UTC" };
const attempt = (context: Omit<Parameters<typeof beginAiCall>[1], "requestId">) => ({ ...context, requestId: crypto.randomUUID() });
const measured = (input: number, output: number) => ({
  input,
  output,
  cost: estimateCost({ currency: "EUR", inputPerMillion: 3, outputPerMillion: 6 }, { input, output }),
});

suiteFor(
  "database",
  "valkey",
  "nats",
)("Code chat whole-turn budget", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  beforeAll(async () => {
    setSystemTime(new Date("2026-11-15T12:00:00Z"));
    database = await useMigratedDatabase("code_chat_turn_budget");
    settings = spyOn(codeSettings, "get").mockImplementation(async (key) => CODE_SETTINGS[key].default);
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,'chat-budget-owner','local','user')`;
    const hashes = { source: codeSourceHash({}, "code.ts"), sdk: "a".repeat(64), bundle: codeBundleHash("") };
    const manifest = {
      version: 1,
      entry: "code.ts",
      entrypoints: [],
      ai: true,
      policyRows: ["ai_chat_you"],
      permissions: [{ operation: "core.ai.chat.send", target: { type: "core.ai.chat", id: null }, file: "code.ts", line: 1 }],
      hashes,
    };
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title) VALUES(${codeId},'person',${owner}::uuid,'Budget fixture')`;
    await sql`INSERT INTO code.versions(id,code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,source_bytes,bundle_bytes)
      VALUES(${versionId}::uuid,${codeId},1,'{}','',${hashes.source},${hashes.bundle},(${JSON.stringify(manifest)}::text)::jsonb,0,0)`;
    await sql`UPDATE code.codes SET state='active',active_version_id=${versionId}::uuid WHERE id=${codeId}`;
    await sql`INSERT INTO code.version_submissions(version_id,code_id,binding) VALUES(${versionId}::uuid,${codeId},'{}')`;
    await sql`INSERT INTO code.runs(id,code_id,version_id,trigger,entrypoint,state,payload_bytes,calls_limit)
      VALUES(${runId}::uuid,${codeId},${versionId}::uuid,'schedule','fixture','running',1000,10)`;
  });
  afterAll(async () => {
    setSystemTime();
    settings?.mockRestore();
    await database?.drop();
  });

  const turn = async () => {
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: owner } });
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: profile.id,
      userMessage: { role: "user", content: [{ type: "text", text: "Fixture" }] },
      runConfig: { kind: "chat", input: "Fixture", turnTrigger: { kind: "automation", id: "c_budget" } },
    });
    return { turnId: turn.id, conversationId: chat.id };
  };
  const install = (turnId: string, codeId: string, nextProfile = profile, nextLimits = limits) =>
    sql.begin(async (db) => {
      await db`SELECT id FROM ai.turns WHERE id=${turnId}::uuid FOR UPDATE`;
      await installCodeChatBudget({ turnId, codeId, ownerUserId: owner, profile: nextProfile }, db, nextLimits);
    });
  const reset = async () => {
    await sql`UPDATE ai.cost_config SET enabled=false,background=NULL WHERE singleton`;
    await sql`DELETE FROM code.chat_turn_budgets`;
    await sql`DELETE FROM code.ai_daily_budget`;
    await sql`DELETE FROM ai.inference_calls WHERE user_id=${owner}::uuid`;
  };

  const claimed = async (id: string, nextLimits = limits) => {
    const entry = await turn();
    const claim = await aiConversations.claimTurn({
      ...entry,
      leaseOwner: "worker",
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    expect(claim).not.toBeNull();
    await install(entry.turnId, id, profile, nextLimits);
    return entry;
  };

  test("cutover ignores unfinished holds, keeps prior spending, and never counts a settled chat twice", async () => {
    await reset();
    const [period] = await sql<{ day: string; key: string }[]>`SELECT (now() AT TIME ZONE 'UTC')::date::text AS day,
      json_build_array('person',${owner}::uuid)::text AS key`;
    const { day, key } = period!;
    // 0.21 settled direct + 0.1 settled chat + two open holds (0.25 direct + 0.4 chat)
    await sql`INSERT INTO code.ai_daily_budget(day,scope_kind,scope_key,reference_cost) VALUES
      (${day}::date,'code',${codeId},0.96),(${day}::date,'owner',${key},0.96)`;
    await sql`UPDATE code.runs SET ai_reserved_cost=0.25, ai_budget_call=1, ai_budget_day=${day}::date,
      ai_budget_owner_key=${key} WHERE id=${runId}::uuid`;
    try {
      for (const settled of [true, false]) {
        const turnId = crypto.randomUUID();
        await sql`INSERT INTO code.chat_turn_budgets(turn_id,code_id,owner_user_id,owner_key,day,reserved,cost,model_profile_id,settled_at)
          VALUES(${turnId}::uuid,${codeId},${owner}::uuid,${key},${day}::date,0.4,${settled ? 0.1 : null},'legacy',CASE WHEN ${settled} THEN now() END)`;
        await sql`INSERT INTO ai.inference_calls(id,turn_id,code_id,user_id,model_profile_id,kind,task,provider_model,cost,finished_at,lease_expires_at)
          VALUES(${crypto.randomUUID()}::uuid,${turnId}::uuid,${codeId},${owner}::uuid,'legacy','chat','chat','legacy',${settled ? 0.1 : 0.02},now(),now())`;
      }
      const budget = await automationBudget(sql, codeId, owner, limits);
      expect(Number(budget.prior?.code)).toBe(0.33);
      expect(Number(budget.prior?.owner)).toBe(0.33);
      expect((await readCodeAiDay(codeId, limits, sql)).spent).toBe(0.33);
      expect(await sql`SELECT 1 FROM code.ai_daily_budget WHERE reference_cost=0.96`).toHaveLength(2);
    } finally {
      await sql`UPDATE code.runs SET ai_reserved_cost=0,ai_budget_call=NULL,ai_budget_day=NULL,ai_budget_owner_key=NULL WHERE id=${runId}::uuid`;
      await reset();
    }
  });

  test("a positive balance admits two full requests, and a later compaction sees both settled charges", async () => {
    await reset();
    const entry = await claimed(codeId, { ...limits, code: 0.000001 });
    const dispatch = (task: string) =>
      beginAiCall(profile, attempt({ ...entry, kind: task === "chat" ? "chat" : "background", task }), 10, 1000);
    const [chat, tool] = await Promise.all([dispatch("chat"), dispatch("view-image")]);
    expect(chat.maxOutputTokens).toBe(1000);
    expect(tool.maxOutputTokens).toBe(1000);
    expect(await readCodeAiDay(codeId, limits, sql)).toMatchObject({ spent: 0 });
    await finishAiCall(chat.id, measured(10, 20), "ok");
    await finishAiCall(chat.id, measured(999, 999), "ok");
    await finishAiCall(tool.id, measured(10, 2), "aborted", { cancelled: true });
    await expect(dispatch("chat-compaction")).rejects.toMatchObject({ limit: "code_ai_daily_budget_limit" });
    expect(await readCodeAiDay(codeId, limits, sql)).toMatchObject({ spent: 0.000192 });
    expect(await sql`SELECT 1 FROM code.ai_daily_budget`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets`).toHaveLength(0);
    await sql`DELETE FROM ai.conversations WHERE id=${entry.conversationId}::uuid`;
    expect(await readCodeAiDay(codeId, limits, sql)).toMatchObject({ spent: 0.000192 });
  });

  test("estimates consume confirmed totals and unknown costs stay visible without freezing the day", async () => {
    await reset();
    const entry = await claimed(codeId);
    const start = () => beginAiCall(profile, attempt({ ...entry, kind: "chat", task: "chat" }), 20, 1000);
    const a = await start();
    await finishAiCall(a.id, { ...measured(20, 1), estimated: true }, "failed", { firstByteMs: 2 });
    expect(await readCodeAiDay(codeId, limits, sql)).toMatchObject({ spent: 0.000066 });
    const b = await start();
    await finishAiCall(b.id, undefined, "failed");
    expect(await readCodeAiDay(codeId, limits, sql)).toMatchObject({ spent: null });
    const c = await start();
    await finishAiCall(c.id, measured(0, 0), "failed", { notSent: true });
    expect(await sql`SELECT id FROM ai.inference_calls WHERE turn_id=${entry.turnId}::uuid`).toHaveLength(3);
  });

  test("non-text input respects the technical context bound and turn allowance", async () => {
    await reset();
    const entry = await turn();
    await aiConversations.claimTurn({
      ...entry,
      leaseOwner: "file-worker",
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    await install(entry.turnId, codeId);
    const context = { ...entry, kind: "chat" as const, task: "chat" };
    const first = await beginAiCall(profile, attempt(context), 64_001, 1000);
    await finishAiCall(first.id, { input: 64_001, output: 10 }, "ok");
    await expect(beginAiCall(profile, attempt(context), 1, 1000, true)).rejects.toMatchObject({ reason: "input_tokens" });
    await sql`UPDATE ai.inference_calls SET input=64000 WHERE id=${first.id}::uuid`;
    const atLimit = await beginAiCall(profile, attempt(context), 1, 1000, true);
    await finishAiCall(atLimit.id, { input: 128000, output: 10 }, "ok");
  });

  test("actual-model admission fences authority and reports unpriced models as localized host failures", async () => {
    await reset();
    const user = await accounts.users.get({ id: owner });
    if (!user) throw new Error("Missing fixture owner");
    const runConfig = {
      kind: "chat" as const,
      input: "Fixture",
      actor: { kind: "user" as const, user },
      turnTrigger: { kind: "automation" as const, id: codeId },
      codeOrigin: { codeId, runId, title: "Budget fixture", requestId: "fixture", label: "Started by Code" },
    };
    const entry = await turn();
    const leaseOwner = "budget-worker";
    const claim = await aiConversations.claimTurn({
      ...entry,
      leaseOwner,
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    expect(claim).not.toBeNull();
    const input = { ...entry, leaseOwner, runConfig, profile, signal: new AbortController().signal };
    await expect(admitCodeChatTurn({ ...input, leaseOwner: "stale-worker" })).rejects.toThrow("lease");
    await expect(
      admitCodeChatTurn({
        ...input,
        runConfig: { ...runConfig, actor: { kind: "user", user: { ...user, id: "5a000000-0000-4000-8000-000000000099" } } },
      }),
    ).rejects.toThrow("authority");
    await expect(
      admitCodeChatTurn({
        ...input,
        runConfig: { ...runConfig, codeOrigin: { ...runConfig.codeOrigin, runId: "5a000000-0000-4000-8000-000000000099" } },
      }),
    ).rejects.toThrow("authority");
    for (const [who, { actor }] of accountsOf(user)) {
      const [answer] = await Promise.allSettled([admitCodeChatTurn({ ...input, runConfig: { ...runConfig, actor } })]);
      expect([who, answer]).toMatchObject([
        who,
        { status: "rejected", reason: { code: "not_allowed", message: "Code chat authority is no longer available." } },
      ]);
    }
    await sql`UPDATE code.codes SET state='paused' WHERE id=${codeId}`;
    await expect(admitCodeChatTurn(input)).rejects.toThrow("authority");
    await sql`UPDATE code.codes SET state='active' WHERE id=${codeId}`;
    for (const locale of ["de", "en"]) {
      for (const pricing of [undefined, { inputPerMillion: 0, outputPerMillion: 0 }]) {
        await expect(
          admitCodeChatTurn({ ...input, runConfig: { ...runConfig, locale }, profile: { ...profile, pricing } }),
        ).rejects.toMatchObject({
          code: "host_rejected",
          userMessage: expect.stringContaining(locale === "de" ? "Preis" : "price"),
        });
      }
    }
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${entry.turnId}::uuid`).toHaveLength(0);
    await admitCodeChatTurn(input);
    await expect(
      admitCodeChatTurn({ ...input, runConfig: { ...runConfig, locale: "de" }, profile: { ...profile, maxOutputTokens: 2000 } }),
    ).rejects.toMatchObject({
      code: "host_budget_changed",
      userMessage: expect.stringContaining("Modell"),
    });
    expect(
      await sql`SELECT 1 FROM ai.turns WHERE id=${entry.turnId}::uuid AND run_config#>>'{inferenceBudget,automation,codeId}'='c_budget'`,
    ).toHaveLength(1);
  });
  test("deleted source turns cannot dispatch additional inference", async () => {
    await reset();
    const entry = await turn();
    await sql`DELETE FROM ai.conversations WHERE id=${entry.conversationId}::uuid`;
    await expect(beginAiCall(profile, attempt({ ...entry, kind: "chat", task: "chat" }), 10, 1000)).rejects.toThrow("no longer exists");
    expect(await sql`SELECT id FROM ai.inference_calls WHERE turn_id=${entry.turnId}::uuid`).toHaveLength(0);
  });
  test("turn aggregation has an unfiltered turn index", async () => {
    const [index] = await sql<
      { indexdef: string }[]
    >`SELECT indexdef FROM pg_indexes WHERE schemaname='ai' AND indexname='inference_calls_all_turn'`;
    expect(index?.indexdef).toContain("(turn_id)");
    expect(index?.indexdef).not.toContain("WHERE");
  });
  test("nested model attempts share the turn's model slots, pinned model and explicit output ceiling", async () => {
    await reset();
    const entry = await turn();
    const claim = await aiConversations.claimTurn({
      ...entry,
      leaseOwner: "tool-budget",
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    expect(claim).not.toBeNull();
    await install(entry.turnId, "c_nested");
    const meter = await meterSql();
    let ordinary: Awaited<ReturnType<typeof beginAiCall>> | undefined;
    let bounded: Awaited<ReturnType<typeof beginAiCall>> | undefined;
    try {
      expect(
        await meter.during(async () => {
          ordinary = await beginAiCall(profile, attempt({ kind: "chat", task: "chat", userId: owner }), 10, 1000);
        }),
      ).toHaveLength(5);
      expect(
        await meter.during(async () => {
          bounded = await beginAiCall(profile, attempt({ ...entry, kind: "background", task: "view-image" }), 10, 2000);
        }),
      ).toHaveLength(7);
      expect(bounded?.maxOutputTokens).toBe(1000);
    } finally {
      await meter.close();
    }
    if (!ordinary || !bounded) throw new Error("Missing admitted fixture calls");
    await finishAiCall(ordinary.id, measured(10, 1), "ok");
    await finishAiCall(bounded.id, measured(10, 1), "ok");
    const context = { ...entry, kind: "background" as const, task: "view-image" };
    await expect(beginAiCall({ ...profile, id: "unreserved-vision" }, attempt(context), 10, 2000)).rejects.toThrow("outside");
    for (let i = 0; i < AUTOMATION_TURN_BUDGET.modelCalls - 2; i++) {
      const call = await beginAiCall(profile, attempt(context), 10, 2000);
      expect(call.maxOutputTokens).toBe(1000);
      await finishAiCall(call.id, measured(10, 1), "ok");
    }
    const final = await Promise.allSettled([
      beginAiCall(profile, attempt(context), 10, 2000),
      beginAiCall(profile, attempt(context), 10, 2000),
    ]);
    expect(final.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of final) if (result.status === "fulfilled") await finishAiCall(result.value.id, measured(10, 1), "ok");
    expect(await sql`SELECT 1 FROM ai.inference_calls WHERE turn_id=${entry.turnId}::uuid`).toHaveLength(AUTOMATION_TURN_BUDGET.modelCalls);
    await sql`UPDATE ai.turns SET status='completed',completed_at='2026-11-15T12:03:00Z' WHERE id=${entry.turnId}::uuid`;
    expect(await readCodeAiDay("c_nested", limits, sql)).toMatchObject({ spent: 0.000432 });
  });
  test("the turn's output allowance caps each call by what is left, then stops the turn", async () => {
    await reset();
    const entry = await turn();
    const claim = await aiConversations.claimTurn({
      ...entry,
      leaseOwner: "output-budget",
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    expect(claim).not.toBeNull();
    await install(entry.turnId, "c_output");
    const context = { ...entry, kind: "background" as const, task: "view-image" };
    const first = await beginAiCall(profile, attempt(context), 10, 2000);
    expect(first.maxOutputTokens).toBe(1000);
    await finishAiCall(first.id, { input: 10, output: AUTOMATION_TURN_BUDGET.outputTokens - 400 }, "ok");
    const last = await beginAiCall(profile, attempt(context), 10, 2000);
    expect(last.maxOutputTokens).toBe(400);
    await finishAiCall(last.id, { input: 10, output: 400 }, "ok");
    await expect(beginAiCall(profile, attempt(context), 10, 2000)).rejects.toMatchObject({ reason: "output_tokens" });
  });
  test("a turn a person starts keeps the model's own output ceiling, even for a priced model without one", async () => {
    await reset();
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: owner } });
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: profile.id,
      userMessage: { role: "user", content: [{ type: "text", text: "Mine" }] },
      runConfig: { kind: "chat", input: "Mine", turnTrigger: { kind: "person", id: owner } },
    });
    const claim = await aiConversations.claimTurn({
      conversationId: chat.id,
      turnId: turn.id,
      leaseOwner: "person-output",
      leaseMs: 30000,
      from: "queue",
      maxAttempts: 5,
      runBudgetMs: 30000,
    });
    expect(claim).not.toBeNull();
    const context = { kind: "chat" as const, task: "chat", subject: { type: "user" as const, userId: owner }, turnId: turn.id };
    // No automatic allowance: the requested ceiling passes through unchanged.
    const large = await beginAiCall(
      { ...profile, maxOutputTokens: 20_000 },
      attempt(context),
      10,
      AUTOMATION_TURN_BUDGET.maxOutputTokens * 5,
    );
    expect(large.maxOutputTokens).toBe(AUTOMATION_TURN_BUDGET.maxOutputTokens * 5);
    await finishAiCall(large.id, measured(10, 1), "ok");
    const unbounded = await beginAiCall({ ...profile, maxOutputTokens: undefined, outputTokenLimit: undefined }, attempt(context), 10);
    expect(unbounded.maxOutputTokens).toBeUndefined();
    await finishAiCall(unbounded.id, measured(10, 1), "ok");
  });
  test("one owner shares completed costs across Codes and alarms. Pending calls never debit the day", async () => {
    await reset();
    const entry = await claimed(codeId);
    const call = await beginAiCall(profile, attempt({ ...entry, kind: "background", task: "chat-compaction" }), 10, 10);
    const small = { ...limits, owner: 0.00001 };
    await claimed("c_other", small);
    await finishAiCall(call.id, measured(10, 10), "ok");
    for (const id of ["c_later", "wakeup:later"])
      await expect(claimed(id, small)).rejects.toMatchObject({ code: "code_ai_owner_daily_budget_limit" });
  });
  test("resumption refreshes prices but cannot change the approved technical limits or identity", async () => {
    await reset();
    const entry = await claimed(codeId);
    await install(entry.turnId, codeId, { ...profile, pricing: { inputPerMillion: 2, outputPerMillion: 2 } });
    await expect(install(entry.turnId, codeId, { ...profile, maxOutputTokens: 2000 })).rejects.toThrow("changed");
    await expect(install(entry.turnId, "c_other")).rejects.toThrow("changed");
  });
  test("a zero Code limit disables even a free call", async () => {
    await reset();
    const entry = await turn();
    await expect(install(entry.turnId, codeId, { ...profile, pricing: undefined }, { ...limits, code: 0 })).rejects.toThrow(
      "daily_budget_limit",
    );
  });
});
