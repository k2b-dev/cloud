import { z } from "zod";
import { sql } from "../runtime/clients";
import { ConfigConflict } from "../services/config-conflict";
import { stripImageDataUrlMetadata } from "../services/image-metadata";
import { isUniqueViolation } from "../services/postgres";
import { AiModelPricingSchema, hasBillableAiPricing } from "../shared/ai-costs";
import {
  AI_MODEL_CLASSES,
  AiAssignmentSchema,
  type AiModel,
  type AiModelClass,
  AiModelInputSchema,
  AiModelSchema,
  type AiModelVariant,
  type AiProvider,
  AiProviderInputSchema,
  AiProviderSchema,
  AiVariantInputSchema,
  AiVariantSchema,
  aiModelClassFallbackChain,
  aiModelSupportsSlot,
} from "../shared/ai-models";
import { readAiConfigOnce } from "./config-reads";
import { listAiCredentialProviderIds } from "./credentials";
import { AiModelAccessConflict, type AiModelAccessDraft, AiModelAccessInvalid, aiModelAccess } from "./model-access";
import { getAiRequestHeaders, listAiRequestHeaderNames } from "./request-headers";
import type { AiModelProfile } from "./types";

export const lockAiModelCatalog = async (db = sql) => {
  await db`SELECT pg_advisory_xact_lock(hashtext('ai.catalog'))`;
};

type Table = "providers" | "models" | "model_variants" | "model_assignments";
const camel = (key: string) => key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
const snake = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const decode = (value: unknown) =>
  Object.fromEntries(Object.entries(z.record(z.string(), z.unknown()).parse(value)).map(([key, entry]) => [camel(key), entry]));
const jsonColumns = new Set(["capabilities", "icon", "pricing", "extraBody"]);
const parameter = (value: unknown): string | number | boolean | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return JSON.stringify(value);
};
export class AiConfigError extends Error {
  constructor(
    readonly code: "model_not_found" | "invalid_configuration" | "id_taken" | "boundary_fixed" | "restricted_boundary" | "access_invalid",
    message: string,
  ) {
    super(message);
  }
}
/**
 * Someone else changed a model or a variant first. `provider` is the one that runs it now: it may be another one than the
 * person saw, and only its address says so.
 */
export class AiModelConflict extends ConfigConflict {
  constructor(
    current: unknown,
    changedBy: { id: string; name: string } | null,
    changedAt: string,
    readonly provider: AiProvider,
  ) {
    super(current, changedBy, changedAt);
  }
}
/**
 * The database takes each revision of a provider, a model and a variant from `ai.catalog_revision`, for a new one and for
 * every save that names the column `revision`, so no two of them ever had the same one. One that was deleted and created
 * again under the same ID therefore refuses what was typed for the former one. `modelId` names the model that `current`
 * is or belongs to.
 */
export const assertAiRevision = async (
  current: { revision: number; updatedBy: string | null; updatedAt: string },
  revision: number,
  db = sql,
  modelId?: string,
): Promise<void> => {
  if (current.revision === revision) return;
  const [who] = current.updatedBy
    ? await db<
        { id: string; name: string }[]
      >`SELECT id, COALESCE(NULLIF(display_name,''),uid) AS name FROM auth.users WHERE id=${current.updatedBy}::uuid`
    : [];
  if (modelId === undefined) throw new ConfigConflict(current, who ?? null, current.updatedAt);
  throw new AiModelConflict(current, who ?? null, current.updatedAt, await aiModelCatalog.providerOfModel(modelId, db));
};
const readRows = async (table: Table, id?: string, db = sql, lock = false) => {
  const key = table === "model_assignments" ? "slot" : "id";
  // Keep ai.models itself readable by older strict to_jsonb(t) catalog readers.
  const projection = table === "models" ? "to_jsonb(t) || jsonb_build_object('output_token_limit', l.output_token_limit)" : "to_jsonb(t)";
  const join = table === "models" ? " LEFT JOIN ai.model_output_limits l ON l.model_id=t.id" : "";
  const result = await db.unsafe<{ data: unknown }[]>(
    `SELECT ${projection} AS data FROM ai.${table} t${join}${id === undefined ? "" : ` WHERE t.${key}=$1`}${lock ? " FOR UPDATE OF t" : ""}`,
    id === undefined ? [] : [id],
  );
  return result.map((row) => decode(row.data));
};
// A whole table through the shared client is read once per request (`readAiConfigOnce`); a row, a lock or a
// transaction always reads.
const rows = (table: Table, id?: string, db = sql, lock = false) =>
  id === undefined && db === sql && !lock ? readAiConfigOnce(`catalog:${table}`, () => readRows(table)) : readRows(table, id, db, lock);
