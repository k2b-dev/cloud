import { createHash } from "node:crypto";
import type { Tool, ToolContext, ToolResolver } from "@k2b/nessi";
import { z } from "zod";
import {
  isChatCapabilityAction,
  isPersonVisibleCapabilityAction,
  isPersonVisibleCapabilityQuery,
  resolveCapabilityActionWording,
  resolveCapabilityOperationTitle,
  resolveCapabilityQueryDoneTitle,
} from "../_internal/capabilities";
import { capabilityReviewView } from "../_internal/capability-reviews";
import {
  CAPABILITY_APPROVAL_REASON_FIELD,
  CAPABILITY_APPROVAL_REASON_MAX_CHARS,
  type CapabilityActionWording,
  capabilityActionSubject,
  capabilityApprovalReason,
  capabilityApprovalText,
} from "../_internal/capability-sentences";
import type { listApps } from "../_internal/registry";
import { capabilityToolInputSchema } from "../capabilities/calls";
import {
  type CapabilityActionManifest,
  type CapabilityActionReviewData,
  type CapabilityQueryManifest,
  type CloudResourceRef,
  cloudResourceRefAppId,
  LinkedCloudResourceReferenceSchema,
  resolveCapabilityResourceReader,
} from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import type { RequestActor } from "../server";
import type { RequestAuthority } from "../server/middleware/auth";
import { discoverableAppEntries } from "../services/app-discovery";
import { resolveAppIdentityPresentation } from "../shared/app-presentation";
import { DEFAULT_LOCALE } from "../shared/locale";
import { recordRejectedAiCapability } from "./capability-execution";
import { AiCapabilityExecutionError } from "./capability-result";
import { type AiBoundView, createCurrentViewTool } from "./current-view";
import { CLOUD_AI_DEFERRED_BUILTIN_TOOL_NAMES } from "./default-tools";
import type { AiFormCapabilityConsent } from "./forms";
import { addCloudResourceHrefs } from "./resource-refs";
import { type AiToolPreparationContext, defineAiTool, type PreparedAiTools, prepareAiTools } from "./tools";
import type { AiConversationService, AiLoadToolsResult, AiRuntimeTool, AiToolPresentation } from "./types";

export type AiCapabilityKind = "query" | "action";

export type AiCapabilityCatalogItem = {
  /** Stable public identity used by Skills, discovery, loading, and persistence. */
  name: string;
  /** Provider-safe function name used only for model tool definitions and calls. */
  providerName: string;
  appId: string;
  appName: string;
  appDescription: string;
  kind: AiCapabilityKind;
  title: string;
  description: string;
};

export type AiCapabilityAppCatalogItem = {
  appId: string;
  appName: string;
  description: string;
};

export type AiCapabilityCatalogEntry = AiCapabilityCatalogItem & {
  /** Trusted stored-chat binding, never a model-provided resource. */
  place?: CloudResourceRef;
  app: CapabilityRegistryEntry;
  operation: CapabilityQueryManifest | CapabilityActionManifest;
  /**
   * What people see in tool rows and approvals, in the locale the catalog was built for. The model keeps
   * the base `title`, `description`, and schemas: they are prompt text, and stable prompts do not change
   * with the reader's language.
   */
  display: {
    appName: string;
    title: string;
    /** Queries: what a finished call did, when the app gives a past form in this locale. */
    doneTitle?: string;
  };
};

export type AiToolKind = "builtin" | AiCapabilityKind;

export type AiToolCatalogItem = {
  name: string;
  title: string;
  description: string;
  kind: AiToolKind;
  appId?: string;
};

type AiToolCatalogEntry = AiToolCatalogItem & {
  searchText: string;
  runtimeTool?: AiRuntimeTool;
  capability?: AiCapabilityCatalogEntry;
};

export type AiRememberableCapabilityApprovals = ReadonlyMap<string, string>;

/**
 * Why `load_tools` could not make a requested name callable:
 * - `skill`: the name is an Assistant Skill; load_skill loads it, not load_tools;
 * - `unknown`: no tool has this exact name;
 * - `not_offered_in_turn`: the tool exists, but this turn's client or task does not provide it;
 * - `not_allowed`: the conversation's fixed tool scope excludes it;
 * - `app_offline`: the app operation is not in the live registry now.
 */
export const AI_TOOL_UNAVAILABLE_REASONS = ["unknown", "skill", "not_offered_in_turn", "not_allowed", "app_offline"] as const;
export type AiToolUnavailableReason = (typeof AI_TOOL_UNAVAILABLE_REASONS)[number];

const DEFAULT_SEARCH_LIMIT = 20;
const searchQuery = z.string().trim().min(1).max(200);
const DEFAULT_APP_LIST_LIMIT = 20;
const MAX_APP_LIST_LIMIT = 25;
const MAX_APP_DIRECTORY_DESCRIPTION_CHARS = 2_000;
const MAX_UNAVAILABLE_LOADED_NAMES = 10;

const providerSafeSegment = (value: string): string =>
  [...value]
    .map((character) => {
      if (/^[a-zA-Z0-9-]$/.test(character)) return character;
      if (character === "_") return "__";
      if (character === ".") return "_dot_";
      return `_u${character.codePointAt(0)!.toString(16)}_`;
    })
    .join("");

/** Readable, collision-safe name within the strictest common provider limit. */
export const aiCapabilityToolName = (appId: string, kind: AiCapabilityKind, localId: string): string => {
  const full = `${providerSafeSegment(appId)}__${kind}__${providerSafeSegment(localId)}`;
  if (full.length <= 64) return full;
  const suffix = createHash("sha256").update(full).digest("hex").slice(0, 12);
  return `${full.slice(0, 50)}__${suffix}`;
};

/** Stable qualified identity shared by capability consumers outside provider transports. */
export const aiCapabilityId = (appId: string, localId: string): string => `${appId}.${localId}`;

/** Build the compact, deterministic directory of apps in the current live registry. */
export const buildAiCapabilityAppCatalog = (apps: readonly CapabilityRegistryEntry[]): AiCapabilityAppCatalogItem[] => {
  const seen = new Set<string>();
  return [...apps]
    .sort(
      (left, right) =>
        left.appId.localeCompare(right.appId) ||
        left.appName.localeCompare(right.appName) ||
        left.appDescription.localeCompare(right.appDescription) ||
        left.endpoint.localeCompare(right.endpoint),
    )
    .flatMap((app) => {
      if (seen.has(app.appId)) return [];
      seen.add(app.appId);
      return [{ appId: app.appId, appName: app.appName, description: app.appDescription }];
    });
};

/**
 * Build one deterministic, immutable view of the current live registry. `locale` selects the human
 * presentation in `display`; model-facing fields always stay in the app's base presentation.
 */
