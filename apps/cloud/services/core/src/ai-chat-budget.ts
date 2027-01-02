import { sql } from "@k2b/cloud";
import { type AiWakeupBudgetCheck, AiWakeupBudgetError, storedPersonChatAccessSql } from "@k2b/cloud/ai";
import { type AiChatTurnAdmission, AiTurnFailure, markAiWakeupMissed } from "@k2b/cloud/ai/runtime";
import { isAppSessionActor, requestCaller } from "@k2b/cloud/server";
import { accounts, coreSettings, isAccountAllowed } from "@k2b/cloud/services";
import { isAccountExpired } from "@k2b/cloud/services/account-model";
import { hasBillableAiPricing } from "@k2b/cloud/shared";
import { aiWakeupMessages } from "./ai-wakeup-messages";
import { codeAllowsTrigger } from "./code/admission";
import { codeChatBudgetMessages } from "./code/chat-budget-messages";
import { CodeChatBudgetError, checkAutomationChatBudget, installCodeChatBudget } from "./code/chat-turn-budget";
import { codeChatModelPolicyRow } from "./code/policy-contracts";
import { codeSettings } from "./code/settings";
import { findCode } from "./code/store";
import { CodeVersionError, requireCodeVersionApproval } from "./code/versions";

/** Code owns its day allowance and policy. The platform supplies the actual
 * worker profile; it neither imports Core nor infers authority from attribution. */
export const admitCodeChatTurn: AiChatTurnAdmission = async (input) => {
  const { codeOrigin: origin, actor } = input.runConfig;
  if (!origin) {
    if (input.runConfig.wakeup) await admitWakeupChatTurn(input);
    return;
  }
  try {
    await sql.begin(async (db) => {
      // Match the policy -> Code -> run order used by Code's bridge. The turn
      // fence prevents a stale worker from installing limits for another attempt.
      await db`SELECT revision FROM code.policy WHERE singleton FOR SHARE`;
      await db`SELECT id FROM code.codes WHERE id=${origin.codeId} FOR SHARE`;
      const code = await findCode(origin.codeId, db);
      const [run] = await db<{ version_id: string; trigger: string }[]>`SELECT version_id,trigger FROM code.runs
        WHERE id=${origin.runId}::uuid AND code_id=${origin.codeId}`;
      // The stored turn names who acts. Its sign-in is over, so nothing else is read here.
      const account =
        actor && code?.owner.kind === "person"
          ? requestCaller({
              actor,
              accessSubject: { type: "user", userId: code.owner.userId },
              credentialKind: "invocation",
              scopes: [],
            }).account
          : null;
      if (
        !code ||
        !run ||
        !codeAllowsTrigger(code, run.trigger) ||
        code.activeVersionId !== run.version_id ||
        code.owner.kind !== "person" ||
        account?.kind !== "person" ||
        account.id !== code.owner.userId ||
        input.runConfig.turnTrigger?.kind !== "automation" ||
        input.runConfig.turnTrigger.id !== code.id
      )
        throw new AiTurnFailure("not_allowed", "Code chat authority is no longer available.");
      const fence = await db`SELECT id FROM ai.turns WHERE id=${input.turnId}::uuid AND conversation_id=${input.conversationId}::uuid
        AND status='running' AND lease_owner=${input.leaseOwner} AND lease_expires_at>clock_timestamp() FOR UPDATE`;
      if (!fence.length) throw new AiTurnFailure("not_allowed", "Code chat worker lease was lost.");
      if (!hasBillableAiPricing(input.profile.pricing))
        throw new AiTurnFailure(
          "host_rejected",
          "Code chat requires a model with a positive reference price.",
          codeChatBudgetMessages(input.runConfig.locale ?? (await coreSettings.get<string>("app.locale", db)) ?? "en").unpricedModel({
            automation: code.title,
            model: input.profile.label,
          }),
        );
      await requireCodeVersionApproval(code, run.version_id, db, [codeChatModelPolicyRow(input.profile)]);
      await installCodeChatBudget({ turnId: input.turnId, codeId: code.id, ownerUserId: code.owner.userId, profile: input.profile }, db, {
        code: await codeSettings.get("core.code.ai_daily_budget_usd", db),
        owner: await codeSettings.get("core.code.ai_owner_daily_budget_usd", db),
        timeZone: (await coreSettings.get<string>("app.timezone", db)) || "UTC",
      });
    });
  } catch (error) {
    if (error instanceof CodeChatBudgetError) {
      const code =
        error.code === "code_ai_budget_unknown"
          ? "host_budget_unknown"
          : error.code === "code_ai_budget_changed"
            ? "host_budget_changed"
            : "host_budget_limit";
      throw new AiTurnFailure(
        code,
        error.code,
        codeChatBudgetMessages(input.runConfig.locale ?? (await coreSettings.get<string>("app.locale")) ?? "en").reason(error.code),
      );
    }
    if (error instanceof CodeVersionError) throw new AiTurnFailure("not_allowed", error.code);
    throw error;
  }
};

