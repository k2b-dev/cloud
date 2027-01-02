import {
  type AiExtraBodyIssue,
  type AiModel,
  AiModelInputSchema,
  AiModelPatchSchema,
  type AiModelSlot,
  type AiModelVariant,
  AiPriceSchema,
  type AiProvider,
  AiProviderPatchSchema,
  AiVariantInputSchema,
  AiVariantPatchSchema,
  aiExtraBodyIssues,
  aiModelSupportsSlot,
  hasBillableAiPricing,
} from "@k2b/cloud/shared";
import type { z } from "zod";
import { connectionLost } from "../_area/failure";
import { AiAdminConflict, AiAdminError } from "./client";
import type { tokenDraft } from "./PriceFields";
import { type AiAreaMessages, aiSlotLabel } from "./presentation";

type PriceField = keyof ReturnType<typeof tokenDraft> | "audioPerSecond";
type Input<Schema extends z.ZodType> = Schema extends z.ZodType ? keyof z.input<Schema> : never;
/** What stands at which field of a form. Empty: nothing the server would refuse. */
export type Refused<Field extends string> = Partial<Record<Field, string>>;
export type ModelRefused = Refused<Input<typeof AiModelInputSchema> | PriceField>;
/** `model` is what only the page of the model can correct. */
export type VariantRefused = Refused<Input<typeof AiVariantInputSchema> | PriceField | "model">;

/**
 * What a field accepts, in the reader's words. Each field of the server's schema has a line, so a new one asks for its
 * words when types are checked. `null` marks a field whose control only offers what the server accepts.
 */
const modelWords = (t: AiAreaMessages): Record<Input<typeof AiModelInputSchema>, string | null> => ({
  id: t.modelIdClass,
  providerModel: t.providerModelMissing,
  label: t.nameMissing,
  description: null,
  kind: null,
  capabilities: null,
  contextWindow: t.countInvalid,
  maxOutputTokens: t.countInvalid,
  outputTokenLimit: null,
  temperature: t.temperatureInvalid,
  extraBody: t.extraParamsInvalid,
  maxLoadedTools: t.wholeNumberInvalid,
  maxToolRounds: t.wholeNumberInvalid,
  pricing: t.priceInvalid,
  icon: t.iconUploadFailed,
  enabled: null,
});
const variantWords = (t: AiAreaMessages): Record<Input<typeof AiVariantInputSchema>, string | null> => ({
  slug: t.variantNameInvalid,
  label: t.nameMissing,
  hint: null,
  reasoningEffort: t.effortInvalid,
  maxOutputTokens: t.countInvalid,
  pricing: t.priceInvalid,
  extraBody: t.extraParamsInvalid,
  showInPicker: null,
  position: null,
});

/** The most signs of a parameter's name in a reason, so the reason fits the room of its field's hint. */
const NAME_MOST = 28;
const shortName = (name: string) => (name.length > NAME_MOST ? `${name.slice(0, NAME_MOST - 1)}…` : name);

/** The first parameter the server refuses, named as the person typed it, and what to do about it. */
const extraBodyWords = (t: AiAreaMessages, body: unknown) => {
  const issue = body && typeof body === "object" ? aiExtraBodyIssues(body as Record<string, unknown>)[0] : undefined;
  if (!issue) return t.extraParamsInvalid;
  const p = shortName(issue.path.join("."));
  const words: Record<AiExtraBodyIssue["problem"], string> = {
    size: t.extraParamsTooLong,
    json: t.extraParamsInvalid,
    unsafe: t.extraParamsUnsafe({ p }),
    reserved: t.extraParamsReserved({ p }),
    settings: t.extraParamsReserved({ p }),
    thinking: t.extraParamsThinking({ p }),
    object: t.extraParamsObject({ p }),
  };
  return words[issue.problem];
};

/**
 * Checks what a form is about to send with the server's own schema, and says at each field what it accepts. A field
 * without words is left to the server, whose answer then stands in the general line.
 */
const refusedBy = <Field extends string>(
  t: AiAreaMessages,
  schema: z.ZodType,
  words: Record<Field, string | null>,
  value: Record<string, unknown>,
) => {
  const refused: Record<string, string> = {};
  for (const { path } of schema.safeParse(value).error?.issues ?? []) {
    const field = String(path[0]);
    if (field === "pricing") {
      for (const [key, price] of Object.entries(value.pricing ?? {}))
        if (!AiPriceSchema.safeParse(price).success) refused[key] = t.priceInvalid;
    } else if (field === "extraBody") refused.extraBody = extraBodyWords(t, value.extraBody);
    else {
      const said = field in words ? words[field as Field] : null;
      if (said) refused[field] = said;
    }
  }
  return refused;
};