const write = async (table: Table, value: Record<string, unknown>, actorId: string, db = sql, id?: string) => {
  const entries = Object.entries(value).filter(
    ([key, value]) => value !== undefined && !(table === "models" && key === "outputTokenLimit"),
  );
  const columns = entries.map(([key]) => snake(key));
  // Bind serialized JSON as text; Bun otherwise encodes the string as a JSON scalar.
  const values = entries.map(([key], index) => `$${index + 1}${jsonColumns.has(key) ? "::text::jsonb" : ""}`);
  const params = entries.map(([, value]) => parameter(value));
  if (id === undefined) {
    try {
      await db.unsafe(
        `INSERT INTO ai.${table} (${columns.join(",")},updated_by) VALUES (${values.join(",")},$${params.length + 1}::uuid)`,
        [...params, actorId],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new AiConfigError("id_taken", "This ID is already in use.");
      throw error;
    }
  } else {
    // Only a slot counts by itself, because it is never deleted. For the other tables a trigger replaces the number.
    await db.unsafe(
      `UPDATE ai.${table} SET ${columns.map((key, index) => `${key}=${values[index]}`).join(",")}, revision=revision+1,updated_at=clock_timestamp(),updated_by=$${params.length + 1}::uuid WHERE ${table === "model_assignments" ? "slot" : "id"}=$${params.length + 2}`,
      [...params, actorId, id],
    );
  }
  if (table === "models" && value.outputTokenLimit !== undefined) {
    const modelId = id ?? z.string().parse(value.id);
    if (value.outputTokenLimit === null) {
      await db`DELETE FROM ai.model_output_limits WHERE model_id=${modelId}`;
    } else {
      const limit = AiModelInputSchema.shape.outputTokenLimit.unwrap().unwrap().parse(value.outputTokenLimit);
      await db`INSERT INTO ai.model_output_limits(model_id,output_token_limit) VALUES(${modelId},${limit})
        ON CONFLICT(model_id) DO UPDATE SET output_token_limit=EXCLUDED.output_token_limit`;
    }
  }
};
const requireRow = <T>(value: T | undefined): T => {
  if (!value) throw new AiConfigError("model_not_found", "Model or provider no longer exists.");
  return value;
};
/** A list passes the credential IDs and header names it read once for all providers; one provider reads its own. */
const presentProvider = async (
  value: Record<string, unknown>,
  db = sql,
  read?: { credentialIds: readonly string[]; headerNames: Record<string, string[]> },
): Promise<AiProvider> => {
  const id = z.string().parse(value.id);
  return AiProviderSchema.parse({
    ...value,
    credentialSet: (read?.credentialIds ?? (await listAiCredentialProviderIds(db))).includes(id),
    requestHeaderNames: read
      ? (Object.hasOwn(read.headerNames, id) && read.headerNames[id]) || []
      : Object.keys(await getAiRequestHeaders(id, db)).sort(),
  });
};
const validateProvider = (provider: z.infer<typeof AiProviderInputSchema>) => {
  if (["openai-compatible", "vllm-realtime"].includes(provider.type) && !provider.baseUrl)
    throw new AiConfigError("invalid_configuration", "OpenAI-compatible providers require a base URL.");
};
const sanitizeModel = (model: z.infer<typeof AiModelInputSchema>) => ({
  ...model,
  icon: model.icon.kind === "image" ? { ...model.icon, dataUrl: stripImageDataUrlMetadata(model.icon.dataUrl) } : model.icon,
});
export const validateAiCatalogModel = (model: z.infer<typeof AiModelInputSchema>, provider: AiProvider) => {
  const audio = model.kind === "transcription" || model.kind === "live-transcription";
  if (model.pricing && audio !== "audioPerSecond" in model.pricing)
    throw new AiConfigError("invalid_configuration", "Transcription takes a per-second price. Chat and decision models take token prices.");
  if (
    model.kind === "chat" &&
    hasBillableAiPricing(model.pricing) &&
    (!model.contextWindow || !(model.maxOutputTokens ?? model.outputTokenLimit))
  )
    throw new AiConfigError("invalid_configuration", "Priced chat models require a context window and a maximum output token limit.");
  if (
    model.kind === "transcription" &&
    (!["openai", "openai-compatible"].includes(provider.type) ||
      model.extraBody ||
      model.capabilities.some((value) => value !== "transcription"))
  )
    throw new AiConfigError(
      "invalid_configuration",
      "Transcription requires an OpenAI-compatible provider and cannot have chat capabilities, parameters or token prices.",
    );
  if (
    model.kind === "live-transcription" &&
    (provider.type !== "vllm-realtime" || model.extraBody || model.capabilities.some((value) => value !== "live-transcription"))
  )
    throw new AiConfigError(
      "invalid_configuration",
      "Live transcription requires a realtime provider and has no chat parameters or token prices.",
    );
  if (
    model.kind === "decision" &&
    (provider.type !== "openai-compatible" ||
      !model.contextWindow ||
      model.capabilities.some((value) => value !== "vision") ||
      model.extraBody ||
      model.temperature !== null ||
      model.maxOutputTokens !== null ||
      model.maxLoadedTools !== null ||
      model.maxToolRounds !== null)
  )
    throw new AiConfigError(
      "invalid_configuration",
      "Decision models require an OpenAI-compatible provider and a context window; only vision and token prices are supported.",
    );
  if (provider.dataBoundary === "restricted" && model.kind !== "chat" && model.kind !== "decision")
    throw new AiConfigError("restricted_boundary", "Providers without a data-protection commitment only support chat models.");
  if (provider.type === "vllm-realtime" && model.kind !== "live-transcription")
    throw new AiConfigError("invalid_configuration", "Realtime providers only support live transcription models.");
  if (model.kind === "chat" && model.capabilities.some((value) => value === "transcription" || value === "live-transcription"))
    throw new AiConfigError("invalid_configuration", "Chat models cannot transcribe audio.");
};
export const aiModelCatalog = {
  async providers(db = sql, admin = true) {
    // Header names come from one read of every provider's headers, never one read per provider.
    const [values, credentialIds, headerNames] = await Promise.all([
      rows("providers", undefined, db),
      listAiCredentialProviderIds(db),
      admin ? listAiRequestHeaderNames(db) : {},
    ]);
    return Promise.all(
      values.map((row) =>
        admin
          ? presentProvider(row, db, { credentialIds, headerNames })
          : AiProviderSchema.parse({ ...row, credentialSet: credentialIds.includes(z.string().parse(row.id)), requestHeaderNames: [] }),
      ),
    );
  },
  async provider(id: string, db = sql, lock = false) {
    return presentProvider(requireRow((await rows("providers", id, db, lock))[0]), db);
  },
  async providerDetail(id: string, db = sql) {
    const provider = await this.provider(id, db);
    return { ...provider, models: (await this.models(db)).filter((model) => model.providerId === id) };
  },
  async modelDetail(id: string, db = sql) {
    const model = await this.model(id, db);
    return {
      ...model,
      variants: (await this.variants(db)).filter((variant) => variant.modelId === id),
      access: (await aiModelAccess.listForAdmin(db))[id],
    };
  },
  async models(db = sql): Promise<AiModel[]> {
    return (await rows("models", undefined, db)).map((row) => AiModelSchema.parse(row));
  },
  async model(id: string, db = sql, lock = false): Promise<AiModel> {
    return AiModelSchema.parse(requireRow((await rows("models", id, db, lock))[0]));
  },
  async providerOfModel(modelId: string, db = sql): Promise<AiProvider> {
    return this.provider((await this.model(modelId, db)).providerId, db);
  },
  /** Every model with whether its provider makes no data-protection commitment, for model access. */
  async accessModels(db = sql) {
    const restricted = new Set((await this.providers(db)).filter((p) => p.dataBoundary === "restricted").map((p) => p.id));
    return (await this.models(db)).map((model) => ({ id: model.id, restricted: restricted.has(model.providerId) }));
  },
  async variants(db = sql): Promise<AiModelVariant[]> {
    return (await rows("model_variants", undefined, db))
      .map((row) => AiVariantSchema.parse(row))
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  },
  async variant(id: string, db = sql, lock = false): Promise<AiModelVariant> {
    return AiVariantSchema.parse(requireRow((await rows("model_variants", id, db, lock))[0]));
  },
  async assignments(db = sql) {
    return (await rows("model_assignments", undefined, db)).map((row) => AiAssignmentSchema.parse(row));
  },
  /**
   * Calls and cost of the last 14 days for every class, by the class people asked for: one statement and at most one
   * row per class, however many calls there are (the `started_at` index bounds the scan to the 14 days).
   */
  async classUsage(db = sql): Promise<{ class: AiModelClass; calls: number; cost: number | null; unknownCosts: number }[]> {
    const rows = await db<
      { class: string; calls: number; cost: number | null; unknownCosts: number }[]
    >`SELECT requested_class AS class,count(*)::int AS calls,
      count(*) FILTER (WHERE cost IS NULL)::int AS "unknownCosts",
      sum(cost)::float8 AS cost FROM ai.inference_calls WHERE requested_class IS NOT NULL AND started_at>=now()-interval '14 days'
      GROUP BY requested_class`;
    return rows.flatMap((row) => {
      const modelClass = AI_MODEL_CLASSES.find((value) => value === row.class);
      return modelClass ? [{ class: modelClass, calls: row.calls, cost: row.cost, unknownCosts: row.unknownCosts }] : [];
    });
  },
  async assignmentsForAdmin(db = sql) {
    const assignments = await this.assignments(db);
    const usage = await db<
      { class: string; app: string | null; task: string; calls: number }[]
    >`SELECT requested_class AS class,app_id AS app,task,count(*)::int AS calls FROM ai.inference_calls WHERE requested_class IS NOT NULL AND started_at>=now()-interval '14 days' GROUP BY requested_class,app_id,task`;
    return assignments.map((assignment) => {
      const modelClass = AI_MODEL_CLASSES.find((value) => value === assignment.slot);
      const fallbackChain = modelClass ? aiModelClassFallbackChain(modelClass) : [];
      const effectiveClass = modelClass
        ? ([modelClass, ...fallbackChain].find((value) => assignments.some((row) => row.slot === value && row.variantId)) ?? null)
        : null;
      return { ...assignment, fallbackChain, effectiveClass, usage: usage.filter((row) => row.class === assignment.slot) };
    });
  },
  async createProvider(input: z.input<typeof AiProviderInputSchema>, actorId: string) {
    const data = AiProviderInputSchema.parse(input);
    validateProvider(data);
    if (data.logo) data.logo = stripImageDataUrlMetadata(data.logo);
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      await write("providers", data, actorId, db);
      return this.provider(data.id, db);
    });
  },
  async updateProvider(id: string, patch: z.infer<ReturnType<typeof AiProviderInputSchema.partial>>, revision: number, actorId: string) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const current = await this.providerDetail(id, db);
      await assertAiRevision(current, revision, db);
      const data = AiProviderInputSchema.parse({ ...AiProviderInputSchema.strip().parse(current), ...patch, id });
      // Running chats and background tasks keep a resolved model, so this boundary never changes after creation.
      if (data.dataBoundary !== current.dataBoundary && [data.dataBoundary, current.dataBoundary].includes("restricted"))
        throw new AiConfigError(
          "boundary_fixed",
          "A provider without a data-protection commitment keeps that boundary. Create a new provider for another boundary.",
        );
      validateProvider(data);
      if (data.logo) data.logo = stripImageDataUrlMetadata(data.logo);
      for (const model of (await this.models(db)).filter((model) => model.providerId === id))
        validateAiCatalogModel(model, { ...current, ...data });
      if (data.type !== current.type || data.baseUrl !== current.baseUrl) {
        await db`DELETE FROM ai.provider_credentials WHERE provider_id=${id}`;
        await db`DELETE FROM ai.provider_request_headers WHERE provider_id=${id}`;
      }
      await write(
        "providers",
        {
          ...data,
          ...(data.type !== current.type || data.baseUrl !== current.baseUrl
            ? { status: "unknown", statusCode: null, statusMessage: null, statusCheckedAt: null }
            : {}),
        },
        actorId,
        db,
        id,
      );
      return this.provider(id, db);
    });
  },
  async createModels(providerId: string, inputs: z.input<typeof AiModelInputSchema>[], actorId: string) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const provider = await this.provider(providerId, db, true);
      const result: AiModel[] = [];
      for (const input of inputs) {
        const data = sanitizeModel(AiModelInputSchema.parse(input));
        validateAiCatalogModel(data, provider);
        if (data.kind === "transcription" || data.kind === "live-transcription") data.capabilities = [data.kind];
        await write("models", { ...data, providerId }, actorId, db);
        await write(
          "model_variants",
          { ...AiVariantInputSchema.parse({ slug: "standard", label: "Standard" }), id: data.id, modelId: data.id },
          actorId,
          db,
        );
        result.push(await this.model(data.id, db));
      }
      await aiModelAccess.syncModels(await this.accessModels(db), [], db);
      return result;
    });
  },
  async updateModel(
    id: string,
    patch: Partial<z.infer<typeof AiModelInputSchema>>,
    revision: number,
    actorId: string,
    access?: AiModelAccessDraft,
  ) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const current = await this.modelDetail(id, db);
      await assertAiRevision(current, revision, db, id);
      const data = sanitizeModel(AiModelInputSchema.parse({ ...AiModelInputSchema.strip().parse(current), ...patch, id }));
      const provider = await this.provider(current.providerId, db);
      validateAiCatalogModel(data, provider);
      if (access?.entries.length && provider.dataBoundary === "restricted")
        throw new AiConfigError("restricted_boundary", "Models without a data-protection commitment cannot be shared for chat.");
      if (data.kind === "transcription" || data.kind === "live-transcription") data.capabilities = [data.kind];
      const variants = (await this.variants(db)).filter((variant) => variant.modelId === id);
      if (data.kind !== "chat" && variants.some((v) => v.slug !== "standard"))
        throw new AiConfigError("invalid_configuration", "Non-chat models only have a standard variant.");
      const variantIds = variants.map((variant) => variant.id);
      for (const variant of variants)
        validateAiCatalogModel(
          { ...data, pricing: variant.pricing ?? data.pricing, maxOutputTokens: variant.maxOutputTokens ?? data.maxOutputTokens },
          provider,
        );
      for (const assignment of await this.assignments(db))
        if (assignment.variantId && variantIds.includes(assignment.variantId)) validateAiSlot(assignment.slot, data);
      if (access) {
        try {
          await aiModelAccess.syncModels(await this.accessModels(db), [{ ...access, modelId: id }], db);
        } catch (error) {
          if (error instanceof AiModelAccessConflict) {
            const detail = await this.modelDetail(id, db);
            throw new AiModelConflict(detail, null, detail.updatedAt, provider);
          }
          if (error instanceof AiModelAccessInvalid) throw new AiConfigError("access_invalid", error.message);
          throw error;
        }
      }
      await write("models", data, actorId, db, id);
      return this.model(id, db);
    });
  },
  async createVariant(modelId: string, input: z.input<typeof AiVariantInputSchema>, actorId: string) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const model = await this.model(modelId, db, true);
      if (model.kind !== "chat") throw new AiConfigError("invalid_configuration", "Non-chat models only have a standard variant.");
      const data = AiVariantInputSchema.parse(input);
      validateAiCatalogModel(
        { ...model, pricing: data.pricing ?? model.pricing, maxOutputTokens: data.maxOutputTokens ?? model.maxOutputTokens },
        await this.provider(model.providerId, db),
      );
      if (data.slug === "standard") throw new AiConfigError("invalid_configuration", "The standard variant already exists.");
      const id = `${modelId}:${data.slug}`;
      await write("model_variants", { ...data, id, modelId }, actorId, db);
      return this.variant(id, db);
    });
  },
  async updateVariant(id: string, patch: Partial<z.infer<typeof AiVariantInputSchema>>, revision: number, actorId: string) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const current = await this.variant(id, db, true);
      await assertAiRevision(current, revision, db, current.modelId);
      const data = AiVariantInputSchema.parse({ ...AiVariantInputSchema.strip().parse(current), ...patch, slug: current.slug });
      const model = await this.model(current.modelId, db);
      validateAiCatalogModel(
        { ...model, pricing: data.pricing ?? model.pricing, maxOutputTokens: data.maxOutputTokens ?? model.maxOutputTokens },
        await this.provider(model.providerId, db),
      );
      if (model.kind !== "chat" && (data.reasoningEffort || data.extraBody || data.pricing || data.maxOutputTokens))
        throw new AiConfigError("invalid_configuration", "Non-chat variants do not support overrides.");
      await write("model_variants", data, actorId, db, id);
      return this.variant(id, db);
    });
  },
  async assign(slot: import("../shared/ai-models").AiModelSlot, variantId: string | null, revision: number, actorId: string) {
    return sql.begin(async (db) => {
      await lockAiModelCatalog(db);
      const current = AiAssignmentSchema.parse(requireRow((await rows("model_assignments", slot, db, true))[0]));
      await assertAiRevision((await this.assignmentsForAdmin(db)).find((assignment) => assignment.slot === slot) ?? current, revision, db);
      if (variantId) {
        const variant = await this.variant(variantId, db);
        const model = await this.model(variant.modelId, db);
        validateAiSlot(slot, model);
        if ((await this.provider(model.providerId, db)).dataBoundary === "restricted")
          throw new AiConfigError(
            "restricted_boundary",
            "Models without a data-protection commitment cannot be assigned to classes or tools.",
          );
      }
      await write("model_assignments", { variantId }, actorId, db, slot);
      return requireRow((await this.assignments(db)).find((row) => row.slot === slot));
    });
  },
};
export const validateAiSlot = (slot: import("../shared/ai-models").AiModelSlot, model: Pick<AiModel, "kind" | "capabilities">) => {
  if (!aiModelSupportsSlot(slot, model)) throw new AiConfigError("invalid_configuration", "The model does not support this assignment.");
};
export const flattenAiModelVariant = (provider: AiProvider, model: AiModel, variant: AiModelVariant): AiModelProfile => ({
  id: variant.id,
  kind: model.kind,
  modelId: model.id,
  providerId: provider.id,
  label: model.label,
  variantLabel: variant.label,
  description: variant.hint || model.description,
  icon: model.icon,
  showInPicker: variant.showInPicker,
  provider: provider.type,
  model: model.providerModel,
  enabled: provider.enabled && model.enabled,
  capabilities: model.capabilities,
  dataBoundary: provider.dataBoundary,
  baseURL: provider.baseUrl ?? undefined,
  contextWindow: model.contextWindow ?? undefined,
  temperature: model.temperature ?? undefined,
  maxOutputTokens: variant.maxOutputTokens ?? model.maxOutputTokens ?? undefined,
  outputTokenLimit: model.outputTokenLimit ?? undefined,
  reasoningEffort: variant.reasoningEffort ?? undefined,
  extraBody: { ...model.extraBody, ...variant.extraBody },
  maxLoadedTools: model.maxLoadedTools ?? undefined,
  maxToolRounds: model.maxToolRounds ?? undefined,
  pricing: variant.pricing ? AiModelPricingSchema.parse({ ...model.pricing, ...variant.pricing }) : (model.pricing ?? undefined),
});
export const readAiModelProfiles = async (db = sql): Promise<AiModelProfile[]> => {
  const [providers, models, variants] = await Promise.all([
    aiModelCatalog.providers(db, false),
    aiModelCatalog.models(db),
    aiModelCatalog.variants(db),
  ]);
  return variants.flatMap((variant) => {
    const model = models.find((model) => model.id === variant.modelId);
    const provider = providers.find((provider) => provider.id === model?.providerId);
    return model && provider ? [flattenAiModelVariant(provider, model, variant)] : [];
  });
};
