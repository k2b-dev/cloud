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
} from "@k2b/cloud/shared";
import type { z } from "zod";
import { connectionLost } from "../_area/failure";
import { AiAdminConflict, AiAdminError } from "./client";
import type { tokenDraft } from "./PriceFields";
import { type AiAreaMessages, aiSlotLabel } from "./presentation";

type PriceField = keyof ReturnType<typeof tokenDraft> | "audioPerSecond";
type Input<Schema extends z.ZodType> = keyof z.input<Schema>;
/** What stands at which field of a form. Empty: nothing the server would refuse. */
export type Refused<Field extends string> = Partial<Record<Field, string>>;
export type ModelRefused = Refused<Input<typeof AiModelInputSchema> | PriceField>;
export type VariantRefused = Refused<Input<typeof AiVariantInputSchema> | PriceField>;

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

/** The first parameter the server refuses, named as the person typed it, and what to do about it. */
const extraBodyWords = (t: AiAreaMessages, body: unknown) => {
  const issue = body && typeof body === "object" ? aiExtraBodyIssues(body as Record<string, unknown>)[0] : undefined;
  if (!issue) return t.extraParamsInvalid;
  const p = issue.path.join(".");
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

/** Checks what a form is about to send with the server's own schema, and says at each field what it accepts. */
const refusedBy = <Field extends string>(
  t: AiAreaMessages,
  schema: z.ZodType,
  words: Record<Field, string | null>,
  value: Record<string, unknown>,
) => {
  const refused: Partial<Record<string, string>> = {};
  for (const { path } of schema.safeParse(value).error?.issues ?? []) {
    const field = String(path[0]);
    if (field === "pricing") {
      for (const [key, price] of Object.entries(value.pricing ?? {}))
        if (!AiPriceSchema.safeParse(price).success) refused[key] = t.priceInvalid;
    } else if (field === "extraBody") refused.extraBody = extraBodyWords(t, value.extraBody);
    else if (field in words) refused[field] = words[field as Field] ?? undefined;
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
    /** Whether a price asks for a limit that no field and no provider names. */
    limitsMissing: boolean;
  },
): ModelRefused => {
  const { kind } = patch;
  const audio = kind === "transcription" || kind === "live-transcription";
  const unsupported = stored.slots.filter((slot) => !aiModelSupportsSlot(slot, { kind, capabilities: patch.capabilities }));
  const own = kind !== "chat" && stored.variants.some((one) => one.slug !== "standard" || (audio ? one.pricing : one.maxOutputTokens));
  return {
    ...(kind === "decision" && !patch.contextWindow ? { contextWindow: t.contextMissing } : {}),
    ...(stored.limitsMissing && !patch.contextWindow ? { contextWindow: t.limitMissing } : {}),
    ...(stored.limitsMissing && !patch.maxOutputTokens ? { maxOutputTokens: t.limitMissing } : {}),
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

/** What the server would refuse about a variant; a new one has a `slug`. */
export const variantRefused = (
  t: AiAreaMessages,
  variant: z.input<typeof AiVariantPatchSchema> & { slug?: string },
  taken: readonly string[] = [],
): VariantRefused => ({
  ...refusedBy(t, variant.slug === undefined ? AiVariantPatchSchema : AiVariantInputSchema, variantWords(t), variant),
  ...(variant.slug !== undefined && taken.includes(variant.slug) ? { slug: t.variantNameInvalid } : {}),
});

/**
 * The field an answer of the server names first ("extraBody.model: …"), in the words of this form. The form checks the
 * same rules before it sends, so this is what only a newer server refuses.
 */
const refusedByServer = <Field extends string>(
  t: AiAreaMessages,
  failure: unknown,
  words: Record<Field, string | null>,
): Partial<Record<string, string>> | undefined => {
  if (!(failure instanceof AiAdminError)) return undefined;
  if (failure.code === "MALFORMED_IMAGE" && "icon" in words) return { icon: t.iconUploadFailed };
  const [, field = "", rest = ""] = /^([A-Za-z]+)((?:\.[^\s:]+)*): /.exec(failure.reason ?? "") ?? [];
  if (field === "extraBody" && rest) return { extraBody: t.extraParamsRefused({ p: rest.slice(1) }) };
  if (field === "pricing" && rest) return { [rest.slice(1)]: t.priceInvalid };
  const said = field in words ? words[field as Field] : undefined;
  return said ? { [field]: said } : undefined;
};
export const modelRefusedByServer = (t: AiAreaMessages, failure: unknown): ModelRefused | undefined =>
  refusedByServer(t, failure, modelWords(t));
export const variantRefusedByServer = (t: AiAreaMessages, failure: unknown): VariantRefused | undefined =>
  failure instanceof AiAdminError && failure.code === "id_taken"
    ? { slug: t.variantNameInvalid }
    : refusedByServer(t, failure, variantWords(t));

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
    return failure.status < 500 ? failure.reason : undefined;
  }
  return connectionLost(failure);
};