const doneTitleOf = (
  kind: "query" | "action",
  operation: CapabilityQueryManifest | CapabilityActionManifest,
  catalog: CapabilityRegistryEntry["presentation"],
  locale: string | undefined,
): { doneTitle?: string } => {
  if (kind !== "query") return {};
  const doneTitle = locale ? resolveCapabilityQueryDoneTitle(operation, catalog, locale) : catalog?.doneTitles?.[operation.localId];
  return doneTitle ? { doneTitle } : {};
};

const buildCapabilityCatalog = (
  apps: CapabilityRegistryEntry[],
  locale?: string,
  place?: { ref: CloudResourceRef; tools: readonly string[] },
  history = false,
): AiCapabilityCatalogEntry[] => {
  const entries = [...apps]
    .sort(
      (left, right) =>
        left.appId.localeCompare(right.appId) ||
        left.manifest.manifestHash.localeCompare(right.manifest.manifestHash) ||
        left.appName.localeCompare(right.appName) ||
        left.endpoint.localeCompare(right.endpoint),
    )
    .flatMap((app) => {
      const appName = locale
        ? resolveAppIdentityPresentation({ name: app.appName, description: app.appDescription, presentation: app.appPresentation }, locale)
            .name
        : app.appName;
      return [
        ...app.manifest.actions
          .filter(isPersonVisibleCapabilityAction)
          .filter((action) => history || isChatCapabilityAction(app.appId, action.localId))
          .filter(
            (action) =>
              history ||
              !app.manifest.types.some((type) => type.assistant?.tools.includes(action.localId)) ||
              (place?.ref.type === `${app.appId}.${action.target}` &&
                place.tools.includes(action.localId) &&
                app.manifest.types.some(
                  (type) => `${app.appId}.${type.localId}` === place.ref.type && type.assistant?.tools.includes(action.localId),
                )),
          )
          .map((operation) => ({ app, appName, operation, kind: "action" as const })),
        ...app.manifest.queries
          .filter(isPersonVisibleCapabilityQuery)
          .map((operation) => ({ app, appName, operation, kind: "query" as const })),
      ];
    })
    .map(
      ({ app, appName, operation, kind }): AiCapabilityCatalogEntry => ({
        ...(kind === "action" &&
        place?.ref.type === `${app.appId}.${operation.target}` &&
        app.manifest.types.some((type) => type.assistant?.tools.includes(operation.localId))
          ? { place: place.ref }
          : {}),
        name: aiCapabilityId(app.appId, operation.localId),
        providerName: aiCapabilityToolName(app.appId, kind, operation.localId),
        appId: app.appId,
        appName: app.appName,
        appDescription: app.appDescription,
        kind,
        title: operation.title,
        description: operation.description,
        app,
        operation,
        display: {
          appName,
          title: locale
            ? resolveCapabilityOperationTitle(operation, kind === "action" ? "actions" : "queries", app.presentation, locale)
            : operation.title,
          ...doneTitleOf(kind, operation, app.presentation, locale),
        },
      }),
    )
    .sort((left, right) => left.name.localeCompare(right.name));

  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.name)) return false;
    seen.add(entry.name);
    return true;
  });
};

/** Callable tools; place Actions are offered only with the current stored-place selection. */
export const buildAiCapabilityCatalog = (
  apps: CapabilityRegistryEntry[],
  locale?: string,
  place?: { ref: CloudResourceRef; tools: readonly string[] },
): AiCapabilityCatalogEntry[] => buildCapabilityCatalog(apps, locale, place);

/** Historical metadata and read-only recovery include place Actions even after access or consent was lost. */
export const buildAiCapabilityHistoryCatalog = (apps: CapabilityRegistryEntry[], locale?: string): AiCapabilityCatalogEntry[] =>
  buildCapabilityCatalog(apps, locale, undefined, true);

const boundedLimit = (value: number | undefined, fallback: number, maximum: number): number => {
  if (!Number.isInteger(value) || Number(value) <= 0) return fallback;
  return Math.min(Number(value), maximum);
};

export const listAiCapabilityApps = (
  apps: readonly AiCapabilityAppCatalogItem[],
  input: { cursor?: string; limit?: number },
): { apps: AiCapabilityAppCatalogItem[]; page: { hasMore: boolean; nextCursor?: string } } => {
  const start = input.cursor ? apps.findIndex((app) => app.appId > input.cursor!) : 0;
  const offset = start < 0 ? apps.length : start;
  const limit = boundedLimit(input.limit, DEFAULT_APP_LIST_LIMIT, MAX_APP_LIST_LIMIT);
  const page = apps.slice(offset, offset + limit);
  const hasMore = offset + page.length < apps.length;
  return {
    apps: [...page],
    page: {
      hasMore,
      ...(hasMore && page.length > 0 ? { nextCursor: page.at(-1)!.appId } : {}),
    },
  };
};

const normalizeSearchText = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const searchTerms = (value: string): string[] => {
  const terms = normalizeSearchText(value).split(" ").filter(Boolean);
  const meaningful = terms.filter((term) => term.length >= 2);
  return [...new Set(meaningful.length > 0 ? meaningful : terms)];
};

const searchTermForms = (term: string): string[] => {
  const forms = new Set([term]);
  if (term.length > 3 && term.endsWith("s") && !term.endsWith("ss")) forms.add(term.slice(0, -1));
  if (term.length > 4 && term.endsWith("es")) forms.add(term.slice(0, -2));
  if (term.length > 4 && term.endsWith("ies")) forms.add(`${term.slice(0, -3)}y`);
  return [...forms];
};

const searchWordForms = (value: string): Set<string> => new Set(searchTerms(value).flatMap(searchTermForms));

const includesSearchTerm = (words: ReadonlySet<string>, term: string): boolean => searchTermForms(term).some((form) => words.has(form));

const includesSearchPhrase = (text: string, phrase: string): boolean => ` ${text} `.includes(` ${phrase} `);

const toolTitle = (name: string): string =>
  name
    .split("_")
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");

export const buildAiToolCatalog = (
  builtIns: readonly AiRuntimeTool[],
  capabilities: readonly AiCapabilityCatalogEntry[],
): AiToolCatalogEntry[] =>
  [
    ...builtIns.map(
      (runtimeTool): AiToolCatalogEntry => ({
        name: runtimeTool.def.name,
        title: toolTitle(runtimeTool.def.name),
        description: runtimeTool.def.description,
        kind: "builtin",
        searchText: "",
        runtimeTool,
      }),
    ),
    ...capabilities.map(
      (capability): AiToolCatalogEntry => ({
        name: capability.name,
        title: capability.title,
        description: capability.description,
        kind: capability.kind,
        appId: capability.appId,
        searchText: `${capability.appName} ${capability.appDescription}`,
        capability,
      }),
    ),
  ].sort((left, right) => left.name.localeCompare(right.name));

