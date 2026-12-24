import { expect, test } from "bun:test";
import { isCodeInference } from "../../../../apps/cloud/services/core/src/code/ai-budget";
import { AiAutomationBudgetError } from "../ai/automation-budget";
import { blockedAiCall } from "../ai/quota-provider";

test("only direct inference uses a synchronous Code budget", () => {
  for (const id of ["core.ai.generate", "core.ai.decide"]) expect(isCodeInference(id)).toBeTrue();
  for (const id of ["core.ai.skills.list", "core.ai.chat.send", "core.ai.history", "other.ai.generate"])
    expect(isCodeInference(id)).toBeFalse();
});

test.each(["code_ai_budget_limit", "code_ai_daily_budget_limit", "code_ai_owner_daily_budget_limit"])(
  "the model hook preserves %s without disclosure of hook metadata",
  (reason) => {
    const error = blockedAiCall({ reason, extra: "private" });
    expect(error).toBeInstanceOf(AiAutomationBudgetError);
    expect(error).toMatchObject({ code: "host_budget_limit", limit: reason });
    expect(JSON.stringify(error)).not.toContain("private");
  },
);

test("untrusted hook metadata cannot choose a public error message", () => {
  const error = blockedAiCall({ reason: "private" });
  expect(error.code).toBe("not_allowed");
  expect(error.message).not.toContain("private");
});
