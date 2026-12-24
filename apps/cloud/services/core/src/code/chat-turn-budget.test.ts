import { expect, test } from "bun:test";
import { AUTOMATION_TURN_BUDGET } from "@k2b/cloud/ai/runtime";
import { codeChatBudgetMessages } from "./chat-budget-messages";
import { assertCodeChatContext, codeChatCallOutputTokens } from "./chat-turn-budget";

test("each call is capped by the turn budget, below a lower model ceiling", () => {
  expect(codeChatCallOutputTokens({})).toBe(AUTOMATION_TURN_BUDGET.maxOutputTokens);
  expect(codeChatCallOutputTokens({ outputTokenLimit: 1_000_000 })).toBe(AUTOMATION_TURN_BUDGET.maxOutputTokens);
  expect(codeChatCallOutputTokens({ maxOutputTokens: 2000, outputTokenLimit: 16_000 })).toBe(2000);
});

test.each(["de", "en"])("the unpriced-model reason names the automation, model and remedy in %s", (locale) => {
  const message = codeChatBudgetMessages(locale).unpricedModel({ automation: "Morning briefing", model: "Test Model" });
  expect(message).toContain("Morning briefing");
  expect(message).toContain("Test Model");
  expect(message).toContain(locale === "de" ? "Preis" : "price");
  expect(message).toContain(
    locale === "de"
      ? "Administration kann den Preis in der Modellverwaltung eintragen"
      : "administrator can enter the price in model management",
  );
});

test("keep the context ceiling independent of the model price", () => {
  const pricing = { inputPerMillion: 100, outputPerMillion: 400 };
  expect(() => assertCodeChatContext({ pricing, contextWindow: 128_000 })).not.toThrow();
  for (const contextWindow of [undefined, 0, -1, NaN, 0.1]) {
    expect(() => assertCodeChatContext({ pricing, contextWindow })).toThrow("code_ai_budget_unknown");
  }
});

test.each(["de", "en"])("unknown model limits name the cause and administrative remedy in %s", (locale) => {
  const message = codeChatBudgetMessages(locale).reason("code_ai_budget_unknown");
  expect(message).toContain(locale === "de" ? "Kontext- oder Ausgabegrenzen" : "context or output limits");
  expect(message).toContain(locale === "de" ? "Modellverwaltung" : "model management");
  expect(message).not.toContain(locale === "de" ? "verbraucht" : "spent");
});