const searchAiToolTerm = (
  catalog: readonly AiToolCatalogEntry[],
  input: { query: string; appId?: string },
): { tools: AiToolCatalogItem[] } => {
  const phrase = normalizeSearchText(input.query);
  const terms = searchTerms(input.query);
  if (!phrase || terms.length === 0) return { tools: [] };
  const matches = catalog
    .filter((entry) => !input.appId || entry.appId === input.appId)
    .flatMap((entry) => {
      const name = normalizeSearchText(entry.name);
      const title = normalizeSearchText(entry.title);
      const localizedTitle = normalizeSearchText(entry.capability?.display.title ?? "");
      const identity = `${name} ${title} ${localizedTitle}`;
      const app = normalizeSearchText(`${entry.appId ?? ""} ${entry.searchText}`);
      const description = normalizeSearchText(entry.description);
      const identityWords = searchWordForms(identity);
      const appWords = input.appId ? new Set<string>() : searchWordForms(app);
      const descriptionWords = searchWordForms(description);
      let matchedTerms = 0;
      let score = 0;
      if (name === phrase || title === phrase || localizedTitle === phrase) score += 100;
      else if (includesSearchPhrase(identity, phrase)) score += 50;
      if (!input.appId && app === phrase) score += 40;
      else if (!input.appId && includesSearchPhrase(app, phrase)) score += 20;
      if (includesSearchPhrase(description, phrase)) score += 15;
      for (const term of terms) {
        const identityMatch = includesSearchTerm(identityWords, term);
        const appMatch = includesSearchTerm(appWords, term);
        const descriptionMatch = includesSearchTerm(descriptionWords, term);
        if (identityMatch || appMatch || descriptionMatch) matchedTerms += 1;
        if (identityMatch) score += 8;
        if (appMatch) score += 6;
        if (descriptionMatch) score += 4;
      }
      return matchedTerms > 0 ? [{ entry, matchedTerms, score }] : [];
    })
    .sort(
      (left, right) =>
        right.matchedTerms - left.matchedTerms || right.score - left.score || left.entry.name.localeCompare(right.entry.name),
    )
    .slice(0, DEFAULT_SEARCH_LIMIT);
  // appId is a discovery hint, not the conversation's authorization scope. The
  // resolver has already removed inaccessible, unoffered and disallowed tools.
  // Keep successful scoped searches precise; recover a mistaken owner once.
  if (matches.length === 0 && input.appId) {
    return searchAiToolTerm(
      catalog.filter((entry) => entry.appId !== input.appId),
      { query: input.query },
    );
  }
  return {
    tools: matches.map(({ entry }) => ({
      name: entry.name,
      title: entry.title,
      description: entry.description,
      kind: entry.kind,
      ...(entry.appId ? { appId: entry.appId } : {}),
    })),
  };
};

/** Give each term a turn before filling additional slots from the same ranking. */
export const searchAiTools = (
  catalog: readonly AiToolCatalogEntry[],
  input: { query: string | readonly string[]; appId?: string },
): { tools: AiToolCatalogItem[] } => {
  if (typeof input.query === "string") return searchAiToolTerm(catalog, { query: input.query, appId: input.appId });
  const terms = new Set(input.query.map(normalizeSearchText).filter(Boolean));
  const groups = [...terms].map((query) => searchAiToolTerm(catalog, { query, appId: input.appId }).tools);
  const hits = new Map<string, AiToolCatalogItem>();
  for (let rank = 0; rank < DEFAULT_SEARCH_LIMIT; rank++) {
    for (const group of groups) {
      const hit = group[rank];
      if (hit) hits.set(hit.name, hit);
      if (hits.size === DEFAULT_SEARCH_LIMIT) return { tools: [...hits.values()] };
    }
  }
  return { tools: [...hits.values()] };
};

/** `null` when the registry could not be read. */
const resolveCapabilityRegistry = async (
  listRegistry: () => Promise<CapabilityRegistryEntry[]>,
  onError?: (error: unknown) => void,
): Promise<CapabilityRegistryEntry[] | null> => {
  try {
    return await listRegistry();
  } catch (error) {
    onError?.(error);
    return null;
  }
};

const SCHEMA_KEYS = new Set([
  "$ref",
  "type",
  "description",
  "format",
  "default",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "properties",
  "required",
  "items",
  "prefixItems",
  "additionalItems",
  "additionalProperties",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "nullable",
  "$defs",
  "definitions",
]);

type SchemaReductionContext = {
  root: Record<string, unknown>;
  mirrorNames: Map<string, string>;
  mirrors: Record<string, Record<string, unknown>>;
};

/** A local reference into the input schema: the root (`#`) or one of its `$defs` or `definitions`. */
const localReference = (
  reference: unknown,
  root: Record<string, unknown>,
): { identity: string; keyword: string; name: string; schema: unknown } | null => {
  if (reference === "#") {
    const { $defs: _defs, definitions: _definitions, ...schema } = root;
    return { identity: "#", keyword: "$defs", name: "root", schema };
  }
  const match = typeof reference === "string" ? /^#\/(\$defs|definitions)\/([^/]+)$/.exec(reference) : null;
  if (!match) return null;
  const [, keyword, encodedName] = match;
  const name = encodedName!.replace(/~1/g, "/").replace(/~0/g, "~");
  const definitions = root[keyword!];
  if (!definitions || typeof definitions !== "object" || !Object.hasOwn(definitions, name)) return null;
  return { identity: `${keyword}/${name}`, keyword: keyword!, name, schema: Reflect.get(definitions, name) };
};

/** Whether a raw schema reaches a tuple; `visited` keeps each definition to one visit per question. */
const containsTuple = (value: unknown, context: SchemaReductionContext, key?: string, visited = new Set<string>()): boolean => {
  if (key === "const" || key === "enum" || key === "default" || key === "required" || key === "type") return false;
  if (Array.isArray(value)) return value.some((item) => containsTuple(item, context, undefined, visited));
  if (!value || typeof value !== "object") return false;
  if (key === "properties" || key === "$defs" || key === "definitions") {
    return Object.values(value).some((schema) => containsTuple(schema, context, undefined, visited));
  }
  if (Object.hasOwn(value, "prefixItems") || Array.isArray(Reflect.get(value, "items"))) return true;
  const reference = localReference(Reflect.get(value, "$ref"), context.root);
  if (reference && !visited.has(reference.identity)) {
    visited.add(reference.identity);
    if (containsTuple(reference.schema, context, undefined, visited)) return true;
  }
  return Object.entries(value).some(([childKey, childValue]) => containsTuple(childValue, context, childKey, visited));
};

