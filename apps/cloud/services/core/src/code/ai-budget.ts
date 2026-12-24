import { type AiAutomationBudget, exhaustedAutomationBudget } from "@k2b/cloud/ai/runtime";
import type { CodeRunTokenClaims } from "@k2b/cloud/code/run-token";
import { coreSettings } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { codeSettings } from "./settings";

export const isCodeInference = (capability: string) => capability === "core.ai.generate" || capability === "core.ai.decide";
export type DailyLimits = { code: number; owner: number; timeZone: string };

export async function codeAiLimits(db: SQL): Promise<DailyLimits> {
  return {
    code: await codeSettings.get("core.code.ai_daily_budget_usd", { cacheMissDb: db }),
    owner: await codeSettings.get("core.code.ai_owner_daily_budget_usd", { cacheMissDb: db }),
    timeZone: (await coreSettings.get<string>("app.timezone", { cacheMissDb: db })) || "UTC",
  };
}

/** Before per-request attribution, synchronous calls and settled automation turns
 * were posted to the day counters. Earlier chat costs without such a receipt
 * are part of the opening balance too. On upgrade, exclude open holds and count
 * their recorded calls instead. Correlate both deductions with the old account
 * so they never scan run history on days without a legacy balance. */
async function priorSpend(db: SQL, day: string, timeZone: string, kind: "owner" | "code", key: string, user: string | null) {
  const [row] = await db<{ cost: string; unknown: boolean }[]>`
    SELECT (COALESCE((
      SELECT GREATEST(0,account.reference_cost
        - COALESCE((SELECT sum(r.ai_reserved_cost) FROM code.runs r
            WHERE r.ai_budget_day=account.day AND r.ai_budget_call IS NOT NULL AND
              ${kind === "code" ? db`r.code_id=account.scope_key` : db`r.ai_budget_owner_key=account.scope_key`}),0)
        - COALESCE((SELECT sum(b.reserved) FROM code.chat_turn_budgets b
            WHERE b.day=account.day AND b.settled_at IS NULL AND
              ${kind === "code" ? db`b.code_id=account.scope_key` : db`b.owner_key=account.scope_key`}),0))
      FROM code.ai_daily_budget account
      WHERE account.day=${day}::date AND account.scope_kind=${kind} AND account.scope_key=${key}
    ),0)+COALESCE(sum(cost),0))::text AS cost,
      count(*) FILTER(WHERE cost IS NULL AND (finished_at IS NOT NULL OR lease_expires_at<=now()))>0 AS unknown
    FROM ai.inference_calls calls WHERE automation_owner IS NULL AND code_id IS NOT NULL
      AND (kind='chat' OR (kind='background' AND task='chat-compaction'))
      AND NOT EXISTS(SELECT 1 FROM code.chat_turn_budgets b WHERE b.turn_id=calls.turn_id AND b.settled_at IS NOT NULL)
      AND started_at>=(${day}::date::timestamp AT TIME ZONE ${timeZone})
      AND started_at<(((${day}::date+1)::timestamp) AT TIME ZONE ${timeZone})
      AND ${kind === "code" ? db`code_id=${key}` : db`user_id=${user}::uuid`}`;
  return row!;
}

export async function automationBudget(
  db: SQL,
  codeId: string,
  ownerUserId: string | null,
  limits: DailyLimits,
  at?: Date,
  ownerKey?: string,
): Promise<AiAutomationBudget> {
  const [period] = await db<{ day: string; key: string }[]>`
    SELECT (COALESCE(${at ?? null}::timestamptz,clock_timestamp()) AT TIME ZONE ${limits.timeZone})::date::text AS day,
      COALESCE(${ownerKey ?? null},json_build_array('person',${ownerUserId}::text)::text) AS key`;
  const { day, key } = period!;
  const { cost: code } = await priorSpend(db, day, limits.timeZone, "code", codeId, ownerUserId);
  const { cost: owner } = await priorSpend(db, day, limits.timeZone, "owner", key, ownerUserId);
  return {
    codeId,
    ownerKey: key,
    timeZone: limits.timeZone,
    codeLimit: limits.code,
    ownerLimit: limits.owner,
    ...(Number(code) || Number(owner) ? { prior: { day, code, owner } } : {}),
  };
}

/** Signed synchronous invocations share a generation limit, and the same Code and
 * exact owner day as chat. A new generation gets a new attempt, never a new day. */
export async function codeRunBudget(claims: Pick<CodeRunTokenClaims, "runId" | "generation" | "codeId">, db: SQL) {
  const [run] = await db<{ cost: string; owner_key: string; owner_user_id: string | null }[]>`
    SELECT r.ai_reference_cost::text AS cost,
      CASE c.owner_kind WHEN 'person' THEN json_build_array('person',c.owner_user_id)::text
        WHEN 'app' THEN json_build_array('app',c.owner_app_id)::text
        ELSE json_build_array('resource',c.owner_type,c.owner_id)::text END AS owner_key,c.owner_user_id
    FROM code.runs r JOIN code.codes c ON c.id=r.code_id
    WHERE r.id=${claims.runId}::uuid AND r.generation=${claims.generation} AND r.code_id=${claims.codeId}`;
  if (!run) throw Object.assign(new Error("runner_lease_lost"), { code: "runner_lease_lost" });
  const daily = await automationBudget(db, claims.codeId, run.owner_user_id, await codeAiLimits(db), undefined, run.owner_key);
  const limit = await codeSettings.get("core.code.ai_budget_usd", { cacheMissDb: db });
  return { ...daily, attempt: { key: claims.runId + "/" + claims.generation, limit, prior: run.cost } };
}

/** Queue checks give immediate feedback. Dispatch checks the same accounts again
 * before each provider request, including nested model calls and compaction. */
export async function checkCodeChatRunBudget(runId: string, db: SQL, limits: DailyLimits): Promise<string | null> {
  const [run] = await db<{ code_id: string; owner_user_id: string }[]>`
    SELECT c.id AS code_id,c.owner_user_id FROM code.runs r JOIN code.codes c ON c.id=r.code_id WHERE r.id=${runId}::uuid`;
  if (!run) return "code_run_gone";
  return exhaustedAutomationBudget(db, await automationBudget(db, run.code_id, run.owner_user_id, limits));
}

export async function readCodeAiDay(codeId: string, limits: Pick<DailyLimits, "code" | "timeZone">, db: SQL) {
  const [row] = await db<{ day: string; spent: number; unit: string; unknown: boolean }[]>`
    WITH period AS (SELECT (clock_timestamp() AT TIME ZONE ${limits.timeZone})::date AS day)
    SELECT day::text,(SELECT unit FROM ai.cost_config WHERE singleton) AS unit,COALESCE(sum(c.cost),0)::float8 AS spent,
      bool_or(c.cost IS NULL AND (c.finished_at IS NOT NULL OR c.lease_expires_at<=now())) AS unknown
    FROM period LEFT JOIN ai.inference_calls c ON c.code_id=${codeId}
      AND c.automation_owner IS NOT NULL
      AND c.started_at >= (day::timestamp AT TIME ZONE ${limits.timeZone})
      AND c.started_at < ((day+1)::timestamp AT TIME ZONE ${limits.timeZone})
    GROUP BY day`;
  const legacy = await priorSpend(db, row!.day, limits.timeZone, "code", codeId, null);
  return { unit: row!.unit, spent: row!.unknown || legacy.unknown ? null : row!.spent + Number(legacy.cost), limit: limits.code };
}
