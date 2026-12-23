import { describe, expect, test } from "bun:test";
import { aiNextMessageEnabled, nextMessageRequest, validateAiNextMessage } from "./next-message";
import { AI_NEXT_MESSAGE_MIN_CHARS, aiNextMessageText } from "./next-message-text";
import type { AiUserPrefs } from "./prefs";
import { userResourceContext } from "./projects.test-fixture";
import type { AiChatTurnRunConfig } from "./types";

const config: AiChatTurnRunConfig = {
  input: "Was hat Jana gefragt?",
  signedInSession: true,
  actor: userResourceContext({ type: "user", userId: "person" }).actor,
  toolSource: { kind: "default" },
};
const prefs: AiUserPrefs = {
  userId: "person",
  memoryEnabled: false,
  memoryLearningEnabled: false,
  suggestNextMessage: true,
  selection: null,
  about: { name: "", role: "", answerStyle: null },
  updatedAt: "2026-11-07T09:00:00Z",
};
describe("next message validation", () => {
  test.each([
    null,
    undefined,
    4,
    "",
    "  ",
    "a\nb",
    "a\rb",
    "a\u2028b",
    "a\u0000b",
    "a\u200bb",
    "a".repeat(201),
    "https://example.test",
    "www.example.test",
    "example.test",
    "Öffne 192.0.2.1/report",
    "localhost:3000",
    "tel:+49305550182",
    "file:/tmp/example",
    "/en/docs/example",
    "mail: jana@example.test",
    "@Jana",
    "**Ja**",
    "_Ja_",
    "[Ja](x)",
    "`Ja`",
    "# Ja",
    "- Ja",
    "1. Ja",
    "<b>Ja</b>",
    "~~Ja~~",
    // A model's word for "no suggestion" is no suggestion, and neither is one shorter than six characters.
    "null",
    " NULL ",
    "undefined",
    "None",
    "ok",
    "Danke",
  ])("rejects %j", (value) => {
    expect(validateAiNextMessage(value, "last")).toBeNull();
  });
  test("normalizes Unicode, case, punctuation and whitespace before comparison", () => {
    expect(validateAiNextMessage("  ＪＡ,   antworte Jana! ", "ja antworte jana")).toBeNull();
    expect(validateAiNextMessage("Ja, entwirf die Antwort an Jana", "Was hat Jana gefragt?")).toBe("Ja, entwirf die Antwort an Jana");
    expect(validateAiNextMessage("😀".repeat(200), "last")).toHaveLength(400);
  });
  test("a suggestion needs six characters once trimmed, counted as Unicode characters", () => {
    expect(AI_NEXT_MESSAGE_MIN_CHARS).toBe(6);
    expect(validateAiNextMessage("  Danke ", "last")).toBeNull();
    expect(validateAiNextMessage("Danke!", "last")).toBe("Danke!");
    expect(validateAiNextMessage("😀".repeat(5), "last")).toBeNull();
    expect(validateAiNextMessage("😀".repeat(6), "last")).toBe("😀".repeat(6));
    // A stored suggestion is read through the same rule, so one saved as "null" before never shows.
    expect(aiNextMessageText("null")).toBeNull();
    expect(aiNextMessageText("Entwirf die Antwort")).toBe("Entwirf die Antwort");
  });
});

describe("next message tool scope", () => {
  test("requires the enabled preference and a person's interactive default chat", () => {
    expect(aiNextMessageEnabled(config, prefs)).toBe(true);
    expect(
      aiNextMessageEnabled(
        {
          ...config,
          project: {
            id: "fixture",
            name: "Fixture",
            revision: 1,
            instructions: "",
            context: "",
            references: [],
            defaultModel: null,
          },
        },
        prefs,
      ),
    ).toBe(true);
    const excluded: Partial<AiChatTurnRunConfig>[] = [
      { signedInSession: undefined },
      { actor: undefined },
      { toolSource: { kind: "none" } },
      { background: { taskId: "task", occurrenceId: "occurrence", context: [] } },
      { client: { kind: "cli", cwd: "/fixture", os: "linux", shell: "bash", localTools: "off" } },
    ];
    for (const patch of excluded) expect(aiNextMessageEnabled({ ...config, ...patch }, prefs)).toBe(false);
    expect(aiNextMessageEnabled(config, { ...prefs, suggestNextMessage: false })).toBe(false);
    expect(aiNextMessageEnabled(config, null)).toBe(false);
  });
  test("the model receives only the visible pair and may decline", () => {
    const request = nextMessageRequest("Was fehlt?", "Alles erledigt.");
    expect(JSON.parse(request.input)).toEqual({ user: "Was fehlt?", answer: "Alles erledigt." });
    expect(request.output.parse({ text: null })).toEqual({ text: null });
  });
});