const reduceSchemaValue = (value: unknown, context: SchemaReductionContext, key?: string, merged = false): unknown => {
  if (key === "const" || key === "default") return structuredClone(value);
  if (Array.isArray(value)) {
    if (key === "required" || key === "enum" || key === "type") return structuredClone(value);
    return value.map((item) => reduceSchemaValue(item, context, undefined, merged));
  }
  if (!value || typeof value !== "object") return value;
  if (key === "properties" || key === "$defs" || key === "definitions") {
    return Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, reduceSchemaValue(schema, context, undefined, merged)]));
  }

  const output: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    if (!SCHEMA_KEYS.has(childKey) || (merged && childKey === "default")) continue;
    // Tuple widening can make surrounding union branches overlap, so their defaults belong to the app.
    const unionMerged =
      merged ||
      ((childKey === "anyOf" || childKey === "oneOf") &&
        Array.isArray(childValue) &&
        childValue.some((branch) => containsTuple(branch, context)));
    output[childKey] = reduceSchemaValue(childValue, context, childKey, unionMerged);
  }
  if (output.oneOf !== undefined) {
    if (output.anyOf === undefined) output.anyOf = output.oneOf;
    else {
      output.allOf = [...(Array.isArray(output.allOf) ? output.allOf : []), { anyOf: output.anyOf }, { anyOf: output.oneOf }];
      delete output.anyOf;
    }
    delete output.oneOf;
  }

  const positions = Array.isArray(output.prefixItems) ? output.prefixItems : Array.isArray(output.items) ? output.items : null;
  if (positions) {
    const rest = Array.isArray(output.prefixItems) ? output.items : output.additionalItems;
    // Extra items of an open tuple may be anything, so the AI side must not narrow them to the positions.
    const schemas = rest === undefined || rest === true ? [] : rest === false ? positions : [...positions, rest];
    // Position-erased branches must leave defaults to the app's authoritative tuple schema.
    const mergedSchemas = schemas.some((schema) => JSON.stringify(schema) !== JSON.stringify(schemas[0]))
      ? schemas.map((schema) => reduceSchemaValue(schema, context, undefined, true))
      : schemas;
    const distinct = mergedSchemas.filter(
      (schema, index) => mergedSchemas.findIndex((candidate) => JSON.stringify(candidate) === JSON.stringify(schema)) === index,
    );
    output.items = distinct.length === 0 ? {} : distinct.length === 1 ? distinct[0] : { anyOf: distinct };
    if (rest === false)
      output.maxItems = Math.min(typeof output.maxItems === "number" ? output.maxItems : positions.length, positions.length);
  }
  delete output.prefixItems;
  delete output.additionalItems;
  if (output.items === false) output.maxItems = 0;
  // Zod drops array bounds without an item schema, so "any item" stays an empty schema.
  if (typeof output.items === "boolean") output.items = {};
  const reference = merged ? localReference(output.$ref, context.root) : null;
  if (reference) {
    const { identity, keyword, name } = reference;
    const definitions = context.root[keyword];
    const mirrors = context.mirrors[keyword] ?? {};
    context.mirrors[keyword] = mirrors;
    let mirrorName = context.mirrorNames.get(identity);
    if (mirrorName === undefined) {
      mirrorName = `${name}.ai`;
      for (
        let suffix = 1;
        (definitions && typeof definitions === "object" && Object.hasOwn(definitions, mirrorName)) || Object.hasOwn(mirrors, mirrorName);
        suffix++
      ) {
        mirrorName = `${name}.ai${suffix}`;
      }
      // Reserve the mirror before descending so recursive refs never reach default-bearing originals.
      context.mirrorNames.set(identity, mirrorName);
      mirrors[mirrorName] = {};
      mirrors[mirrorName] = reduceSchemaValue(reference.schema, context, undefined, true);
    }
    output.$ref = `#/${keyword}/${mirrorName.replace(/~/g, "~0").replace(/\//g, "~1")}`;
  }
  return output;
};

/**
 * Keep the provider-useful shape while leaving authoritative validation in the target app.
 * Tuples reach the model as bounded arrays of their item schemas and `oneOf` as `anyOf`, because loosened branches may
 * overlap; the app still validates exact tuple positions and exclusive unions.
 */
export const reduceAiCapabilityInputSchema = (schema: Record<string, unknown>): Record<string, unknown> => {
  const context: SchemaReductionContext = { root: schema, mirrorNames: new Map(), mirrors: {} };
  const reduced = reduceSchemaValue(schema, context) as Record<string, unknown>;
  for (const [keyword, mirrors] of Object.entries(context.mirrors)) {
    const definitions = reduced[keyword];
    reduced[keyword] = { ...(definitions && typeof definitions === "object" ? definitions : {}), ...mirrors };
  }
  return reduced;
};

export const aiCapabilityInputSchema = (schema: Record<string, unknown>): z.ZodType =>
  z.fromJSONSchema(reduceAiCapabilityInputSchema(schema));

/** How people read calls of one loaded Action in the turn's locale; derived from the live catalog only. */
export const aiCapabilityActionWording = (entry: AiCapabilityCatalogEntry, locale: string | undefined): CapabilityActionWording =>
  resolveCapabilityActionWording(entry.operation as CapabilityActionManifest, entry.app.presentation, locale ?? DEFAULT_LOCALE);

/**
 * An Action that waits for approval lets the model say why it wants it. The field exists only for the model:
 * Cloud removes it before review, authorization, and execution. An app field of the same name wins.
 */
const offersApprovalReason = (entry: AiCapabilityCatalogEntry): boolean => {
  if (entry.kind !== "action" || (entry.operation as CapabilityActionManifest).approval === "none") return false;
  const properties = entry.operation.inputSchema.properties;
  return Boolean(properties && typeof properties === "object" && !Object.hasOwn(properties, CAPABILITY_APPROVAL_REASON_FIELD));
};

const withApprovalReason = (schema: Record<string, unknown>): Record<string, unknown> => ({
  ...schema,
  properties: {
    ...(schema.properties as Record<string, unknown>),
    [CAPABILITY_APPROVAL_REASON_FIELD]: {
      type: "string",
      maxLength: CAPABILITY_APPROVAL_REASON_MAX_CHARS,
      description:
        "Optional: one short sentence in the user's language on why this call is needed now. Shown as your reason beside the approval; never put Action input here.",
    },
  },
});

/** Removes model-only approval wording before normalizing review, approval and execution arguments. */
export const aiCapabilityArguments = (operation: CapabilityActionManifest | CapabilityQueryManifest, args: unknown): unknown => {
  if (!("idempotency" in operation) || operation.approval === "none" || !args || typeof args !== "object" || Array.isArray(args))
    return args;
  const properties = operation.inputSchema.properties;
  if (!properties || typeof properties !== "object" || Object.hasOwn(properties, CAPABILITY_APPROVAL_REASON_FIELD)) return args;
  const { [CAPABILITY_APPROVAL_REASON_FIELD]: _reason, ...appArgs } = args as Record<string, unknown>;
  return appArgs;
};

