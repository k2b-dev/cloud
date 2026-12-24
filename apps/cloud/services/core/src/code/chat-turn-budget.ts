import type { AiModelProfile } from "@k2b/cloud/ai";
import { AUTOMATION_TURN_BUDGET, exhaustedAutomationBudget } from "@k2b/cloud/ai/runtime";
import { hasBillableAiPricing } from "@k2b/cloud/shared";
import type { SQL } from "bun";
import { automationBudget, type DailyLimits } from "./ai-budget";

export class CodeChatBudgetError extends Error {
  constructor(
    readonly code: "code_ai_budget_unknown" | "code_ai_budget_changed" | "code_ai_daily_budget_limit" | "code_ai_owner_daily_budget_limit",
  ) {
    super(code);
  }
}

export function codeChatCallOutputTokens(profile: Pick<AiModelProfile, "maxOutputTokens" | "outputTokenLimit">) {
  return Math.min(profile.maxOutputTokens ?? profile.outputTokenLimit ?? Infinity, AUTOMATION_TURN_BUDGET.maxOutputTokens);
}

/** A file may consume the entire context. Only catalog limits bound that technical risk. */
export function assertCodeChatContext(profile: Pick<AiModelProfile, "pricing" | "contextWindow">) {
  if (
    hasBillableAiPricing(profile.pricing) &&
    (!Number.isSafeInteger(profile.contextWindow) || !profile.contextWindow || profile.contextWindow <= 0)
  )
    throw new CodeChatBudgetError("code_ai_budget_unknown");
}

type Admission = { turnId: string; codeId: string; ownerUserId: string; profile: AiModelProfile };

export async function checkAutomationChatBudget(input: Admission, db: SQL, limits: DailyLimits, at?: Date) {
  assertCodeChatContext(input.profile);
  const budget = await automationBudget(db, input.codeId, input.ownerUserId, limits, at);
  const exhausted = await exhaustedAutomationBudget(db, budget, at);
  if (exhausted === "code_ai_owner_daily_budget_limit" || exhausted === "code_ai_daily_budget_limit")
    throw new CodeChatBudgetError(exhausted);
  return budget;
}

/** Caller holds the worker lease. Resuming may refresh spending limits but cannot
 * change the approved identity, model, context or technical output ceiling. */
export async function installCodeChatBudget(input: Admission, db: SQL, limits: DailyLimits, at?: Date) {
  const automation = await checkAutomationChatBudget(input, db, limits, at);
  const budget = {
    automation,
    modelProfileId: input.profile.id,
    contextWindow: input.profile.contextWindow,
    maxOutputTokens: codeChatCallOutputTokens(input.profile),
    outputTokens: AUTOMATION_TURN_BUDGET.outputTokens,
    inputTokens: AUTOMATION_TURN_BUDGET.inputTokens,
    modelCalls: AUTOMATION_TURN_BUDGET.modelCalls,
    unknownInputTokens: input.profile.contextWindow ?? AUTOMATION_TURN_BUDGET.unknownInputTokens,
  };
  const rows = await db`
    UPDATE ai.turns SET run_config=jsonb_set(run_config,'{inferenceBudget}',(${JSON.stringify(budget)}::text)::jsonb)
    WHERE id=${input.turnId}::uuid AND (
      NOT(run_config ? 'inferenceBudget') OR (
        run_config#>>'{inferenceBudget,modelProfileId}'=${input.profile.id}
        AND (run_config#>>'{inferenceBudget,contextWindow}')::int IS NOT DISTINCT FROM ${input.profile.contextWindow ?? null}::int
        AND (run_config#>>'{inferenceBudget,maxOutputTokens}')::int=${budget.maxOutputTokens}
        AND (NOT(run_config->'inferenceBudget' ? 'automation') OR (
          run_config#>>'{inferenceBudget,automation,codeId}'=${input.codeId} AND run_config#>>'{inferenceBudget,automation,ownerKey}'=${automation.ownerKey}
        ))
      )
    ) RETURNING id`;
  if (!rows.length) throw new CodeChatBudgetError("code_ai_budget_changed");
}