const wakeupBudgetLimits = async (db: import("bun").SQL) => ({
  code: await codeSettings.get("core.code.ai_daily_budget_usd", db),
  owner: await codeSettings.get("core.code.ai_owner_daily_budget_usd", db),
  timeZone: (await coreSettings.get<string>("app.timezone", db)) || "UTC",
});

export const checkWakeupChatBudget: AiWakeupBudgetCheck = async ({ owner, wakeupId, profile, db }) => {
  try {
    await checkAutomationChatBudget(
      { turnId: wakeupId, codeId: `wakeup:${wakeupId}`, ownerUserId: owner, profile },
      db,
      await wakeupBudgetLimits(db),
    );
  } catch (error) {
    if (error instanceof CodeChatBudgetError) throw new AiWakeupBudgetError(error.code);
    throw error;
  }
};

class AiWakeupAccessError extends AiTurnFailure {
  constructor(message: string) {
    super("not_allowed", message);
  }
}

async function admitWakeupChatTurn(input: Parameters<AiChatTurnAdmission>[0]) {
  const { wakeup, actor, send, writerOrigin, turnTrigger } = input.runConfig;
  // The stored turn names who acts. Its sign-in is over, so nothing else is read here.
  const account =
    actor && send
      ? requestCaller({ actor, accessSubject: { type: "user", userId: send.accountId }, credentialKind: "invocation", scopes: [] }).account
      : null;
  if (
    !wakeup ||
    !actor ||
    account?.kind !== "person" ||
    actor.delegation ||
    isAppSessionActor(actor) ||
    !send ||
    send.accountId !== account.id ||
    writerOrigin?.kind !== "wakeup" ||
    writerOrigin.id !== wakeup.id ||
    writerOrigin.scheduledAt !== wakeup.scheduledAt ||
    turnTrigger?.kind !== "wakeup" ||
    turnTrigger.id !== wakeup.id
  )
    throw new AiTurnFailure("not_allowed", "Alarm authority is unavailable.");
  try {
    await sql.begin(async (db) => {
      const fence = await db`SELECT id FROM ai.turns WHERE id=${input.turnId}::uuid AND conversation_id=${input.conversationId}::uuid
        AND status='running' AND lease_owner=${input.leaseOwner} AND lease_expires_at>clock_timestamp() FOR UPDATE`;
      if (!fence.length) throw new AiTurnFailure("not_allowed", "Alarm chat worker lease was lost.");
      const user = await accounts.users.get({ id: account.id }, { db });
      if (!user || isAccountExpired(user.accountExpires) || !(await isAccountAllowed(user, db)))
        throw new AiWakeupAccessError("Alarm owner is inactive.");
      // The queue refreshes the owner; recheck the durable receipt and worker fence on every resumption.
      const [valid] = await db`SELECT 1 FROM ai.chat_send_receipts r JOIN ai.conversations c ON c.id=r.conversation_id
        JOIN ai.wakeups w ON w.id=${wakeup.id}::uuid
        WHERE r.id=${send.id}::uuid AND r.account_id=${account.id}::uuid AND r.conversation_id=${input.conversationId}::uuid
          AND ${storedPersonChatAccessSql(account.id, { atLeast: "use", alias: "c" })} AND c.archived_at IS NULL
          AND w.conversation_id=c.id AND w.created_by=r.account_id AND w.status<>'deleted'
          AND r.queued_message_id=${send.id}::uuid AND r.key_hash=${send.keyHash} AND r.input_hash=${send.requestHash}
          AND r.origin=(${JSON.stringify(writerOrigin)}::text)::jsonb AND r.turn_trigger=(${JSON.stringify(turnTrigger)}::text)::jsonb`;
      if (!valid) throw new AiWakeupAccessError("Alarm authority is unavailable.");
      await installCodeChatBudget(
        { turnId: input.turnId, codeId: `wakeup:${wakeup.id}`, ownerUserId: account.id, profile: input.profile },
        db,
        await wakeupBudgetLimits(db),
      );
    });
  } catch (error) {
    if (error instanceof CodeChatBudgetError || error instanceof AiWakeupAccessError) {
      await sql.begin(async (db) => {
        await db`SELECT id FROM ai.conversations WHERE id=${input.conversationId}::uuid FOR UPDATE`;
        const fence = await db`SELECT id FROM ai.turns WHERE id=${input.turnId}::uuid AND conversation_id=${input.conversationId}::uuid
          AND status='running' AND lease_owner=${input.leaseOwner} AND lease_expires_at>clock_timestamp() FOR UPDATE`;
        if (!fence.length) return;
        await markAiWakeupMissed(
          input.conversationId,
          send.id,
          error instanceof CodeChatBudgetError ? error.code : "access",
          input.runConfig.locale ?? "en",
          db,
        );
      });
    }
    if (error instanceof CodeChatBudgetError)
      throw new AiTurnFailure("host_budget_limit", error.code, aiWakeupMessages(input.runConfig.locale ?? "en").budget(error.code));
    throw error;
  }
}