const ToolCatalogItemSchema = z
  .object({
    name: z.string(),
    title: z.string(),
    description: z.string(),
    kind: z.enum(["builtin", "query", "action"]),
    appId: z.string().optional(),
  })
  .strict();

type ToolStateStore = Pick<AiConversationService, "loadTools">;

/** `call` is the name to call the tool by; app operations get a provider-safe name. */
const LoadedToolSchema = z.object({ name: z.string(), call: z.string() }).strict();

/** The one path that makes catalog names callable for the next model turn: load_tools and Skills that name tools use it. */
const createAiToolLoader =
  (input: {
    catalog: readonly AiToolCatalogEntry[];
    eagerNames: ReadonlySet<string>;
    conversationId: string;
    store: ToolStateStore;
    maxLoadedTools?: number;
    unavailableReason?: (name: string) => AiToolUnavailableReason;
  }) =>
  async (names: readonly string[]): Promise<AiLoadToolsResult & { titles: Record<string, string> }> => {
    const catalogByName = new Map(input.catalog.map((entry) => [entry.name, entry]));
    // A provider name the model saw in an earlier call loads its operation, too.
    const byProviderName = new Map(input.catalog.flatMap((entry) => (entry.capability ? [[entry.capability.providerName, entry]] : [])));
    const requested = [...new Set(names)];
    const found = requested.flatMap((name) => {
      const entry = catalogByName.get(name) ?? byProviderName.get(name);
      return entry ? [entry.name] : [];
    });
    const eager = [...new Set(found.filter((name) => input.eagerNames.has(name)))];
    const valid = [...new Set(found.filter((name) => !input.eagerNames.has(name)))];
    const unavailable = requested
      .filter((name) => !catalogByName.has(name) && !byProviderName.has(name))
      .map((name) => ({ name, reason: input.unavailableReason?.(name) ?? ("unknown" as const) }));
    const updated = await input.store.loadTools({
      conversationId: input.conversationId,
      names: valid,
      maxLoadedTools: input.maxLoadedTools,
    });
    const callable = (name: string) => ({ name, call: catalogByName.get(name)?.capability?.providerName ?? name });
    const alreadyLoaded = [...new Set([...eager, ...updated.alreadyLoaded])];
    const titles = Object.fromEntries(
      [...new Set([...updated.loaded, ...alreadyLoaded, ...updated.evicted])].flatMap((name) => {
        const entry = catalogByName.get(name);
        return entry ? [[name, entry.title]] : [];
      }),
    );
    return {
      loaded: updated.loaded.map(callable),
      alreadyLoaded: alreadyLoaded.map(callable),
      unavailable,
      evicted: updated.evicted,
      titles,
    };
  };

export const createAiToolMetaTools = (input: {
  apps: readonly CapabilityRegistryEntry[];
  catalog: readonly AiToolCatalogEntry[];
  eagerNames: ReadonlySet<string>;
  conversationId: string;
  store: ToolStateStore;
  maxLoadedTools?: number;
  unavailableLoadedNames?: readonly string[];
  /** Whether this turn offers app operations, offers none, or its fixed scope exclude all of them. */
  appOperations?: "not_offered" | "not_allowed" | "offered";
  /** Why a requested name that is not in `catalog` cannot be loaded; defaults to `unknown`. */
  unavailableReason?: (name: string) => AiToolUnavailableReason;
}) => {
  const apps = buildAiCapabilityAppCatalog(input.apps);
  const directoryEntries: string[] = [];
  let directoryLength = 0;
  for (const app of apps) {
    const entry = `${app.appId} (${app.appName.replace(/[<>\r\n]+/g, " ")})`;
    const addedLength = entry.length + (directoryEntries.length > 0 ? 2 : 0);
    if (directoryLength + addedLength > MAX_APP_DIRECTORY_DESCRIPTION_CHARS) break;
    directoryEntries.push(entry);
    directoryLength += addedLength;
  }
  const hiddenAppCount = apps.length - directoryEntries.length;
  const liveAppDirectory =
    directoryEntries.length > 0
      ? ` Live capability apps: ${directoryEntries.join(", ")}${hiddenAppCount > 0 ? `, and ${hiddenAppCount} more` : ""}.`
      : input.appOperations === "not_offered"
        ? " App operations are not offered in this turn."
        : input.appOperations === "not_allowed"
          ? " This chat's tool scope allows no app operations. Do not search for app operations in this turn; continue with the available tools or tell the user which grant is missing."
          : " No Cloud app publishes operations right now. Do not search for app operations again in this turn; tell the user which app is not reachable instead of claiming a permanent product limitation.";
  const unavailableLoadedNames = input.unavailableLoadedNames ?? [];
  const unavailableLoadedNotice =
    unavailableLoadedNames.length > 0
      ? ` Previously loaded tools that are not available now: ${unavailableLoadedNames.slice(-MAX_UNAVAILABLE_LOADED_NAMES).join(", ")}${
          unavailableLoadedNames.length > MAX_UNAVAILABLE_LOADED_NAMES
            ? `, and ${unavailableLoadedNames.length - MAX_UNAVAILABLE_LOADED_NAMES} more`
            : ""
        }. Do not search for them again in this turn; continue without them or tell the user what is missing.`
      : "";
  const search = defineAiTool({
    name: "search_tools",
    description:
      "Search Cloud tools by one task or up to ten related searches. Prefer an exact appId when known. Each empty scoped search falls back to other available tools. Load exact result names with load_tools.",
    promptHint: (liveAppDirectory + unavailableLoadedNotice).trim(),
    inputSchema: z
      .object({
        query: z.union([searchQuery, z.array(searchQuery).min(1).max(10)]).describe("One task or a list of independent searches."),
        appId: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Preferred exact Cloud app id; an empty scoped search falls back to other available tools."),
      })
      .strict(),
    outputSchema: z.object({ tools: z.array(ToolCatalogItemSchema).max(DEFAULT_SEARCH_LIMIT) }).strict(),
    approval: "never",
  }).server(async (args) => searchAiTools(input.catalog, args));

  const listApps = defineAiTool({
    name: "list_apps",
    description:
      "List live Cloud apps that currently publish AI-accessible operations. Returns exact app ids and concise app descriptions; use an app id to scope search_tools.",
    inputSchema: z
      .object({
        cursor: z.string().max(80).optional(),
        limit: z.number().int().min(1).max(MAX_APP_LIST_LIMIT).optional(),
      })
      .strict(),
    outputSchema: z.object({ apps: z.record(z.string(), z.string()), nextCursor: z.string().optional() }).strict(),
    approval: "never",
  }).server(async (args) => {
    const result = listAiCapabilityApps(apps, args);
    return {
      apps: Object.fromEntries(result.apps.map((app) => [app.appId, app.description])),
      ...(result.page.nextCursor ? { nextCursor: result.page.nextCursor } : {}),
    };
  });

  const loadTools = createAiToolLoader(input);
  const load = defineAiTool({
    name: "load_tools",
    description:
      "Load stable capability ids such as mail.conversation.list, or exact built-in names returned by search_tools, as ordinary tools for the next model turn. Skills may name capability ids directly, so load them without searching first. Call each loaded tool by the `call` name returned for it. `unavailable` gives a reason per name: unknown means no tool has this exact name, so look it up once with search_tools instead of guessing; not_offered_in_turn means this client or task does not provide the tool; not_allowed means this chat's fixed tool scope exclude it; app_offline means its app is not reachable now; skill means the name is an Assistant Skill: call load_skill with it instead. For not_offered_in_turn, not_allowed and app_offline, do not search or load the name again in this turn.",
    inputSchema: z.object({ names: z.array(z.string().trim().min(1)).min(1).max(25) }).strict(),
    outputSchema: z
      .object({
        loaded: z.array(LoadedToolSchema),
        alreadyLoaded: z.array(LoadedToolSchema),
        unavailable: z.array(z.object({ name: z.string(), reason: z.enum(AI_TOOL_UNAVAILABLE_REASONS) }).strict()),
        evicted: z.array(z.string()),
        titles: z.record(z.string(), z.string()),
      })
      .strict(),
    approval: "never",
  }).server(async ({ names }) => loadTools(names));

  return [search, load, listApps];
};

