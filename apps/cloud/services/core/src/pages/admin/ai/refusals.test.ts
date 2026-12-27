import { expect, test } from "bun:test";
import { type AiModel, type AiModelPricing, type AiModelVariant, type AiProvider, hasBillableAiPricing } from "@k2b/cloud/shared";
import { validateAiCatalogModel } from "../../../../../../../../packages/cloud/src/ai/model-catalog";
import { AiModelInputSchema, AiProviderTypeSchema } from "../../../../../../../../packages/cloud/src/shared/ai-models";
import { AiAdminConflict, AiAdminError } from "./client";
import { aiAreaMessages } from "./messages";
import {
  aiProviderRuns,
  failureReason,
  modelRefused,
  modelRefusedByServer,
  newModelRefused,
  providerRefused,
  variantRefused,
  variantRefusedByServer,
} from "./refusals";

const words = (locale: "en" | "de") => aiAreaMessages.resolve([locale]).t;
const t = words("en");
const provider = (type: AiProvider["type"], dataBoundary: AiProvider["dataBoundary"] = "hosted") => ({ type, dataBoundary }) as AiProvider;
const patch = (over: Partial<AiModel> = {}) => ({
  label: "Demo",
  providerModel: "vendor/demo",
  kind: "chat" as const,
  capabilities: [],
  contextWindow: null,
  ...over,
});
const free = { provider: provider("openai-compatible"), variants: [], slots: [], limitsMissing: false };

test("a value the schema of a model refuses is said at its field, in both languages and without a technical name", () => {
  const cases: [over: Partial<AiModel>, field: string, en: string][] = [
    [{ label: "" }, "label", "Enter a name."],
    [{ providerModel: "" }, "providerModel", "Enter the provider model ID."],
    [{ contextWindow: -1 }, "contextWindow", "Enter a whole number above 0."],
    [{ maxOutputTokens: 1.5 }, "maxOutputTokens", "Enter a whole number above 0."],
    [{ temperature: 3 }, "temperature", "Enter a number from 0 to 2."],
    [{ maxLoadedTools: 1.5 }, "maxLoadedTools", "Enter a whole number."],
    [{ maxToolRounds: 1.5 }, "maxToolRounds", "Enter a whole number."],
    [{ extraBody: { model: "x" } }, "extraBody", "Cloud sets “model” itself. Remove it."],
    [{ extraBody: { reasoning: {} } }, "extraBody", "The thinking level sets “reasoning”. Remove it here."],
    [{ extraBody: { options: 5 } }, "extraBody", "“options” needs an object in curly brackets."],
    [{ extraBody: { options: { temperature: 1 } } }, "extraBody", "Cloud sets “options.temperature” itself. Remove it."],
    [{ extraBody: { constructor: {} } }, "extraBody", "“constructor” is not possible as a name. Remove it."],
    [{ extraBody: { text: "a".repeat(9000) } }, "extraBody", "These parameters are too long. At most 8 KiB fit."],
    [{ pricing: { inputPerMillion: 1, outputPerMillion: 1_000_001 } }, "outputPerMillion", "Enter 0 to 1,000,000 with at most 6 decimals."],
    [{ pricing: { inputPerMillion: 0.0000001, outputPerMillion: 1 } }, "inputPerMillion", "Enter 0 to 1,000,000 with at most 6 decimals."],
    [{ icon: { kind: "image", dataUrl: "data:image/png;base64,".padEnd(28_001, "a") } }, "icon", t.iconUploadFailed],
  ];
  for (const [over, field, en] of cases) {
    expect(modelRefused(t, patch(over), free)).toEqual({ [field]: en });
    const de = Object.values(modelRefused(words("de"), patch(over), free))[0];
    expect(de).toBeString();
    expect(de).not.toBe(en);
  }
  expect(modelRefused(t, patch(), free)).toEqual({});
  expect(newModelRefused(t, { ...patch(), id: "fast" })).toEqual({ id: t.modelIdClass });
  expect(newModelRefused(t, { ...patch(), id: "demo" })).toEqual({});
});

test("the form refuses exactly what the model catalog refuses about type, limits and prices", () => {
  const prices: Record<string, (AiModelPricing | null)[]> = {
    text: [null, { inputPerMillion: 0, outputPerMillion: 0 }, { inputPerMillion: 1, outputPerMillion: 2 }],
    audio: [null, { audioPerSecond: 0.1 }],
  };
  let compared = 0;
  for (const type of AiProviderTypeSchema.options)
    for (const boundary of ["hosted", "restricted"] as const)
      for (const kind of ["chat", "decision", "transcription", "live-transcription"] as const)
        for (const contextWindow of [null, 8000])
          for (const maxOutputTokens of kind === "decision" ? [null] : [null, 4000])
            for (const pricing of prices[kind.endsWith("transcription") ? "audio" : "text"]!) {
              const model = patch({
                kind,
                contextWindow,
                maxOutputTokens,
                pricing,
                capabilities: kind === "transcription" || kind === "live-transcription" ? [kind] : [],
              });
              const at = provider(type, boundary);
              let server = false;
              try {
                validateAiCatalogModel(AiModelInputSchema.parse({ ...model, id: "demo" }), at);
              } catch {
                server = true;
              }
              const limitsMissing = kind === "chat" && hasBillableAiPricing(pricing) && !(contextWindow && maxOutputTokens);
              const form = Object.keys(modelRefused(t, model, { ...free, provider: at, limitsMissing })).length > 0;
              expect({ type, boundary, kind, contextWindow, maxOutputTokens, pricing, refused: form }).toEqual({
                type,
                boundary,
                kind,
                contextWindow,
                maxOutputTokens,
                pricing,
                refused: server,
              });
              compared++;
            }
  expect(compared).toBeGreaterThan(300);
  expect(aiProviderRuns({ type: "vllm-realtime" }, "chat")).toBe(false);
});

