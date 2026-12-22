import type { SQL } from "bun";
import { AiTurnFailure } from "./turn-failure";

/** The host supplies verified attribution and limits. New spending comes solely from
 * completed inference calls, independent of the lifetime of a run or conversation. */
export type AiAutomationBudget = {
  codeId: string;
  ownerKey: string;
  timeZone: string;
  codeLimit: number;
  ownerLimit: number;
  /** Settled balances from before per-call accounting. Never carry them into a new day. */
  prior?: { day: string; code: string; owner: string };
  attempt?: { key: string; limit: number; prior: string };
};

export type AiAutomationLimit = "code_ai_budget_limit" | "code_ai_daily_budget_limit" | "code_ai_owner_daily_budget_limit";

export class AiAutomationBudgetError extends AiTurnFailure {
  constructor(readonly limit: AiAutomationLimit) {
    super("host_budget_limit", limit);
  }
}

/** No pending call consumes a balance. Each next dispatch sees settled usage, including
 * failed or cancelled attempts. PostgreSQL compares exact decimals on its own clock. */
export async function exhaustedAutomationBudget(db: SQL, budget: AiAutomationBudget, at?: Date): Promise<AiAutomationLimit | null> {
  const { attempt, prior } = budget;
  const [state] = await db<{ attempt: boolean; owner: boolean; code: boolean }[]>`
    WITH period AS (SELECT (COALESCE(${at ?? null}::timestamptz,clock_timestamp()) AT TIME ZONE ${budget.timeZone})::date AS day),
    bounds AS (SELECT day,day::timestamp AT TIME ZONE ${budget.timeZone} AS starts,
      (day+1)::timestamp AT TIME ZONE ${budget.timeZone} AS ends FROM period)
    SELECT
      ${attempt !== undefined} AND ${attempt?.prior ?? "0"}::numeric+
        COALESCE((SELECT sum(cost) FROM ai.inference_calls WHERE automation_attempt=${attempt?.key ?? null}),0)
        >=${attempt?.limit ?? 0}::numeric AS attempt,
      CASE WHEN day=${prior?.day ?? null}::date THEN ${prior?.owner ?? "0"}::numeric ELSE 0 END+
        COALESCE((SELECT sum(cost) FROM ai.inference_calls WHERE automation_owner=${budget.ownerKey}
          AND started_at>=starts AND started_at<ends),0)>=${budget.ownerLimit}::numeric AS owner,
      CASE WHEN day=${prior?.day ?? null}::date THEN ${prior?.code ?? "0"}::numeric ELSE 0 END+
        COALESCE((SELECT sum(cost) FROM ai.inference_calls WHERE code_id=${budget.codeId} AND automation_owner IS NOT NULL
          AND started_at>=starts AND started_at<ends),0)>=${budget.codeLimit}::numeric AS code
    FROM bounds`;
  return state!.attempt
    ? "code_ai_budget_limit"
    : state!.owner
      ? "code_ai_owner_daily_budget_limit"
      : state!.code
        ? "code_ai_daily_budget_limit"
        : null;
}