export const createLoadedAiCapabilityTools = (input: {
  apps: readonly CapabilityRegistryEntry[];
  catalog: readonly AiCapabilityCatalogEntry[];
  loadedNames: readonly string[];
  actor: RequestActor;
  /** Locale of the turn; the approval text a person reads is worded in it. */
  locale?: string;
  review?: (entry: AiCapabilityCatalogEntry, args: unknown, context: ToolContext) => Promise<CapabilityActionReviewData | null>;
  onReview?: (
    callId: string,
    review: CapabilityActionReviewData,
    approval: CapabilityActionManifest["approval"],
    entry: AiCapabilityCatalogEntry,
  ) => void | Promise<void | "automatic">;
  execute: (entry: AiCapabilityCatalogEntry, args: unknown, context: ToolContext, actionApproval?: "approved") => Promise<unknown>;
  formConsent?: AiFormCapabilityConsent;
  /** Every Action asks with its card, also one that its app lets run without a question and the one of a submitted form. */
  everyActionAsks?: boolean;
  onRejected?: (callId: string) => void;
}): AiRuntimeTool[] => {
  const formConsent = input.everyActionAsks ? undefined : input.formConsent;
  const byName = new Map(input.catalog.map((entry) => [entry.name, entry]));
  return input.loadedNames.flatMap((name) => {
    const entry = byName.get(name);
    if (!entry) return [];
    return [
      defineAiTool({
        name: entry.providerName,
        canonicalName: entry.name,
        description: `${entry.title}. ${entry.description} Never retry ACTION_OUTCOME_UNKNOWN or NEEDS_APPROVAL. Never retry IDEMPOTENCY_UNCERTAIN or IDEMPOTENCY_IN_PROGRESS. After ACTION_NOT_DONE, ask the person before trying again. Do not retry unchanged after INTERNAL or INVALID_APP_RESPONSE; report the provider error.`,
        inputSchema: aiCapabilityInputSchema(
          offersApprovalReason(entry)
            ? withApprovalReason(capabilityToolInputSchema(entry.operation, entry.place))
            : capabilityToolInputSchema(entry.operation, entry.place),
        ),
        outputSchema: z.unknown(),
        // Capability Actions request a custom approval after their optional
        // live review has resolved. The review may supply an app-owned scope.
        approval: "never",
        // A Query only reads, so it may run next to other Queries.
        ...(entry.kind === "query" ? { readOnly: true as const } : {}),
      }).server(async (modelArgs, context) => {
        const args = aiCapabilityArguments(entry.operation, modelArgs);
        try {
          let actionApproval: "approved" | undefined;
          if (entry.kind === "action" && (input.everyActionAsks || (entry.operation as CapabilityActionManifest).approval !== "none")) {
            const review = (await input.review?.(entry, args, context)) ?? null;
            const decision =
              review && context.callId
                ? await input.onReview?.(
                    context.callId,
                    review,
                    "approval" in entry.operation ? entry.operation.approval : undefined,
                    entry,
                  )
                : undefined;
            if (decision !== "automatic") {
              // Text-only readers such as the CLI read what the card shows: the app's sentence, its review, and the model's reason.
              const locale = input.locale ?? DEFAULT_LOCALE;
              const message = capabilityApprovalText({
                appName: entry.display.appName,
                subject: capabilityActionSubject(aiCapabilityActionWording(entry, locale), args, { locale, timeZone: context.timeZone }),
                review: review
                  ? capabilityReviewView(review, {
                      timeZone: context.timeZone ?? "UTC",
                    }).message
                  : undefined,
                reason: offersApprovalReason(entry) ? capabilityApprovalReason(modelArgs) : null,
                chatAsks:
                  entry.kind === "action" &&
                  (entry.operation as CapabilityActionManifest).approval === "none" &&
                  !(review && "ask" in review && review.ask),
                locale,
              });
              if (!formConsent?.(entry, review, context.callId) && !(await context.requestApproval(message))) {
                if (input.actor.kind === "user") {
                  await recordRejectedAiCapability({ entry, actor: input.actor, args }).catch(() => undefined);
                }
                throw new Error("Capability Action was rejected by the user.");
              }
              actionApproval = "approved";
            }
          }
          return addCloudResourceHrefs(await input.execute(entry, args, context, actionApproval), input.apps);
        } catch (error) {
          if (error instanceof AiCapabilityExecutionError && error.code === "PLACE_REJECTED") {
            if (context.callId) input.onRejected?.(context.callId);
            if (input.actor.kind === "user") await recordRejectedAiCapability({ entry, actor: input.actor, args }).catch(() => undefined);
          }
          throw error;
        }
      }),
    ];
  });
};

