import { expect, test } from "bun:test";
import { queueMessages } from "./queue-messages";
import { aiWakeupWords } from "./wakeup-line";

// One vocabulary, as the panel names its tabs: an alarm is a "Wecker", a script is "Code"; "Automation" names
// neither in what the person reads about the queue or an alarm's budget.

test("the queue names a script's message after Code, in German and English", () => {
  const de = queueMessages.resolve(["de"]).t;
  const en = queueMessages.resolve(["en"]).t;
  expect(de.fromAutomation({ name: "Morgen-Briefing" })).toBe("Code „Morgen-Briefing“");
  expect(de.fromUnnamedAutomation).toBe("Code");
  expect(en.fromAutomation({ name: "Morning briefing" })).toBe("Code “Morning briefing”");
  expect(en.fromUnnamedAutomation).toBe("Code");
});

test("an alarm's budget is the budget for alarms and Code", () => {
  for (const locale of ["de", "en"]) {
    const words = aiWakeupWords.resolve([locale]).t;
    for (const reason of [
      words.code_ai_turn_exceeds_daily_budget,
      words.code_ai_daily_budget_limit,
      words.code_ai_owner_daily_budget_limit,
    ]) {
      expect(reason).not.toMatch(/automation/i);
      expect(reason).toContain(locale === "de" ? "Tagesbudget für Wecker und Code" : "daily budget for alarms and Code");
    }
  }
});
