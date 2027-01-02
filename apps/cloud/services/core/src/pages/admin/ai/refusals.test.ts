import { expect, test } from "bun:test";
import {
  type AiModel,
  AiModelInputSchema,
  type AiModelVariant,
  type AiProvider,
  AiProviderPatchSchema,
  AiVariantInputSchema,
} from "@k2b/cloud/shared";
import { MOST } from "../_area/failure";
import { AiAdminConflict, AiAdminError } from "./client";
import { aiAreaMessages } from "./messages";
import { aiSlotLabel } from "./presentation";
import {
  failureReason,
  modelRefused,
  modelRefusedByServer,
  newModelRefused,
  providerRefused,
  refusedWithName,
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
const free = { provider: provider("openai-compatible"), variants: [], slots: [] };

test("each hint of a field that can be refused is as long as its errors, which take its room, or both fit one line of a phone", () => {
  const ONE_LINE = 48;
  for (const locale of ["en", "de"] as const) {
    const t = words(locale);
    // the longest name of a parameter a reason shows
    const p = "n".repeat(28);
    const set = { p: [aiSlotLabel(t, "balanced"), aiSlotLabel(t, "vision")].join(", ") };
    const parameters = [t.extraParamsTooLong, t.extraParamsInvalid, t.extraParamsUnsafe({ p }), t.extraParamsReserved({ p })];
    parameters.push(t.extraParamsThinking({ p }), t.extraParamsObject({ p }), t.extraParamsRefused({ p }));
    const fields: [hint: string, errors: string[], line?: number][] = [
      [t.displayNameHint, [t.nameMissing]],
      [t.nameHint, [t.nameMissing]],
      [`${t.urlRequired} ${t.addressHint}`, [t.addressInvalidHelp, t.testFailNet]],
      [`${t.urlOptional} ${t.addressHint}`, [t.addressInvalidHelp, t.testFailNet]],
      [t.iconUploadHint, [t.iconUploadFailed]],
      [t.providerModelHint, [t.providerModelMissing]],
      [t.kindHint, [t.kindNotHere]],
      [t.kindVariantsHint, [t.kindNotHere, t.kindHasVariants]],
      [t.kindSetHint(set), [t.kindNotHere, t.modelStillSet(set)]],
      [t.capsHelp, [t.modelStillSet({ p: aiSlotLabel(t, "vision") })]],
      [t.ctxHint, [t.countInvalid, t.limitMissing, t.contextMissing]],
      [t.maxOutHelp, [t.countInvalid, t.limitMissing]],
      [t.temperatureHelp, [t.temperatureInvalid]],
      [t.unlimitedHint, [t.wholeNumberInvalid]],
      [t.extraParamsHelp, parameters],
      [t.mergeHelp, parameters],
      [t.modelIdHelp, [t.modelIdUnique, t.modelIdClass]],
      [t.variantNameHint, [t.nameMissing]],
      [`${t.variantNameHint} ${t.variantIdHint}`, [t.nameMissing, t.variantNameInvalid]],
      [t.effortHint, [t.effortInvalid]],
      // two prices stand side by side, also on a phone
      [t.priceHint, [t.priceInvalid], 0],
      [t.cacheFallback, [t.priceInvalid], 0],
    ];
    for (const [hint, errors, line = ONE_LINE] of fields)
      for (const error of errors)
        expect({ hint, error, fits: error.length <= Math.max(hint.length, line) }).toEqual({ hint, error, fits: true });
  }
});

test("the name of a long parameter is cut in a reason, so it fits the room of the hint", () => {
  const long = "y".repeat(60);
  const said = modelRefused(t, patch({ extraBody: { [long]: { constructor: 1 } } } as Partial<AiModel>), free).extraBody;
  expect(said).toBe(t.extraParamsUnsafe({ p: `${long.slice(0, 27)}…` }));
  expect(modelRefusedByServer(t, answer(`extraBody.${long}: Not allowed.`))?.extraBody).toBe(
    t.extraParamsRefused({ p: `${long.slice(0, 27)}…` }),
  );
});

test("a value the schema of a model refuses is said at its field, in both languages and without a technical name", () => {
  const limits = { contextWindow: 8000, maxOutputTokens: 4000 };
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
    [
      { pricing: { inputPerMillion: 1, outputPerMillion: 1_000_001 }, ...limits },
      "outputPerMillion",
      "Enter 0 to 1,000,000 with at most 6 decimals.",
    ],
    [
      { pricing: { inputPerMillion: 0.0000001, outputPerMillion: 1 }, ...limits },
      "inputPerMillion",
      "Enter 0 to 1,000,000 with at most 6 decimals.",
    ],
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
  const model = { kind: "chat" as const, contextWindow: null, maxOutputTokens: null, pricing: null, variants: [] };
  const taken = { ...model, variants: [{ slug: "standard" }, { slug: "quick" }] };
  expect(variantRefused(t, { label: "Quick", reasoningEffort: "Very High", maxOutputTokens: 0 }, model)).toEqual({
    reasoningEffort: t.effortInvalid,
    maxOutputTokens: t.countInvalid,
  });
  expect(variantRefused(t, { label: "你好", slug: "" }, model)).toEqual({ slug: t.variantNameInvalid });
  expect(variantRefused(t, { label: "Quick", slug: "quick" }, taken)).toEqual({ slug: t.variantNameInvalid });
});

test("a price of its own asks for the context window of the model, and a stored other type for the page of the model", () => {
  const price = { inputPerMillion: 1, outputPerMillion: 2 };
  const model = { kind: "chat" as const, contextWindow: null, maxOutputTokens: 32_768, pricing: null, variants: [{ slug: "standard" }] };
  const own = { label: "Quick", slug: "quick", pricing: price };
  for (const t of [words("en"), words("de")]) {
    expect(variantRefused(t, own, model)).toEqual({ model: t.variantNeedsContext });
    expect(variantRefused(t, own, { ...model, maxOutputTokens: null })).toEqual({
      model: t.variantNeedsContext,
      maxOutputTokens: t.limitMissing,
    });
    expect(variantRefused(t, own, { ...model, kind: "decision", contextWindow: 8000 })).toEqual({ model: t.variantNeedsChat });
    // the line above the buttons shows this many signs
    for (const line of [t.variantNeedsContext, t.variantNeedsChat]) expect(line.length).toBeLessThanOrEqual(MOST);
  }
  expect(variantRefused(t, own, { ...model, maxOutputTokens: null, outputTokenLimit: 4096, contextWindow: 8000 })).toEqual({});
  expect(variantRefused(t, { ...own, pricing: null }, model)).toEqual({});
});

const answer = (reason: string, status = 400, code?: string) => new AiAdminError(reason, status, code, reason);

test("whatever field an answer of the server names, a form says it: at a field with words that are true, or in the general line", () => {
  // the fields a person knows are named in the language of the page; only the order of variants has no field anywhere
  const fields = { ...AiModelInputSchema.shape, ...AiVariantInputSchema.shape, ...AiProviderPatchSchema.shape };
  for (const field of [...Object.keys(fields), "somethingNew", "constructor"]) {
    const refused = answer(`${field}: Invalid input`);
    expect([field, modelRefusedByServer(t, refused), variantRefusedByServer(t, refused)]).toEqual([field, undefined, undefined]);
    const said = failureReason(t, refused);
    expect(said).toEndWith(": Invalid input");
    const unnamed = ["position", "logo", "somethingNew", "constructor"].includes(field);
    expect({ field, technical: said === `${field}: Invalid input` }).toEqual({ field, technical: unnamed });
  }
  expect(failureReason(words("de"), answer("pricing: Invalid input, icon.dataUrl: Too big: expected string"))).toBe(
    "Preise: Invalid input, Symbol: Too big: expected string",
  );
  expect(failureReason(t, answer("pricing.inputPerMillion: Too small: expected number to be >=0"))).toBe(
    "Input: Too small: expected number to be >=0",
  );
  expect(failureReason(t, answer("A new rule: of the server."))).toBe("A new rule: of the server.");
  const parameter = answer("extraBody.foo: This parameter is owned by Cloud.");
  for (const refused of [modelRefusedByServer(t, parameter), variantRefusedByServer(t, parameter)])
    expect(refused).toEqual({ extraBody: "“foo” is not accepted. Change or remove it." });
  expect(modelRefusedByServer(t, answer("Malformed PNG image.", 422, "MALFORMED_IMAGE"))).toEqual({ icon: t.iconUploadFailed });
  expect(variantRefusedByServer(t, answer("This ID is already in use.", 400, "id_taken"))).toEqual({ slug: t.variantNameInvalid });
});

test("a refused field the form has no words for never counts as said there", () => {
  // the provider's list names this limit, and no form shows it
  expect(newModelRefused(t, { ...patch(), id: "demo", outputTokenLimit: 1.5 })).toStrictEqual({});
  expect(refusedWithName(t, { contextWindow: t.countInvalid })).toBe("Context window: Enter a whole number above 0.");
});

test("a reason a person knows has words of its own, and a failure of the server names none", () => {
  expect(failureReason(t, answer("Internal server error", 500))).toBeUndefined();
  expect(failureReason(t, answer("Model or provider no longer exists.", 404, "model_not_found"))).toBe(t.entryGone);
  expect(failureReason(t, answer("User not found", 400, "access_invalid"))).toBe(t.accessGone);
  expect(failureReason(t, new AiAdminConflict(null, null, ""))).toBe(t.changedReload);
  const lost = new TypeError("No connection to the server.");
  lost.cause = "Failed to fetch";
  expect(failureReason(t, lost)).toBe("No connection to the server.");
  expect(failureReason(t, new TypeError("x is undefined"))).toBeUndefined();
});