export const createAiResourceReaderTool = (input: {
  apps: readonly CapabilityRegistryEntry[];
  catalog: readonly AiCapabilityCatalogEntry[];
  execute: (entry: AiCapabilityCatalogEntry, args: unknown, context: ToolContext) => Promise<unknown>;
}): AiRuntimeTool =>
  defineAiTool({
    name: "read_cloud_resource",
    description:
      "Read a Cloud resource from its structured reference using the resource type's current canonical reader. Pass refs returned by search or other capabilities unchanged; never substitute an id from another resource type.",
    inputSchema: LinkedCloudResourceReferenceSchema,
    outputSchema: z.unknown(),
    approval: "never",
  }).server(async (ref, context) => {
    if (ref.type === "assistant.artifact" || ref.type === "assistant.app")
      throw new Error("Studio apps have been retired and are unavailable. They were not transferred to Code.");
    const appId = cloudResourceRefAppId(ref);
    const app = input.apps.find((candidate) => candidate.appId === appId);
    const reader = app ? resolveCapabilityResourceReader(app.manifest, ref) : null;
    if (!reader) throw new Error(`Cloud resource type ${ref.type} is unknown or has no reader.`);
    const entry = input.catalog.find(
      (candidate) => candidate.appId === appId && candidate.kind === "query" && candidate.operation.localId === reader.localId,
    );
    if (!entry) throw new Error(`Cloud resource reader ${appId}.${reader.localId} is unavailable.`);
    return addCloudResourceHrefs(await input.execute(entry, { id: ref.id }, context), input.apps);
  });

/** Nessi resolver: one registry/load-state snapshot drives discovery, loading, schemas, and execution per model turn. */
/** Isolated tool discovery state for standalone callers such as evaluations. */
export const createRunToolStore = (initialNames: readonly string[]): Pick<AiConversationService, "getLoadedTools" | "loadTools"> => {
  let current = [...new Set(initialNames)];
  return {
    getLoadedTools: async () => [...current],
    loadTools: async ({ names, maxLoadedTools }) => {
      const requested = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
      const alreadyLoaded = requested.filter((name) => current.includes(name));
      const added = requested.filter((name) => !current.includes(name));
      const combined = [...current, ...added];
      const limit = Math.floor(maxLoadedTools ?? 0);
      const evicted = limit > 0 ? combined.slice(0, Math.max(0, combined.length - limit)) : [];
      current = combined.slice(evicted.length);
      return { loaded: added.filter((name) => current.includes(name)), alreadyLoaded, evicted };
    },
  };
};

