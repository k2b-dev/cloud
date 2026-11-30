import { expect, test } from "bun:test";
import { approvalMessages } from "./messages";

// One vocabulary with Gustav's panel (its tabs "Code" and "Wecker"): an approval a script asks for comes "from Code".

test("an approval from Code says it came from Code, in German and English", () => {
  expect(approvalMessages.resolve(["de"]).t.fromAutomation({ title: "Morgenbriefing" })).toBe("Aus Code „Morgenbriefing“");
  expect(approvalMessages.resolve(["en"]).t.fromAutomation({ title: "Morning briefing" })).toBe("From Code “Morning briefing”");
  for (const locale of ["de", "en"]) expect(approvalMessages.resolve([locale]).t.fromAutomation({ title: "x" })).not.toMatch(/automation/i);
});