test("what depends on the variants and on where a model is set stands at the type or the capabilities", () => {
  const variant = (slug: string, over: Partial<AiModelVariant> = {}) =>
    ({ slug, pricing: null, maxOutputTokens: null, ...over }) as AiModelVariant;
  const decision = patch({ kind: "decision", contextWindow: 8000 });
  expect(modelRefused(t, decision, { ...free, variants: [variant("standard"), variant("quick")] })).toEqual({ kind: t.kindHasVariants });
  expect(modelRefused(t, decision, { ...free, variants: [variant("standard", { maxOutputTokens: 5 })] })).toEqual({
    kind: t.kindHasVariants,
  });
  expect(modelRefused(t, decision, { ...free, variants: [variant("standard")] })).toEqual({});
  expect(modelRefused(t, decision, { ...free, slots: ["fast"] })).toEqual({ kind: t.modelStillSet({ p: t.slot_fast }) });
  expect(modelRefused(t, patch(), { ...free, slots: ["fast", "vision"] })).toEqual({
    capabilities: t.modelStillSet({ p: t.slot_vision }),
  });
});

test("a stored provider and a variant say it at their fields too", () => {
  const stored = { label: "Demo", baseUrl: "https://ki.example.org/v1", dataBoundary: "hosted" as const };
  expect(providerRefused(t, stored, true)).toEqual({});
  expect(providerRefused(t, { ...stored, label: "", baseUrl: "ki.example.org" }, true)).toEqual({
    label: t.nameMissing,
    baseUrl: t.addressInvalidHelp,
  });
  expect(providerRefused(t, { ...stored, baseUrl: "ftp://ki.example.org" }, true)).toEqual({ baseUrl: t.addressInvalidHelp });
  expect(providerRefused(t, { ...stored, baseUrl: null }, true)).toEqual({ baseUrl: t.addressInvalidHelp });
  expect(providerRefused(t, { ...stored, baseUrl: null }, false)).toEqual({});
  expect(variantRefused(t, { label: "Quick", reasoningEffort: "Very High", maxOutputTokens: 0 })).toEqual({
    reasoningEffort: t.effortInvalid,
    maxOutputTokens: t.countInvalid,
  });
  expect(variantRefused(t, { label: "你好", slug: "" })).toEqual({ slug: t.variantNameInvalid });
  expect(variantRefused(t, { label: "Quick", slug: "quick" }, ["standard", "quick"])).toEqual({ slug: t.variantNameInvalid });
});

test("an answer of the server that names a field stands there, and every other reason follows the general sentence", () => {
  const answer = (reason: string, status = 400, code?: string) => new AiAdminError(reason, status, code, reason);
  expect(modelRefusedByServer(t, answer("extraBody.foo: This parameter is owned by Cloud."))).toEqual({
    extraBody: "“foo” is not accepted. Change or remove it.",
  });
  expect(modelRefusedByServer(t, answer("temperature: Too big: expected number to be <=2"))).toEqual({ temperature: t.temperatureInvalid });
  expect(modelRefusedByServer(t, answer("pricing.inputPerMillion: Too big"))).toEqual({ inputPerMillion: t.priceInvalid });
  expect(modelRefusedByServer(t, answer("Malformed PNG image.", 422, "MALFORMED_IMAGE"))).toEqual({ icon: t.iconUploadFailed });
  expect(variantRefusedByServer(t, answer("This ID is already in use.", 400, "id_taken"))).toEqual({ slug: t.variantNameInvalid });
  for (const unknown of ["A new rule of the server.", "kind: Something new", "somethingElse: Invalid"]) {
    expect(modelRefusedByServer(t, answer(unknown))).toBeUndefined();
    expect(failureReason(t, answer(unknown))).toBe(unknown);
  }
  expect(failureReason(t, answer("Internal server error", 500))).toBeUndefined();
  expect(failureReason(t, answer("Model or provider no longer exists.", 404, "model_not_found"))).toBe(t.entryGone);
  expect(failureReason(t, answer("User not found", 400, "access_invalid"))).toBe(t.accessGone);
  expect(failureReason(t, new AiAdminConflict(null, null, ""))).toBe(t.changedReload);
  const lost = new TypeError("No connection to the server.");
  lost.cause = "Failed to fetch";
  expect(failureReason(t, lost)).toBe("No connection to the server.");
  expect(failureReason(t, new TypeError("x is undefined"))).toBeUndefined();
});