/** What the server would refuse about a stored provider. */
export const providerRefused = (
  t: AiAreaMessages,
  patch: Pick<z.input<typeof AiProviderPatchSchema>, "label" | "baseUrl" | "dataBoundary">,
  addressRequired: boolean,
): Refused<"label" | "baseUrl"> => ({
  ...(addressRequired && !patch.baseUrl ? { baseUrl: t.addressInvalidHelp } : {}),
  // the data boundary is a choice, which only offers what the server accepts
  ...refusedBy(t, AiProviderPatchSchema, { label: t.nameMissing, baseUrl: t.addressInvalidHelp, dataBoundary: null }, patch),
});

/** What a provider runs, by the rules of `validateAiCatalogModel`. */
export const aiProviderRuns = (provider: Pick<AiProvider, "type"> & Partial<Pick<AiProvider, "dataBoundary">>, kind: AiModel["kind"]) => {
  if (kind === "chat") return provider.type !== "vllm-realtime";
  if (kind === "decision") return provider.type === "openai-compatible";
  if (provider.dataBoundary === "restricted") return false;
  return kind === "live-transcription" ? provider.type === "vllm-realtime" : ["openai", "openai-compatible"].includes(provider.type);
};

/**
 * The limits a chat model with a price still needs, by the rule of `validateAiCatalogModel`: the model itself and each of
 * its variants needs a context window, which only the model has, and an output limit of its own or of the model.
 */
export const missingLimits = (
  model: Pick<AiModel, "kind" | "contextWindow"> & Partial<Pick<AiModel, "maxOutputTokens" | "outputTokenLimit" | "pricing">>,
  variants: readonly Pick<AiModelVariant, "maxOutputTokens" | "pricing">[] = [],
) => {
  const billed = [{ maxOutputTokens: null, pricing: null }, ...variants].filter(
    (own) => model.kind === "chat" && hasBillableAiPricing(own.pricing ?? model.pricing),
  );
  return {
    contextWindow: billed.length > 0 && !model.contextWindow,
    maxOutputTokens: billed.some((own) => !(own.maxOutputTokens ?? model.maxOutputTokens ?? model.outputTokenLimit)),
  };
};

/** Whether a model has variants or values of its own that only a chat model can have. */
export const hasOwnValues = (variants: readonly AiModelVariant[], audio = false) =>
  variants.some((one) => one.slug !== "standard" || (audio ? one.pricing : one.maxOutputTokens));

type ModelPatch = z.input<typeof AiModelPatchSchema> & Pick<AiModel, "kind" | "capabilities" | "contextWindow">;

/** What the server would refuse about a stored model, by its schema and by the rules of the model catalog. */
export const modelRefused = (
  t: AiAreaMessages,
  patch: ModelPatch,
  stored: {
    provider: AiProvider;
    variants: readonly AiModelVariant[];
    /** The classes and tools this model or a variant of it is set for. */
    slots: readonly AiModelSlot[];
    /** The output limit the provider names, which counts where none is entered. */
    outputTokenLimit?: number | null;
  },
): ModelRefused => {
  const { kind } = patch;
  const audio = kind === "transcription" || kind === "live-transcription";
  const unsupported = stored.slots.filter((slot) => !aiModelSupportsSlot(slot, { kind, capabilities: patch.capabilities }));
  const missing = missingLimits({ ...patch, outputTokenLimit: stored.outputTokenLimit }, stored.variants);
  const own = kind !== "chat" && hasOwnValues(stored.variants, audio);
  return {
    ...(kind === "decision" && !patch.contextWindow ? { contextWindow: t.contextMissing } : {}),
    ...(missing.contextWindow ? { contextWindow: t.limitMissing } : {}),
    ...(missing.maxOutputTokens ? { maxOutputTokens: t.limitMissing } : {}),
    ...(unsupported.length
      ? {
          [stored.slots.every((slot) => aiModelSupportsSlot(slot, { kind, capabilities: ["vision", "live-transcription"] }))
            ? "capabilities"
            : "kind"]: t.modelStillSet({ p: unsupported.map((slot) => aiSlotLabel(t, slot)).join(", ") }),
        }
      : {}),
    ...(own ? { kind: t.kindHasVariants } : {}),
    ...(aiProviderRuns(stored.provider, kind) ? {} : { kind: t.kindNotHere }),
    ...refusedBy(t, AiModelPatchSchema, modelWords(t), patch),
  };
};

/** What the server would refuse about models that are added. */
export const newModelRefused = (t: AiAreaMessages, model: z.input<typeof AiModelInputSchema>): ModelRefused =>
  refusedBy(t, AiModelInputSchema, modelWords(t), model);

type VariantPatch = z.input<typeof AiVariantPatchSchema> & Partial<Pick<AiModelVariant, "maxOutputTokens" | "pricing">>;