export const createAiToolResolver =
  (input: {
    conversationId: string;
    actor: RequestActor;
    currentView?: AiBoundView;
    place?: () => Promise<{ ref: CloudResourceRef; tools: readonly string[] } | null>;
    onRejected?: (callId: string) => void;
    onUnavailablePlaceTools?: (snapshot: { ref: CloudResourceRef; unavailable: readonly string[]; available: readonly string[] }) => void;
    authority?: RequestAuthority | null;
    staticTools: AiRuntimeTool[];
    allowedTools?: readonly string[] | null;
    /** Built-in tools that exist but that this turn does not offer, such as client tools its client did not declare or tools outside `allowedTools`. */
    unofferedTools?: readonly string[];
    /** Assistant Skills this turn can load with load_skill. */
    skillNames?: readonly string[];
    runtimeContext?: Omit<AiToolPreparationContext, "actor" | "conversationId">;
    store: Pick<AiConversationService, "getLoadedTools" | "loadTools">;
    listRegistry?: () => Promise<CapabilityRegistryEntry[]>;
    listApps?: typeof listApps;
    onCapabilityRegistryError?: (error: unknown) => void;
    locale?: string;
    maxLoadedTools?: number;
    execute?: (entry: AiCapabilityCatalogEntry, args: unknown, context: ToolContext, actionApproval?: "approved") => Promise<unknown>;
    formConsent?: AiFormCapabilityConsent;
    everyActionAsks?: boolean;
    review?: (entry: AiCapabilityCatalogEntry, args: unknown, context: ToolContext) => Promise<CapabilityActionReviewData | null>;
    onReview?: (
      callId: string,
      review: CapabilityActionReviewData,
      approval: CapabilityActionManifest["approval"],
      entry: AiCapabilityCatalogEntry,
    ) => void | Promise<void | "automatic">;
    onPrepared?: (snapshot: {
      prepared: PreparedAiTools;
      /** Current availability changes independently of the provider tool schemas. */
      discoveryHint: string;
      presentations: Map<string, AiToolPresentation>;
      rememberableApprovals: AiRememberableCapabilityApprovals;
    }) => void;
  }): ToolResolver =>
  async (): Promise<Tool[]> => {
    const [liveRegistry, persistedLoadedNames] = await Promise.all([
      input.listRegistry ? resolveCapabilityRegistry(input.listRegistry, input.onCapabilityRegistryError) : [],
      input.store.getLoadedTools({ conversationId: input.conversationId }),
    ]);
    const registry =
      (await resolveCapabilityRegistry(
        () => discoverableAppEntries(input.authority ?? null, liveRegistry ?? [], input.listApps),
        input.onCapabilityRegistryError,
      )) ?? [];
    const visibleAppIds = new Set(registry.map((app) => app.appId));
    const hiddenNames = new Set(
      buildAiCapabilityCatalog(liveRegistry ?? [])
        .filter((entry) => !visibleAppIds.has(entry.appId))
        .flatMap((entry) => [entry.name, entry.providerName]),
    );
    const configuredLimit = Math.floor(input.maxLoadedTools ?? 0);
    let loadedNames = configuredLimit > 0 ? persistedLoadedNames.slice(-configuredLimit) : persistedLoadedNames;
    if (loadedNames.length !== persistedLoadedNames.length) {
      await input.store.loadTools({
        conversationId: input.conversationId,
        names: [],
        maxLoadedTools: configuredLimit,
      });
    }
    const allowed = input.allowedTools == null ? null : new Set(input.allowedTools);
    const place = await input.place?.();
    const fullCapabilityCatalog = buildAiCapabilityCatalog(registry, input.locale, place ?? undefined);
    const capabilityCatalog = fullCapabilityCatalog.filter((entry) => !allowed || allowed.has(entry.name));
    // Place tools are a bounded addition for this round, not a remembered grant or load-state mutation.
    loadedNames = [...new Set([...loadedNames, ...capabilityCatalog.filter((entry) => entry.place).map((entry) => entry.name)])];
    if (place && input.onUnavailablePlaceTools) {
      const offered = new Set(capabilityCatalog.map((entry) => entry.name));
      const placeApp = cloudResourceRefAppId(place.ref);
      const declared =
        (liveRegistry ?? [])
          .find((app) => app.appId === placeApp)
          ?.manifest.types.find((type) => `${placeApp}.${type.localId}` === place.ref.type)?.assistant?.tools ?? [];
      const candidates = new Set([
        ...declared.map((id) => `${placeApp}.${id}`),
        ...persistedLoadedNames.filter((name) => name.startsWith(`${placeApp}.`)),
      ]);
      const missing = [...candidates].filter((name) => !offered.has(name));
      input.onUnavailablePlaceTools({
        ref: place.ref,
        unavailable: missing.flatMap((name) => [name, aiCapabilityToolName(placeApp, "action", name.slice(placeApp.length + 1))]),
        available: capabilityCatalog.flatMap((entry) => [entry.name, entry.providerName]),
      });
    }
    const resourceTool =
      input.execute && (capabilityCatalog.length > 0 || input.staticTools.some((tool) => tool.def.name === "code_read"))
        ? createAiResourceReaderTool({ apps: registry, catalog: capabilityCatalog, execute: input.execute })
        : null;
    // Resolve only the declared readers in this person's active tool scope. Returning a ref
    // must not read its contents. read_cloud_resource performs the actual resource authorization.
    const bound = input.currentView;
    const app = bound && registry.find((entry) => entry.appId === bound.view.app);
    const permitted = (ref: CloudResourceRef) => {
      const reader = app && resolveCapabilityResourceReader(app.manifest, ref);
      return (
        reader &&
        capabilityCatalog.some((entry) => entry.appId === app.appId && entry.kind === "query" && entry.operation.localId === reader.localId)
      );
    };
    const viewTool =
      bound &&
      app &&
      resourceTool &&
      (!allowed || allowed.has("read_cloud_resource")) &&
      input.actor.kind === "user" &&
      input.actor.user.id === bound.userId &&
      input.authority &&
      bound.view.open.every(permitted) &&
      (!bound.view.scope || permitted(bound.view.scope))
        ? createCurrentViewTool(bound)
        : null;
    const allBuiltIns = [...input.staticTools, ...(resourceTool ? [resourceTool] : []), ...(viewTool ? [viewTool] : [])];
    const builtIns = allBuiltIns.filter((tool) => !allowed || allowed.has(tool.def.name));
    const catalog = buildAiToolCatalog(builtIns, capabilityCatalog);
    const catalogNames = new Set(catalog.map((entry) => entry.name));
    const unavailableLoadedNames = loadedNames.filter((name) => !catalogNames.has(name) && !hiddenNames.has(name));
    const outOfScope = new Set([
      ...allBuiltIns.map((tool) => tool.def.name),
      ...fullCapabilityCatalog.flatMap((entry) => [entry.name, entry.providerName]),
      ...(input.unofferedTools ?? []),
    ]);
    const unoffered = new Set(input.unofferedTools);
    // A model may name a loaded operation by the provider name it called it by; app IDs contain no dot.
    const loadedByProviderName = new Map(
      persistedLoadedNames.flatMap((id) => {
        const dot = id.indexOf(".");
        if (dot < 1) return [];
        return (["query", "action"] as const).map((kind) => [aiCapabilityToolName(id.slice(0, dot), kind, id.slice(dot + 1)), id] as const);
      }),
    );
    // App operation IDs always contain a dot; built-in names never do.
    const unavailableReason = (requested: string): AiToolUnavailableReason => {
      if (input.skillNames?.includes(requested)) return "skill";
      const name = loadedByProviderName.get(requested) ?? requested;
      if (hiddenNames.has(requested) || hiddenNames.has(name)) return "unknown";
      if (allowed && outOfScope.has(name) && !allowed.has(name)) return "not_allowed";
      if (unoffered.has(name)) return "not_offered_in_turn";
      if (!name.includes(".")) return "unknown";
      if (!input.listRegistry) return "not_offered_in_turn";
      return liveRegistry === null || persistedLoadedNames.includes(name) ? "app_offline" : "unknown";
    };
    // Independent of which apps are live: the fixed scope names no app operation at all.
    const scopeExcludesAppOperations = allowed !== null && ![...allowed].some((name) => name.includes("."));
    const eagerNames = new Set(builtIns.map((tool) => tool.def.name).filter((name) => !CLOUD_AI_DEFERRED_BUILTIN_TOOL_NAMES.has(name)));
    const loadTools = createAiToolLoader({
      catalog,
      eagerNames,
      conversationId: input.conversationId,
      store: input.store,
      maxLoadedTools: input.maxLoadedTools,
      unavailableReason,
    });
    const activeBuiltIns = builtIns.filter((tool) => eagerNames.has(tool.def.name) || loadedNames.includes(tool.def.name));
    const discovery = createAiToolMetaTools({
      apps: allowed ? registry.filter((app) => capabilityCatalog.some((entry) => entry.appId === app.appId)) : registry,
      catalog,
      eagerNames,
      conversationId: input.conversationId,
      store: input.store,
      maxLoadedTools: input.maxLoadedTools,
      unavailableLoadedNames,
      appOperations: !input.listRegistry ? "not_offered" : scopeExcludesAppOperations ? "not_allowed" : "offered",
      unavailableReason,
    });
    const runtimeTools = [
      ...discovery,
      ...activeBuiltIns,
      ...(input.execute
        ? createLoadedAiCapabilityTools({
            apps: registry,
            catalog: capabilityCatalog,
            loadedNames,
            actor: input.actor,
            locale: input.locale,
            review: input.review,
            onReview: input.onReview,
            execute: input.execute,
            formConsent: input.formConsent,
            everyActionAsks: input.everyActionAsks,
            onRejected: input.onRejected,
          })
        : []),
    ];
    const prepared = prepareAiTools({
      tools: runtimeTools,
      ...input.runtimeContext,
      authority: input.authority ?? undefined,
      actor: input.actor,
      conversationId: input.conversationId,
      loadTools,
    });
    const catalogByName = new Map(capabilityCatalog.map((entry) => [entry.name, entry]));
    const presentations = new Map<string, AiToolPresentation>();
    const rememberableApprovals = new Map<string, string>();
    for (const name of loadedNames) {
      const entry = catalogByName.get(name);
      if (!entry) continue;
      const wording = entry.kind === "action" ? aiCapabilityActionWording(entry, input.locale) : null;
      presentations.set(entry.providerName, {
        kind: "capability",
        appId: entry.appId,
        appName: entry.display.appName,
        appIcon: entry.app.appIcon,
        appAccent: entry.app.appAccent,
        title: entry.display.title,
        capabilityKind: entry.kind,
        ...(entry.place ? { place: entry.place } : {}),
        ...(entry.display.doneTitle ? { doneTitle: entry.display.doneTitle } : {}),
        ...(wording?.sentences ? { sentences: wording.sentences } : {}),
        ...(wording?.fields?.length ? { fields: [...wording.fields] } : {}),
        ...(offersApprovalReason(entry) ? { approvalReason: true as const } : {}),
      });
      // Rememberable scopes are resolved by the owning app for each concrete
      // call and attached when its live review completes.
    }
    input.onPrepared?.({
      prepared,
      presentations,
      rememberableApprovals,
      discoveryHint: discovery.find((tool) => tool.def.name === "search_tools")?.def.promptHint ?? "",
    });
    return prepared.tools;
  };
