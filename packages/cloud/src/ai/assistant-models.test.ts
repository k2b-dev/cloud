import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { peopleAiModels, resolveAssistantAudioModel, selectAssistantAiModel } from "./assistant-models";
import * as credentials from "./credentials";
import { aiModelAccess } from "./model-access";
import { aiModelCatalog } from "./model-catalog";
import { aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { aiUserPrefs } from "./prefs";
import { aiQuotas } from "./quotas";
import * as settings from "./settings";
import * as transcription from "./transcription";
import { isAssistantChatTurn } from "./turn-policy";
import type { AiModelProfile } from "./types";

const subject = { type: "user" as const, userId: "user" };
afterEach(() => mock.restore());
test("classes never substitute on denied access", async () => {
  spyOn(settings, "readAiSettingsState").mockResolvedValue(aiSettingsFixture());
  spyOn(aiModelAccess, "assertAllowed").mockRejectedValue(new Error("denied"));
  await expect(selectAssistantAiModel(subject, { class: "balanced" })).rejects.toThrow("denied");
});
test("explicit variants authorize the owning model", async () => {
  spyOn(settings, "readAiSettingsState").mockResolvedValue(aiSettingsFixture({ profiles: [aiModelFixture({ id: "chat:deep" })] }));
  const access = spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
  expect(await selectAssistantAiModel(subject, { id: "chat:deep" })).toEqual({ id: "chat:deep" });
  expect(access).toHaveBeenCalledWith("chat", subject, undefined);
});
test("background mandates keep their own authorization", () => {
  expect(isAssistantChatTurn({ input: "chat", assistantChat: true })).toBe(true);
  expect(isAssistantChatTurn({ input: "job", assistantChat: true, mandate: { id: "m", revision: 1 } })).toBe(false);
});
const audioProfile: AiModelProfile = {
  modelId: "speech",
  providerId: "speech",
  variantLabel: "Standard",
  description: "",
  icon: { kind: "provider" },
  showInPicker: true,
  id: "speech",
  label: "Speech",
  provider: "openai-compatible",
  model: "whisper",
  baseURL: "https://example.invalid/v1",
  enabled: true,
  capabilities: ["transcription"],
  dataBoundary: "private",
};

const setupAudio = () => {
  const model = { profile: audioProfile, provider: transcription.createAiTranscriptionProvider(audioProfile) };
  spyOn(transcription, "resolveAiAudioModel").mockResolvedValue(model);
  return model;
};

test("Assistant audio access failures keep their cause during configuration classification", async () => {
  setupAudio();
  const aiError = { code: "model_policy_mismatch", message: "Model access denied" };
  spyOn(aiModelAccess, "assertAllowed").mockRejectedValue(Object.assign(new Error(aiError.message), { aiError }));
  let failure: unknown;
  try {
    await resolveAssistantAudioModel(subject);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(transcription.AiTranscriptionError);
  if (!(failure instanceof transcription.AiTranscriptionError)) throw new Error("Expected audio access failure");
  expect(failure.code).toBe("transcription_access_denied");
  expect(failure.message).toBe("Audio transcription is not available to you.");
  expect(failure).toMatchObject({ aiError });
  expect(transcription.describeTranscriptionFailure(failure, "configuration")).toBe(failure);
});

test("Assistant audio resolution passes the subject and data boundaries to their owners", async () => {
  const model = setupAudio();
  const access = spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
  expect(await resolveAssistantAudioModel(subject, ["private"])).toBe(model);
  expect(transcription.resolveAiAudioModel).toHaveBeenCalledWith({ allowedDataBoundaries: ["private"] });
  expect(access).toHaveBeenCalledWith(audioProfile.id, subject);
});

test("Assistant audio resolution rethrows unrelated access errors unchanged", async () => {
  setupAudio();
  const failure = new Error("Access database unavailable");
  spyOn(aiModelAccess, "assertAllowed").mockRejectedValue(failure);
  await expect(resolveAssistantAudioModel(subject)).rejects.toBe(failure);
});

test("people choices reuse one settings snapshot and one quota read per owning model", async () => {
  const state = aiSettingsFixture({ profiles: [aiModelFixture(), aiModelFixture({ id: "chat:deep", variantLabel: "Deep" })] });
  const read = spyOn(settings, "readAiSettingsState").mockResolvedValue(state);
  spyOn(aiModelCatalog, "providers").mockResolvedValue([]);
  spyOn(credentials, "listAiCredentialProviderIds").mockResolvedValue([]);
  spyOn(aiUserPrefs, "get").mockResolvedValue({
    userId: subject.userId,
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: "2026-10-27T00:00:00Z",
  });
  spyOn(aiModelAccess, "filterModels").mockResolvedValue(state.profiles);
  const config = { enabled: false, revision: 1, rules: [] };
  spyOn(aiQuotas, "config").mockResolvedValue(config);
  const snapshot = spyOn(aiQuotas, "snapshot").mockResolvedValue({ enabled: false, balances: [], usage: [] });
  const result = await peopleAiModels(subject);
  expect(result.options.map((option) => option.id)).toEqual(["chat", "chat:deep"]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(snapshot.mock.calls[0]?.[4]).toEqual({ state, config });
});

test("people choices carry the context window, so the composer can show how full a chat is", async () => {
  const state = aiSettingsFixture({
    profiles: [
      aiModelFixture({ contextWindow: 128_000 }),
      aiModelFixture({ id: "chat:deep", variantLabel: "Deep", contextWindow: undefined }),
    ],
  });
  spyOn(settings, "readAiSettingsState").mockResolvedValue(state);
  spyOn(aiModelCatalog, "providers").mockResolvedValue([]);
  spyOn(credentials, "listAiCredentialProviderIds").mockResolvedValue([]);
  spyOn(aiUserPrefs, "get").mockResolvedValue({
    userId: subject.userId,
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: "2026-10-27T00:00:00Z",
  });
  spyOn(aiModelAccess, "filterModels").mockResolvedValue(state.profiles);
  spyOn(aiQuotas, "config").mockResolvedValue({ enabled: false, revision: 1, rules: [] });
  spyOn(aiQuotas, "snapshot").mockResolvedValue({ enabled: false, balances: [], usage: [] });
  const result = await peopleAiModels(subject);
  expect(result.options.map((option) => [option.id, option.contextWindow])).toEqual([
    ["chat", 128_000],
    ["chat:deep", undefined],
  ]);
  expect("contextWindow" in result.options[1]!).toBe(false);
});

test("quota snapshots accept catalog state without rereading settings or config", async () => {
  const state = aiSettingsFixture();
  const read = spyOn(settings, "readAiSettingsState").mockRejectedValue(new Error("Must reuse state"));
  const config = spyOn(aiQuotas, "config").mockRejectedValue(new Error("Must reuse config"));
  const result = await aiQuotas.snapshot(subject, "chat", new Date("2026-10-27T00:00:00Z"), undefined, {
    state,
    config: { enabled: true, revision: 1, rules: [] },
  });
  expect(result).toMatchObject({ enabled: true, balances: [] });
  expect(read).not.toHaveBeenCalled();
  expect(config).not.toHaveBeenCalled();
});