/** What the server would refuse about a variant of a stored model; a new one has a `slug`. */
export const variantRefused = (
  t: AiAreaMessages,
  variant: VariantPatch & { slug?: string },
  model: Pick<AiModel, "kind" | "contextWindow" | "maxOutputTokens" | "outputTokenLimit" | "pricing"> & {
    variants: readonly Pick<AiModelVariant, "slug">[];
  },
): VariantRefused => {
  const missing = missingLimits({
    ...model,
    pricing: variant.pricing ?? model.pricing,
    maxOutputTokens: variant.maxOutputTokens ?? model.maxOutputTokens,
  });
  const own = variant.slug !== undefined || variant.reasoningEffort || variant.extraBody || variant.pricing || variant.maxOutputTokens;
  return {
    ...(missing.contextWindow ? { model: t.variantNeedsContext } : {}),
    ...(model.kind !== "chat" && own ? { model: t.variantNeedsChat } : {}),
    ...(missing.maxOutputTokens ? { maxOutputTokens: t.limitMissing } : {}),
    ...refusedBy(t, variant.slug === undefined ? AiVariantPatchSchema : AiVariantInputSchema, variantWords(t), variant),
    ...(model.variants.some((one) => one.slug === variant.slug) ? { slug: t.variantNameInvalid } : {}),
  };
};

/**
 * What an answer of the server says at a field: only what a person can correct there and what these words are true for.
 * The form checks every rule it has words for before it sends. So a refused field without such words here is a rule only
 * the server knows, and `failureReason` says it.
 */
const refusedByServer = (t: AiAreaMessages, failure: unknown): { extraBody: string } | undefined => {
  const p = failure instanceof AiAdminError ? /^extraBody\.([^\s:]+): /.exec(failure.reason ?? "")?.[1] : undefined;
  return p ? { extraBody: t.extraParamsRefused({ p: shortName(p) }) } : undefined;
};
export const modelRefusedByServer = (t: AiAreaMessages, failure: unknown): ModelRefused | undefined =>
  failure instanceof AiAdminError && failure.code === "MALFORMED_IMAGE" ? { icon: t.iconUploadFailed } : refusedByServer(t, failure);
export const variantRefusedByServer = (t: AiAreaMessages, failure: unknown): VariantRefused | undefined =>
  failure instanceof AiAdminError && failure.code === "id_taken" ? { slug: t.variantNameInvalid } : refusedByServer(t, failure);

/** What a person calls the fields of these forms. */
const fieldLabels = (
  t: AiAreaMessages,
): Record<
  Exclude<Input<typeof AiModelInputSchema | typeof AiVariantInputSchema | typeof AiProviderPatchSchema> | PriceField, "position" | "logo">,
  string
> => ({
  id: t.modelId,
  slug: t.variantId,
  label: t.name,
  type: t.type,
  baseUrl: t.baseUrl,
  dataBoundary: t.dataBoundary,
  providerModel: t.providerModelId,
  description: t.description,
  hint: t.hint,
  kind: t.kind,
  capabilities: t.caps,
  contextWindow: t.ctx,
  maxOutputTokens: t.maxOut,
  outputTokenLimit: t.maxOut,
  temperature: t.temperature,
  reasoningEffort: t.thinkingLevel,
  extraBody: t.extraParams,
  maxLoadedTools: t.toolLoaded,
  maxToolRounds: t.toolRounds,
  pricing: t.prices,
  inputPerMillion: t.inPrice,
  outputPerMillion: t.outPrice,
  cacheReadPerMillion: t.cachedInput,
  cacheWritePerMillion: t.cacheWrite,
  audioPerSecond: t.priceSecond,
  icon: t.iconLabel,
  enabled: t.active,
  showInPicker: t.showInPicker,
});
const fieldLabel = (t: AiAreaMessages, field: string) => new Map(Object.entries(fieldLabels(t))).get(field) ?? field;
/** The first refused field with its name, for a form that does not show that field. */
export const refusedWithName = (t: AiAreaMessages, fields: Refused<string>) => {
  const [field = "", words = ""] = Object.entries(fields)[0] ?? [];
  return `${fieldLabel(t, field)}: ${words}`;
};

/**
 * Why a step failed that no field can say: the lost connection in the reader's words, a known reason, or else what the
 * server says. `undefined` when the server itself failed, whose words name no reason.
 */
export const failureReason = (t: AiAreaMessages, failure: unknown): string | undefined => {
  if (failure instanceof AiAdminConflict) return t.changedReload;
  if (failure instanceof AiAdminError) {
    if (failure.code === "model_not_found") return t.entryGone;
    if (failure.code === "boundary_fixed") return t.boundaryFixed;
    if (failure.code === "access_invalid") return t.accessGone;
    if (failure.code === "restricted_boundary") return t.kindNotHere;
    if (failure.status >= 500) return undefined;
    // the server names a field by its technical name: "pricing.inputPerMillion: Too small, label: Too small"
    return failure.reason?.replace(
      /(^|, )([A-Za-z]+)(?:\.([^\s:,]+))?: /g,
      (_, before: string, field: string, part: string | undefined) =>
        `${before}${fieldLabel(t, field === "pricing" && part ? part : field)}: `,
    );
  }
  return connectionLost(failure);
};
