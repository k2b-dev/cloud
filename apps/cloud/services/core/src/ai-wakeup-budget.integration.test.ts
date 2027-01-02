import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { AiWakeupBudgetError, aiConversations } from "@k2b/cloud/ai";
import { coreSettings } from "@k2b/cloud/services";
import { aiModelFixture } from "../../../../../scripts/fixtures/code-platform";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { checkWakeupChatBudget } from "./ai-chat-budget";
import { CodeChatBudgetError, checkAutomationChatBudget, installCodeChatBudget } from "./code/chat-turn-budget";
import { CODE_AI_DEFAULT_DAILY_BUDGET_USD, CODE_SETTINGS, codeSettings } from "./code/settings";

const owner = "5c000000-0000-4000-8000-000000000001";
const at = new Date("2026-11-18T12:00:00Z");
const limits = { code: CODE_AI_DEFAULT_DAILY_BUDGET_USD, owner: CODE_AI_DEFAULT_DAILY_BUDGET_USD, timeZone: "UTC" };
const profile = aiModelFixture({
  id: "alarm-budget",
  pricing: { inputPerMillion: 2.5, outputPerMillion: 10 },
  contextWindow: 128_000,
  maxOutputTokens: 4096,
});

suiteFor(
  "database",
  "valkey",
  "nats",
)("alarms reuse automation day and turn limits", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let budgetSettings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let globalSettings: ReturnType<typeof spyOn<typeof coreSettings, "get">>;
  beforeAll(async () => {
    setSystemTime(at);
    database = await useMigratedDatabase("ai_wakeup_budget");
    // These service tests do not run Core startup, which registers the setting defaults.
    budgetSettings = spyOn(codeSettings, "get").mockImplementation(async (key) => CODE_SETTINGS[key].default);
    globalSettings = spyOn(coreSettings, "get").mockResolvedValue("UTC");
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,'alarm-budget-owner','local','user')`;
  }, 30_000);
  afterAll(async () => {
    setSystemTime();
    globalSettings?.mockRestore();
    budgetSettings?.mockRestore();
    await database?.drop();
  });

  test("default alarm allowance accepts a standard model and preserves missing-context refusal", async () => {
    const wakeupId = "5c000000-0000-4000-8000-000000000002";
    await sql.begin(async (db) => {
      await expect(checkWakeupChatBudget({ owner, wakeupId, profile, db })).resolves.toBeUndefined();
      await expect(checkWakeupChatBudget({ owner, wakeupId, profile: { ...profile, contextWindow: undefined }, db })).rejects.toMatchObject(
        { code: "code_ai_budget_unknown" },
      );
    });
    expect(new AiWakeupBudgetError("code_ai_budget_unknown").code).toBe("code_ai_budget_unknown");
  });

  test("alarms share the Code owner's day: a waiting turn and a worker see the same confirmed costs", async () => {
    const chat = await aiConversations.createConversation({ asker: { storedPersonId: owner } });
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: profile.id,
      userMessage: { role: "user", content: ["Prüfe die Antwort"] },
      runConfig: { kind: "chat", input: "Prüfe die Antwort", turnTrigger: { kind: "wakeup", id: "alarm" } },
    });
    const admission = { turnId: turn.id, codeId: "wakeup:alarm", ownerUserId: owner, profile };
    await sql.begin((db) => checkAutomationChatBudget(admission, db, limits, at));
    expect(await sql`SELECT 1 FROM code.chat_turn_budgets WHERE turn_id=${turn.id}::uuid`).toHaveLength(0);
    await sql.begin((db) => installCodeChatBudget(admission, db, limits, at));
    await sql.begin((db) => installCodeChatBudget(admission, db, limits, at));
    await sql.begin((db) => checkAutomationChatBudget({ ...admission, codeId: "c_another" }, db, limits, at));
    expect(await sql`SELECT 1 FROM code.ai_daily_budget`).toHaveLength(0);
    await sql`INSERT INTO ai.inference_calls(id,request_id,user_id,model_profile_id,provider_model,turn_id,kind,task,started_at,finished_at,lease_expires_at,code_id,automation_owner,cost,status)
      VALUES(gen_random_uuid(),'alarm/1',${owner}::uuid,'alarm','alarm',${turn.id}::uuid,'chat','chat',${at},${at},${at},${admission.codeId},json_build_array('person',${owner}::text)::text,2,'ok')`;
    for (const id of ["c_another", "wakeup:another"])
      await expect(sql.begin((db) => checkAutomationChatBudget({ ...admission, codeId: id }, db, limits, at))).rejects.toBeInstanceOf(
        CodeChatBudgetError,
      );
    await sql.begin((db) => checkAutomationChatBudget(admission, db, limits, new Date("2026-11-19T12:00:00Z")));
  });
});
