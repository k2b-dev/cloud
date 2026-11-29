import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { buildProjectedUser } from "../services/session/user";
import { aiModelAccess } from "./model-access";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { aiUserPrefs } from "./prefs";
import { aiQuotas } from "./quotas";
import { prepareAiChatTurn } from "./runtime";
import * as settings from "./settings";
import { aiConversations } from "./store";

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", provider: "local", profile: "user" });
const at = "2026-10-16T00:00:00.000Z";
afterEach(() => mock.restore());
const setup = () => {
  spyOn(settings, "readAiSettingsState").mockResolvedValue(
    aiSettingsFixture({
      profiles: [aiModelFixture({ id: "new:deep", modelId: "new", variantLabel: "Thorough" })],
      assignments: [aiAssignmentFixture("thorough", "new:deep")],
    }),
  );
  spyOn(aiConversations, "getLatestTurn").mockResolvedValue({
    id: "turn",
    shortId: "Turn01",
    conversationId: "chat",
    status: "completed",
    attempt: 1,
    modelId: "removed",
    createdAt: at,
    completedAt: at,
    error: null,
  });
  spyOn(aiConversations, "getTurnRunConfig").mockResolvedValue({
    kind: "chat",
    input: "Previous",
    model: { id: "removed" },
    modelLabel: "Previous model",
  });
  spyOn(aiUserPrefs, "get").mockResolvedValue({
    userId: user.id,
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: { class: "thorough" },
    about: { name: "", role: "", answerStyle: null },
    updatedAt: at,
  });
  spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
  spyOn(aiQuotas, "assertAllowed").mockResolvedValue(false);
};
test.each([undefined, { id: "removed" }])(
  "a deleted chat selection uses the person's class and records a timeline marker: %p",
  async (model) => {
    setup();
    const prepared = await prepareAiChatTurn({
      conversationId: "chat",
      input: "Next",
      model,
      userMessage: { role: "user", content: ["Next"] },
      assistantChat: true,
      actor: { kind: "user", user },
      canInspectAttachedImages: false,
      fileSnapshot: { attached: [], available: [], total: 0 },
    });
    expect(prepared.runConfig.model).toEqual({ class: "thorough" });
    expect(prepared.runConfig.modelResolved).toEqual({
      requestedClass: "thorough",
      class: "thorough",
      id: "new:deep",
    });
    expect(prepared.runConfig.modelReplacement).toEqual({
      kind: "model_replaced",
      previousLabel: "Previous model",
      nextLabel: "Chat · Thorough",
    });
  },
);
test("a deliberately requested missing variant fails instead of substituting", async () => {
  setup();
  await expect(
    prepareAiChatTurn({
      conversationId: "chat",
      input: "Next",
      userMessage: { role: "user", content: ["Next"] },
      model: { id: "another-missing" },
      assistantChat: true,
      actor: { kind: "user", user },
      canInspectAttachedImages: false,
      fileSnapshot: { attached: [], available: [], total: 0 },
    }),
  ).rejects.toMatchObject({ aiError: { code: "model_policy_mismatch" } });
});

test.each([
  { inherited: { class: "thorough" } as const, personal: { class: "balanced" } as const, projectDefault: undefined, expected: "thorough" },
  { inherited: undefined, personal: { class: "thorough" } as const, projectDefault: undefined, expected: "thorough" },
  { inherited: undefined, personal: null, projectDefault: undefined, expected: "balanced" },
  {
    inherited: { class: "thorough" } as const,
    personal: { class: "thorough" } as const,
    projectDefault: { class: "balanced" } as const,
    expected: "balanced",
  },
])(
  "scheduled chat selection follows project, chat, person, then balanced: %p",
  async ({ inherited, personal, projectDefault, expected }) => {
    setup();
    const read = spyOn(settings, "readAiSettingsState").mockResolvedValue(
      aiSettingsFixture({ assignments: [aiAssignmentFixture("balanced", "chat"), aiAssignmentFixture("thorough", "chat")] }),
    );
    spyOn(aiConversations, "getTurnRunConfig").mockResolvedValue({ kind: "chat", input: "Previous", model: inherited });
    spyOn(aiUserPrefs, "get").mockResolvedValue({
      userId: user.id,
      memoryEnabled: true,
      memoryLearningEnabled: true,
      suggestNextMessage: true,
      selection: personal,
      about: { name: "", role: "", answerStyle: null },
      updatedAt: at,
    });
    const prepared = await prepareAiChatTurn({
      conversationId: "chat",
      input: "Routine",
      userMessage: { role: "user", content: ["Routine"] },
      assistantChat: true,
      actor: { kind: "user", user },
      model: projectDefault,
      canInspectAttachedImages: false,
      fileSnapshot: { attached: [], available: [], total: 0 },
    });
    expect(prepared.runConfig.model).toEqual({ class: expected });
    expect(read).toHaveBeenCalledTimes(1);
  },
);

test("preparation carries server-authored initiator, restriction and send identity unchanged", async () => {
  setup();
  const metadata = {
    writerOrigin: { kind: "person" as const, id: user.id },
    turnTrigger: { kind: "chat" as const, id: "Source" },
    sourceRestricted: true as const,
    send: { id: "11111111-1111-4111-8111-111111111112", accountId: user.id, keyHash: "a".repeat(64), requestHash: "b".repeat(64) },
    codeOrigin: { codeId: "c_report", runId: "run", title: "Report", requestId: "request", label: "Started by Code Report" },
  };
  const prepared = await prepareAiChatTurn({
    conversationId: "chat",
    input: "Next",
    userMessage: { role: "user", content: ["Next"] },
    assistantChat: true,
    actor: { kind: "user", user },
    canInspectAttachedImages: false,
    fileSnapshot: { attached: [], available: [], total: 0 },
    ...metadata,
  });
  expect(prepared.runConfig).toMatchObject(metadata);
});
