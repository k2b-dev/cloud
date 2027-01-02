import { resultForViewLevel } from "../blocks/view-level";
import { capabilityToolInputSchema, normalizeCapabilityCall } from "../capabilities/calls";
import type { AppEventDefinition, AppEventSubscriptionDefinition } from "../contracts/app-events";
import { appStatusIssues } from "../contracts/app-status";
import { AssistantPlaceSchema, assistantPlaceIssues } from "../contracts/assistant-place";
import type { CapabilityInvocationBody } from "../contracts/capabilities";
import {
  CapabilityAppStatusManifestSchema,
  CapabilityAssistantSchema,
  type CapabilityEventManifest,
  CapabilityEventManifestSchema,
  CapabilityQualifiedIdSchema,
  type CapabilitySubscriptionManifest,
  CapabilitySubscriptionManifestSchema,
  CodeAccountTypeLabelsSchema,
} from "../contracts/capabilities";
import { codeOwnerLookup } from "../contracts/code-owner-lookup";
import { codeOwnerRead } from "../contracts/code-owner-read";
import { RESOURCE_PAGES_PER_TYPE, resourcePageIssue } from "../contracts/resource-pages";
import { sql } from "../runtime/clients";
import { hasCredentialScope } from "../server/credential-scope";
import { capabilityMessages } from "../shared/capability-messages";
import { assertAppEventDeclarationSize, assertBoundedAppEventSchema, compileAppEventSchema } from "./app-event-schemas";
import { capabilityVia } from "./capability-origin";
import { capabilityHash, projectSchema, stableJsonValue } from "./capability-schemas";
import { validateCodeOwners } from "./code-access";

export { capabilityHash } from "./capability-schemas";

import { isServiceError, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import { accountSourceIssues } from "../contracts/account-source";
import { calendarSourceIssues } from "../contracts/calendar-source";
import {
  CAPABILITY_ERROR_STATUSES,
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_RESULT_BYTES,
  CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
  CAPABILITY_PROTOCOL_VERSION,
  CAPABILITY_RESOURCE_COLORS,
  type CapabilityAccountSourceDeclaration,
  CapabilityAccountSourceManifestSchema,
  type CapabilityActionDefinition,
  type CapabilityActionManifest,
  CapabilityActionPolicySchema,
  type CapabilityActionReviewResult,
  type CapabilityActionSentences,
  CapabilityAppCallersSchema,
  type CapabilityAppExecutionContext,
  type CapabilityCalendarSourceDeclaration,
  CapabilityCalendarSourceManifestSchema,
  type CapabilityCommandDefinition,
  type CapabilityCommandManifest,
  CapabilityCommandManifestSchema,
  type CapabilityDefinitions,
  CapabilityDiscussionsManifestSchema,
  type CapabilityError,
  CapabilityErrorSchema,
  type CapabilityExecutionContext,
  type CapabilityFileProviderDeclaration,
  CapabilityIdempotencyKeySchema,
  type CapabilityInvocationResult,
  CapabilityLocalIdSchema,
  type CapabilityManifest,
  CapabilityManifestSchema,
  type CapabilityMessageDraftsDeclaration,
  CapabilityMessageDraftsManifestSchema,
  type CapabilityOperationPresentationTranslation,
  type CapabilityPresentationCatalog,
  type CapabilityPresentationTranslation,
  type CapabilityQueryDefinition,
  type CapabilityQueryManifest,
  type CapabilityResourceTypeDefinition,
  type CapabilityResourceTypeModel,
  type CapabilityResult,
  CapabilityRevisionSchema,
  type CapabilitySearchTagDefinition,
  type CapabilityStreamDefinition,
  type CapabilityUniversalSearchDefinition,
  CloudResourceViewSchema,
  capabilityActionPolicy,
  capabilityResultSchema,
  ResourceManagersDataSchema,
  ResourceManagersInputSchema,
  ResourceReadableDataSchema,
  ResourceReadableInputSchema,
  UniversalSearchDataSchema,
  UniversalSearchInputSchema,
} from "../contracts/capabilities";
import { discussionContainersPageIssues, discussionsIssues } from "../contracts/discussions";
import { fileProviderIssues } from "../contracts/file-provider";
import { messageDraftsIssues } from "../contracts/message-drafts";
import {
  OBJECT_SERVICE_ACCOUNT_LEVELS,
  type ObjectServiceAccountGrants,
  type ObjectServiceAccountsDeclaration,
} from "../contracts/object-service-accounts";
import { typeViewIssues } from "../contracts/resource-types";
import { canonicalLocale, localeFallbackChain, normalizeLocale } from "../shared/locale";
import { capabilityActionReceiptIssues, capabilityActionReviewIssues, capabilityQueryChecksActionOutcome } from "./capability-reviews";
import {
  CAPABILITY_SENTENCE_KEYS,
  CAPABILITY_SENTENCE_MAX_CHARS,
  type CapabilityActionWording,
  capabilitySentenceFields,
  localSchemaRef,
  parseCapabilitySentence,
  resolveCapabilityActionSentences,
} from "./capability-sentences";
import { compileCapabilityWidgetTranslation, normalizeCapabilityWidget } from "./capability-widgets";
import { eventPlaceReader } from "./event-place-reader";
import { activeResourcePrincipals } from "./resource-principals";

/** App-only queries never enter a person catalog. */
export const isPersonVisibleCapabilityQuery = (query: CapabilityQueryManifest): boolean =>
  query.appOnly !== true && !query.localId.startsWith("code.access.");

/** Platform access controls are available only to explicit Core editors, never general-purpose tools. */
export const isPersonVisibleCapabilityAction = (action: CapabilityActionManifest): boolean => !action.localId.startsWith("code.access.");

/** Whether a chat and its Code may call this Action. A secret is entered in private, and a card would show and keep its value. */
export const isChatCapabilityAction = (appId: string, localId: string): boolean => `${appId}.${localId}` !== "core.code.secret.set";

type JsonSchema = Record<string, unknown>;
/**
 * CAPABILITY_REGISTRY_CONFIG caps the complete JSON record at 512 KiB (524,288 B).
 * Measured with Core's complete presentation and the maximum 80-byte appId (2026-11-18):
 * record minus manifest = 68,743 B. A 400 KiB manifest gives 409,600 + 68,743 = 478,343 B,
 * leaving 45,945 B below the registry cap (112 KiB reserved for the whole envelope).
 * Presentation varies by app; Sync still enforces the complete-record cap independently.
 */
export const MAX_CAPABILITY_MANIFEST_BYTES = 400 * 1024;

/**
 * The producer side of the shared manifest shape: an app registers exactly the fields and entries its
 * release defines. Readers use `CapabilityManifestSchema`, which ignores what a newer release added.
 */
const StrictCapabilityManifestSchema = CapabilityManifestSchema.out.strict();

/**
 * Every declaration field this release defines, per kind. The compiler rejects any other field instead
 * of dropping it: a declaration written for a newer release may restrict how an entry runs. Each list
 * is typed as the complete key set, so a new declaration field does not compile until it is listed.
 */
type DefinedFields<T> = Readonly<Record<keyof T, true>>;
const DECLARATION_FIELDS = {
  protocolVersion: true,
  sdkExportName: true,
  presentation: true,
  code: true,
  types: true,
  queries: true,
  actions: true,
  commands: true,
  fileProvider: true,
  calendarSource: true,
  accountSource: true,
  discussions: true,
  messageDrafts: true,
  appStatus: true,
  events: true,
  subscribes: true,
} satisfies DefinedFields<CapabilityDefinitions>;
const CALENDAR_SOURCE_FIELDS = {
  calendars: true,
  events: true,
  update: true,
  move: true,
  delete: true,
} satisfies DefinedFields<CapabilityCalendarSourceDeclaration>;
const FILE_PROVIDER_FIELDS = {
  list: true,
  read: true,
  save: true,
  title: true,
  icon: true,
} satisfies DefinedFields<CapabilityFileProviderDeclaration>;
const ACCOUNT_SOURCE_FIELDS = {
  title: true,
  signIn: true,
  manageHref: true,
  adminHref: true,
} satisfies DefinedFields<CapabilityAccountSourceDeclaration>;
const MESSAGE_DRAFTS_FIELDS = { senders: true, create: true } satisfies DefinedFields<CapabilityMessageDraftsDeclaration>;
const TYPE_FIELDS = {
  assistant: true,
  codeAccount: true,
  title: true,
  description: true,
  count: true,
  icon: true,
  color: true,
  reader: true,
  pages: true,
  container: true,
  access: true,
  serviceAccounts: true,
} satisfies DefinedFields<CapabilityResourceTypeDefinition>;
const OBJECT_SERVICE_ACCOUNT_FIELDS = {
  levels: true,
  authorize: true,
  grants: true,
} satisfies DefinedFields<ObjectServiceAccountsDeclaration>;
const OBJECT_SERVICE_ACCOUNT_GRANT_FIELDS = {
  read: true,
  write: true,
  remove: true,
} satisfies DefinedFields<ObjectServiceAccountGrants>;
/** Only the levels leave the server. */
const objectServiceAccountLevels = (declaration: ObjectServiceAccountsDeclaration, localId: string) => {
  const what = `Resource type ${localId} serviceAccounts`;
  assertDefinedFields(declaration, OBJECT_SERVICE_ACCOUNT_FIELDS, what);
  const { levels, authorize, grants } = declaration;
  if (typeof authorize !== "function") throw new Error(`${what} needs authorize`);
  if (grants) {
    assertDefinedFields(grants, OBJECT_SERVICE_ACCOUNT_GRANT_FIELDS, `${what} grants`);
    for (const name of Object.keys(OBJECT_SERVICE_ACCOUNT_GRANT_FIELDS) as (keyof ObjectServiceAccountGrants)[])
      if (typeof grants[name] !== "function") throw new Error(`${what} grants need ${name}`);
  }
  const offered = OBJECT_SERVICE_ACCOUNT_LEVELS.filter((level) => levels?.includes(level));
  if (offered.length === 0 || offered.length !== levels.length)
    throw new Error(`${what}: levels must be different ones of read, write and admin`);
  if (!grants && offered.length !== 1) throw new Error(`${what}: without grants there is exactly one level`);
  return offered;
};
const QUERY_FIELDS = {
  target: true,
  refs: true,
  app: true,
  appOnly: true,
  title: true,
  description: true,
  input: true,
  data: true,
  openWorld: true,
  stream: true,
  universalSearch: true,
  widget: true,
  codeResourceTitle: true,
  code: true,
  inputRefs: true,
  revision: true,
  run: true,
} satisfies DefinedFields<CapabilityQueryDefinition>;
const ACTION_FIELDS = {
  target: true,
  refs: true,
  code: true,
  unattended: true,
  app: true,
  title: true,
  description: true,
  input: true,
  data: true,
  destructive: true,
  openWorld: true,
  stream: true,
  idempotency: true,
  approval: true,
  policy: true,
  review: true,
  revision: true,
  run: true,
} satisfies DefinedFields<Omit<CapabilityActionDefinition, "appOnly">>;
const COMMAND_FIELDS = {
  title: true,
  description: true,
  icon: true,
  keywords: true,
  input: true,
  path: true,
} satisfies DefinedFields<CapabilityCommandDefinition>;
const UNIVERSAL_SEARCH_FIELDS = { tags: true, scopeTypes: true, lookup: true } satisfies DefinedFields<CapabilityUniversalSearchDefinition>;
const SEARCH_TAG_FIELDS = {
  tag: true,
  title: true,
  description: true,
  aliases: true,
} satisfies DefinedFields<CapabilitySearchTagDefinition>;
const READ_STREAM_FIELDS = { direction: true, maxBytes: true, read: true } satisfies DefinedFields<
  Extract<CapabilityStreamDefinition, { direction: "read" }>
>;
const WRITE_STREAM_FIELDS = { direction: true, maxBytes: true, write: true, status: true, abort: true } satisfies DefinedFields<
  Extract<CapabilityStreamDefinition, { direction: "write" }>
>;

const assertDefinedFields = (definition: object, fields: object, label: string): void => {
  const field = Object.keys(definition).find((key) => !Object.hasOwn(fields, key));
  if (field) throw new Error(`${label} contains unsupported field "${field}"`);
};

const assertDefinedStreamFields = (stream: CapabilityStreamDefinition | undefined, label: string): void => {
  if (stream) assertDefinedFields(stream, stream.direction === "write" ? WRITE_STREAM_FIELDS : READ_STREAM_FIELDS, `${label} stream`);
};

type AppQueryDefinition = Omit<CapabilityQueryDefinition, "appOnly" | "run"> & {
  appOnly: true;
  run: (input: unknown, context: CapabilityAppExecutionContext) => Promise<CapabilityInvocationResult<unknown>>;
};
type QueryDefinition = CapabilityQueryDefinition | AppQueryDefinition;

export type CompiledCapabilityQuery = {
  definition: QueryDefinition;
  manifest: CapabilityQueryManifest;
  resultSchema: z.ZodType;
};

export type CompiledCapabilityAction = {
  definition: CapabilityActionDefinition;
  manifest: CapabilityActionManifest;
  resultSchema: z.ZodType;
};

export type CompiledAppEvent = { definition: AppEventDefinition; manifest: CapabilityEventManifest };
export type CompiledAppEventSubscription = { definition: AppEventSubscriptionDefinition; manifest: CapabilitySubscriptionManifest };

export type CompiledCapabilities = {
  appId: string;
  appPrefixes: readonly string[];
  events: ReadonlyMap<string, CompiledAppEvent>;
  subscribes: ReadonlyMap<string, CompiledAppEventSubscription>;
  manifest: CapabilityManifest;
  presentation?: CapabilityPresentationCatalog;
  typeIds: ReadonlySet<string>;
  queries: ReadonlyMap<string, CompiledCapabilityQuery>;
  actions: ReadonlyMap<string, CompiledCapabilityAction>;
};

type CapabilityProviderResult = CapabilityInvocationResult<unknown> | CapabilityActionReviewResult;
type CapabilityProviderFailure = { ok: false; error: CapabilityError };
const capabilityProviderErrorStatuses = new Set<number>(CAPABILITY_ERROR_STATUSES);

const isCapabilityProviderErrorStatus = (value: unknown): value is CapabilityError["status"] =>
  typeof value === "number" && capabilityProviderErrorStatuses.has(value);

const invalidProviderError = (message: string): CapabilityProviderFailure => ({
  ok: false,
  error: {
    code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
    message,
    status: 500,
  },
});

const normalizeProviderError = (value: unknown, message: string, onInvalid?: (error: unknown) => void): CapabilityProviderFailure => {
  const error = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const parsed = CapabilityErrorSchema.safeParse({ code: error.code, message: error.message, details: error.details });
  if (parsed.success && isCapabilityProviderErrorStatus(error.status)) {
    return { ok: false, error: { ...parsed.data, status: error.status } };
  }
  try {
    onInvalid?.(new Error(message));
  } catch {
    // Observability must not change the public failure contract.
  }
  return invalidProviderError(message);
};

const providerPayload = (code: string, message: string, details?: Record<string, unknown>): Record<string, unknown> => ({
  code,
  message,
  ...(details ? { details } : {}),
});

/** Serializes one framework-owned provider response exactly once and enforces the public byte bound. */
export const serializeCapabilityProviderResult = (
  result: CapabilityProviderResult,
  options: { nonIdempotentAction?: boolean; review?: boolean; viewLevel?: number; locale?: string } = {},
): { body: string; status: number } => {
  if (options.nonIdempotentAction && !result.ok && result.error.code === CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse) {
    const unknown = providerPayload(
      CAPABILITY_FRAMEWORK_ERROR_CODES.actionOutcomeUnknown,
      "The Action result could not be validated and its outcome is unknown; do not retry automatically",
      { retrySafe: false },
    );
    return { body: JSON.stringify(unknown), status: 502 };
  }
  const payload = !result.ok
    ? providerPayload(result.error.code, result.error.message, result.error.details)
    : !options.review && "data" in result.data
      ? resultForViewLevel(result.data, options.viewLevel ?? 1, options.locale)
      : result.data;
  try {
    const body = JSON.stringify(payload);
    if (
      new TextEncoder().encode(body).byteLength <= (options.review ? CAPABILITY_MAX_REVIEW_RESPONSE_BYTES : CAPABILITY_MAX_RESULT_BYTES)
    ) {
      return { body, status: result.ok ? 200 : result.error.status };
    }
  } catch {
    // Fall through to the fixed bounded framework error below.
  }

  const fallback = options.nonIdempotentAction
    ? providerPayload(
        CAPABILITY_FRAMEWORK_ERROR_CODES.actionOutcomeUnknown,
        "The Action result could not be returned and its outcome is unknown; do not retry automatically",
        { retrySafe: false },
      )
    : providerPayload(
        CAPABILITY_FRAMEWORK_ERROR_CODES.responseTooLarge,
        "Capability response exceeds the shared size limit; narrow the request before retrying",
        { retrySafe: false },
      );
  return { body: JSON.stringify(fallback), status: options.nonIdempotentAction ? 502 : 500 };
};

const assertText = (value: string, label: string, max: number): void => {
  if (!value.trim()) throw new Error(`${label} is required`);
  if (value.length > max) throw new Error(`${label} must be at most ${max} characters`);
};

/** A type's nouns after a number, both required and short. */
const typeCount = (count: { one: string; other: string }, localId: string) => {
  assertText(count.one, `Resource type ${localId} count.one`, 60);
  assertText(count.other, `Resource type ${localId} count.other`, 60);
  return { one: count.one.trim(), other: count.other.trim() };
};

/** Field paths of a projected schema, following local `$ref`s once per path so shared `$defs` keep their paths. */
const schemaFieldPaths = (schema: unknown, prefix = "", root: unknown = schema, refs: ReadonlySet<string> = new Set()): Set<string> => {
  const paths = new Set<string>();
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return paths;
  const value = schema as Record<string, unknown>;
  if (typeof value.$ref === "string" && !refs.has(value.$ref)) {
    for (const child of schemaFieldPaths(localSchemaRef(root, value.$ref), prefix, root, new Set([...refs, value.$ref]))) paths.add(child);
  }
  const properties = value.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    for (const [field, definition] of Object.entries(properties)) {
      const path = prefix ? `${prefix}.${field}` : field;
      paths.add(path);
      for (const child of schemaFieldPaths(definition, path, root, refs)) paths.add(child);
    }
  }
  if (value.items) {
    const arrayPrefix = `${prefix}[]`;
    for (const child of schemaFieldPaths(value.items, arrayPrefix, root, refs)) paths.add(child);
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    if (!Array.isArray(value[keyword])) continue;
    for (const entry of value[keyword]) {
      for (const child of schemaFieldPaths(entry, prefix, root, refs)) paths.add(child);
    }
  }
  return paths;
};

const compileSchemaPresentation = (
  value: unknown,
  schema: Record<string, unknown>,
  label: string,
): Readonly<Record<string, string>> | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const paths = schemaFieldPaths(schema);
  const entries = Object.entries(value as Record<string, unknown>).map(([path, description]) => {
    if (!paths.has(path)) throw new Error(`${label} field path "${path}" does not exist in the projected schema`);
    if (typeof description !== "string") throw new Error(`${label}.${path} must be text`);
    assertText(description, `${label}.${path}`, 1000);
    return [path, description.trim()] as const;
  });
  return Object.fromEntries(entries);
};

const isAction = (
  operation: CapabilityQueryManifest | CapabilityActionManifest | CapabilityCommandManifest,
): operation is CapabilityActionManifest => "idempotency" in operation;

/**
 * Checks one Action's sentences against its schemas: every placeholder names a field the Action declares,
 * and only `done` reads result data, because the other sentences are shown before or instead of a result.
 */
export const compileActionSentences = (
  value: unknown,
  operation: Pick<CapabilityActionManifest, "inputSchema" | "dataSchema">,
  label: string,
  strict = true,
): CapabilityActionSentences => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const copy = value as Record<string, unknown>;
  const extra = Object.keys(copy).find((key) => !(CAPABILITY_SENTENCE_KEYS as readonly string[]).includes(key));
  if (strict && extra) throw new Error(`${label} contains unsupported field "${extra}"`);
  const paths = { input: schemaFieldPaths(operation.inputSchema), data: schemaFieldPaths(operation.dataSchema) };
  const sentences: Record<string, string> = {};
  for (const key of CAPABILITY_SENTENCE_KEYS) {
    const template = copy[key];
    if (template === undefined) continue;
    if (typeof template !== "string") throw new Error(`${label}.${key} must be text`);
    assertText(template, `${label}.${key}`, CAPABILITY_SENTENCE_MAX_CHARS);
    const parsed = parseCapabilitySentence(template.trim());
    if ("error" in parsed) throw new Error(`${label}.${key} ${parsed.error}`);
    for (const part of parsed.parts) {
      if (typeof part === "string") continue;
      if (part.source === "data" && key !== "done") throw new Error(`${label}.${key} may read {data.${part.path}} only in done`);
      if (!paths[part.source].has(part.path)) {
        throw new Error(`${label}.${key} placeholder {${part.source}.${part.path}} does not exist in the projected ${part.source} schema`);
      }
    }
    sentences[key] = template.trim();
  }
  if (Object.keys(sentences).length === 0) throw new Error(`${label} needs at least one sentence`);
  return sentences;
};

/** A reader keeps an entry's other copy when only its sentences come from a newer or broken producer. */
const readActionSentences = (value: unknown, operation: CapabilityActionManifest, label: string, strict: boolean) => {
  if (strict) return compileActionSentences(value, operation, label, strict);
  try {
    return compileActionSentences(value, operation, label, strict);
  } catch {
    return undefined;
  }
};

const readResultForm = (value: unknown, label: string): import("../contracts/capabilities").CapabilityActionResultForm => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const form = value as Record<string, unknown>;
  if (
    Object.keys(form).some((key) => key !== "text" && key !== "targetType" && key !== "kind" && key !== "countText") ||
    typeof form.text !== "string" ||
    typeof form.targetType !== "string" ||
    typeof form.kind !== "string" ||
    !/^[a-z][a-z0-9._-]*$/.test(form.targetType) ||
    /[{}]/.test(form.text.replace("{target}", "")) ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(form.text)
  )
    throw new Error(`${label} needs text with at most one {target} and an app-local targetType`);
  assertText(form.text, `${label}.text`, 200);
  assertText(form.kind, `${label}.kind`, 80);
  if (/[{}\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(form.kind)) throw new Error(`${label}.kind must be plain text`);
  if (form.countText !== undefined) {
    if (typeof form.countText !== "string" || /[{}\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(form.countText))
      throw new Error(`${label}.countText must be plain text`);
    assertText(form.countText, `${label}.countText`, 200);
  }
  return {
    text: form.text.trim(),
    targetType: form.targetType,
    kind: form.kind.trim(),
    ...(typeof form.countText === "string" ? { countText: form.countText.trim() } : {}),
  };
};

const compileOperationPresentation = (
  value: unknown,
  operation: CapabilityQueryManifest | CapabilityActionManifest | CapabilityCommandManifest,
  label: string,
  strict = true,
): CapabilityOperationPresentationTranslation & { keywords?: readonly string[] } => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const translation = value as Record<string, unknown>;
  const allowed = new Set(
    "path" in operation
      ? ["title", "description", "input", "keywords"]
      : [
          "title",
          "description",
          "input",
          "data",
          "searchTags",
          ...(isAction(operation) ? ["sentences", "result"] : ["doneTitle", "widget"]),
        ],
  );
  const extra = Object.keys(translation).find((key) => !allowed.has(key));
  if (strict && extra) throw new Error(`${label} contains unsupported field "${extra}"`);
  if (translation.title !== undefined) {
    if (typeof translation.title !== "string") throw new Error(`${label}.title must be text`);
    assertText(translation.title, `${label}.title`, 120);
  }
  if (translation.description !== undefined) {
    if (typeof translation.description !== "string") throw new Error(`${label}.description must be text`);
    assertText(translation.description, `${label}.description`, 1000);
  }
  // A reader keeps the entry's other copy when only its past form is unusable.
  const doneTitle = readDoneTitle(translation.doneTitle, `${label}.doneTitle`, strict);
  const keywords =
    "path" in operation && translation.keywords !== undefined
      ? CapabilityCommandManifestSchema.shape.keywords.parse(translation.keywords)
      : undefined;
  let searchTags: CapabilityOperationPresentationTranslation["searchTags"];
  const universalSearch = "universalSearch" in operation ? operation.universalSearch : undefined;
  // A reader skips search-tag copy for an operation without Universal Search instead of losing its other copy.
  if (translation.searchTags !== undefined && (strict || universalSearch)) {
    if (!universalSearch) throw new Error(`${label}.searchTags requires Universal Search`);
    if (!translation.searchTags || typeof translation.searchTags !== "object" || Array.isArray(translation.searchTags)) {
      throw new Error(`${label}.searchTags must be an object`);
    }
    const tags = new Map(universalSearch.tags.map((tag) => [tag.tag, tag]));
    searchTags = Object.fromEntries(
      Object.entries(translation.searchTags as Record<string, unknown>).map(([tag, presentation]) => {
        if (!tags.has(tag)) throw new Error(`${label}.searchTags references unknown stable tag "${tag}"`);
        if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) {
          throw new Error(`${label}.searchTags.${tag} must be an object`);
        }
        const copy = presentation as Record<string, unknown>;
        const extraField = Object.keys(copy).find((key) => key !== "title" && key !== "description");
        if (strict && extraField) throw new Error(`${label}.searchTags.${tag} contains unsupported field "${extraField}"`);
        if (copy.title !== undefined) {
          if (typeof copy.title !== "string") throw new Error(`${label}.searchTags.${tag}.title must be text`);
          assertText(copy.title, `${label}.searchTags.${tag}.title`, 120);
        }
        if (copy.description !== undefined) {
          if (typeof copy.description !== "string") throw new Error(`${label}.searchTags.${tag}.description must be text`);
          assertText(copy.description, `${label}.searchTags.${tag}.description`, 500);
        }
        return [
          tag,
          { ...(copy.title ? { title: copy.title.trim() } : {}), ...(copy.description ? { description: copy.description.trim() } : {}) },
        ];
      }),
    );
  }
  const input = compileSchemaPresentation(translation.input, operation.inputSchema, `${label}.input`);
  const widget = compileCapabilityWidgetTranslation(
    translation.widget,
    "widget" in operation ? operation.widget : undefined,
    `${label}.widget`,
    strict,
  );
  const data = "dataSchema" in operation ? compileSchemaPresentation(translation.data, operation.dataSchema, `${label}.data`) : undefined;
  const sentences =
    translation.sentences !== undefined && isAction(operation)
      ? readActionSentences(translation.sentences, operation, `${label}.sentences`, strict)
      : undefined;
  return {
    ...(typeof translation.title === "string" ? { title: translation.title.trim() } : {}),
    ...(typeof translation.description === "string" ? { description: translation.description.trim() } : {}),
    ...(keywords ? { keywords } : {}),
    ...(input ? { input } : {}),
    ...(data ? { data } : {}),
    ...(searchTags ? { searchTags } : {}),
    ...(widget ? { widget } : {}),
    ...(doneTitle && !("path" in operation) && !isAction(operation) ? { doneTitle } : {}),
    ...(sentences ? { sentences } : {}),
    ...(translation.result !== undefined && isAction(operation) ? { result: readResultForm(translation.result, `${label}.result`) } : {}),
  };
};

/** A Query's past form: plain text like a title, so it never becomes a template. */
const readDoneTitle = (value: unknown, label: string, strict: boolean): string | undefined => {
  if (value === undefined) return undefined;
  try {
    if (typeof value !== "string") throw new Error(`${label} must be text`);
    assertText(value, label, 120);
    return value.trim();
  } catch (error) {
    if (strict) throw error;
    return undefined;
  }
};

/**
 * Compiles human presentation for one manifest. A producer must declare exactly what its release
 * supports. A reader of a registered manifest ignores fields from a newer release and skips the
 * entry translations it cannot apply, such as those of left-out entries; presentation never grants access.
 */
export const compileCapabilityPresentation = (
  manifest: CapabilityManifest,
  value: unknown,
  mode: "producer" | "reader" = "producer",
): CapabilityPresentationCatalog | undefined => {
  const strict = mode === "producer";
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Capability presentation must be an object");
  const catalog = value as Record<string, unknown>;
  if (
    strict &&
    Object.keys(catalog).some(
      (key) => key !== "baseLocale" && key !== "sentences" && key !== "results" && key !== "doneTitles" && key !== "translations",
    )
  ) {
    throw new Error("Capability presentation contains unsupported fields");
  }
  const baseLocale = typeof catalog.baseLocale === "string" ? canonicalLocale(catalog.baseLocale) : undefined;
  if (!baseLocale) throw new Error("Capability presentation baseLocale must be a valid BCP 47 locale");
  if (!catalog.translations || typeof catalog.translations !== "object" || Array.isArray(catalog.translations)) {
    throw new Error("Capability presentation translations must be an object");
  }
  const types = new Map(manifest.types.map((type) => [type.localId, type]));
  const queries = new Map(manifest.queries.map((operation) => [operation.localId, operation]));
  const actions = new Map(manifest.actions.map((operation) => [operation.localId, operation]));
  const commands = new Map(manifest.commands.map((operation) => [operation.localId, operation]));
  const events = new Map((manifest.events ?? []).map((event) => [event.localId, event]));
  let doneTitles: Record<string, string> | undefined;
  if (catalog.doneTitles !== undefined) {
    try {
      if (!catalog.doneTitles || typeof catalog.doneTitles !== "object" || Array.isArray(catalog.doneTitles)) {
        throw new Error("Capability presentation doneTitles must be an object");
      }
      doneTitles = Object.fromEntries(
        Object.entries(catalog.doneTitles as Record<string, unknown>).flatMap(([localId, entry]) => {
          if (!queries.has(localId)) {
            if (strict) throw new Error(`Query doneTitles reference unknown localId "${localId}"`);
            return [];
          }
          const doneTitle = readDoneTitle(entry, `Query ${localId}.doneTitle`, strict);
          return doneTitle ? [[localId, doneTitle]] : [];
        }),
      );
    } catch (error) {
      if (strict) throw error;
      doneTitles = undefined;
    }
  }
  let sentences: Record<string, CapabilityActionSentences> | undefined;
  if (catalog.sentences !== undefined) {
    if (!catalog.sentences || typeof catalog.sentences !== "object" || Array.isArray(catalog.sentences)) {
      throw new Error("Capability presentation sentences must be an object");
    }
    sentences = Object.fromEntries(
      Object.entries(catalog.sentences as Record<string, unknown>).flatMap(([localId, entry]) => {
        const action = actions.get(localId);
        if (!action) {
          if (strict) throw new Error(`Action sentences reference unknown localId "${localId}"`);
          return [];
        }
        const compiled = readActionSentences(entry, action, `Action ${localId}.sentences`, strict);
        return compiled ? [[localId, compiled]] : [];
      }),
    );
  }
  if (catalog.results !== undefined && (!catalog.results || typeof catalog.results !== "object" || Array.isArray(catalog.results))) {
    if (strict) throw new Error("Capability presentation results must be an object");
  }
  const results: NonNullable<CapabilityPresentationCatalog["results"]> = Object.fromEntries(
    Object.entries(
      catalog.results && typeof catalog.results === "object" && !Array.isArray(catalog.results) ? catalog.results : {},
    ).flatMap(([localId, value]) => {
      try {
        if (!manifest.actions.some((action) => action.localId === localId)) throw new Error(`Unknown result Action ${localId}`);
        const form = readResultForm(value, `Action ${localId}.result`);
        if (!manifest.types.some((type) => type.localId === form.targetType)) throw new Error(`Unknown result Type ${form.targetType}`);
        return [[localId, form]];
      } catch (error) {
        if (strict) throw error;
        return [];
      }
    }),
  );
  const translations: Record<string, CapabilityPresentationTranslation> = {};
  for (const [locale, rawTranslation] of Object.entries(catalog.translations as Record<string, unknown>)) {
    const canonical = canonicalLocale(locale);
    if (!canonical) throw new Error(`Capability presentation locale "${locale}" is invalid`);
    if (canonical === baseLocale) throw new Error(`Capability presentation translations must not repeat base locale ${baseLocale}`);
    if (translations[canonical]) throw new Error(`Capability presentation locale "${locale}" duplicates ${canonical}`);
    if (!rawTranslation || typeof rawTranslation !== "object" || Array.isArray(rawTranslation)) {
      throw new Error(`Capability presentation translation ${canonical} must be an object`);
    }
    const raw = rawTranslation as Record<string, unknown>;
    const extra = Object.keys(raw).find(
      (key) =>
        key !== "types" && key !== "queries" && key !== "actions" && key !== "commands" && key !== "events" && key !== "fileProvider",
    );
    if (strict && extra) throw new Error(`Capability presentation translation ${canonical} contains unsupported field "${extra}"`);
    const compileGroup = <T>(
      group: unknown,
      definitions: ReadonlyMap<string, T>,
      kind: string,
      compile: (entry: unknown, definition: T, label: string) => unknown,
    ): Readonly<Record<string, never>> | undefined => {
      if (group === undefined) return undefined;
      if (!group || typeof group !== "object" || Array.isArray(group)) throw new Error(`${kind} translations must be an object`);
      return Object.fromEntries(
        Object.entries(group as Record<string, unknown>).flatMap(([localId, entry]) => {
          const definition = definitions.get(localId);
          if (!definition) {
            if (strict) throw new Error(`${kind} translation references unknown localId "${localId}"`);
            return [];
          }
          try {
            return [[localId, compile(entry, definition, `${kind} ${localId}`)]];
          } catch (error) {
            if (strict) throw error;
            return [];
          }
        }),
      ) as Readonly<Record<string, never>>;
    };
    const translatedTypes = compileGroup(raw.types, types, "Resource type", (entry, definition, label) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${label} must be an object`);
      const copy = entry as Record<string, unknown>;
      const extraField = Object.keys(copy).find(
        (key) => key !== "title" && key !== "description" && key !== "codeAccount" && key !== "count",
      );
      if (strict && extraField) throw new Error(`${label} contains unsupported field "${extraField}"`);
      if (copy.title !== undefined) {
        if (typeof copy.title !== "string") throw new Error(`${label}.title must be text`);
        assertText(copy.title, `${label}.title`, 120);
      }
      if (copy.description !== undefined) {
        if (typeof copy.description !== "string") throw new Error(`${label}.description must be text`);
        assertText(copy.description, `${label}.description`, 500);
      }
      // A translated count needs base nouns to translate.
      const count =
        copy.count === undefined
          ? undefined
          : z
              .object({ one: z.string().trim().min(1).max(60), other: z.string().trim().min(1).max(60) })
              .strict()
              .parse(copy.count);
      if (count && !definition.count) throw new Error(`${label}.count needs a count on the resource type`);
      return {
        ...(copy.codeAccount !== undefined ? { codeAccount: CodeAccountTypeLabelsSchema.parse(copy.codeAccount) } : {}),
        ...(copy.title ? { title: String(copy.title).trim() } : {}),
        ...(copy.description ? { description: String(copy.description).trim() } : {}),
        ...(count ? { count } : {}),
      };
    });
    const translatedEvents = compileGroup(raw.events, events, "Event", (entry, _definition, label) => {
      const parsed = z.object({
        title: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().min(1).max(1000).optional(),
      });
      return (strict ? parsed.strict() : parsed).parse(entry);
    });
    const operationPresentation = (entry: unknown, operation: Parameters<typeof compileOperationPresentation>[1], label: string) => {
      const copy = compileOperationPresentation(entry, operation, label, strict);
      if (
        copy.result &&
        (!types.has(copy.result.targetType) ||
          (results[operation.localId] && results[operation.localId]!.targetType !== copy.result.targetType))
      )
        throw new Error(`${label}.result must retain its declared result Type`);
      return copy;
    };
    const translatedQueries = compileGroup(raw.queries, queries, "Query", operationPresentation);
    const translatedActions = compileGroup(raw.actions, actions, "Action", operationPresentation);
    const translatedCommands = compileGroup(raw.commands, commands, "Command", operationPresentation);
    const translatedProvider = ((): { title: string } | undefined => {
      if (raw.fileProvider === undefined) return undefined;
      try {
        if (!manifest.fileProvider?.title) throw new Error("fileProvider translation needs a fileProvider title in the base locale");
        const parsed = z.object({ title: z.string().trim().min(1).max(80).optional() });
        const copy = (strict ? parsed.strict() : parsed).parse(raw.fileProvider);
        return copy.title ? { title: copy.title } : undefined;
      } catch (error) {
        if (strict) throw error;
        return undefined;
      }
    })();
    translations[canonical] = {
      ...(translatedEvents ? { events: translatedEvents } : {}),
      ...(translatedProvider ? { fileProvider: translatedProvider } : {}),
      ...(translatedTypes ? { types: translatedTypes } : {}),
      ...(translatedQueries ? { queries: translatedQueries } : {}),
      ...(translatedActions ? { actions: translatedActions } : {}),
      ...(translatedCommands ? { commands: translatedCommands } : {}),
    };
  }
  return {
    baseLocale,
    ...(Object.keys(results).length ? { results } : {}),
    ...(sentences && Object.keys(sentences).length > 0 ? { sentences } : {}),
    ...(doneTitles && Object.keys(doneTitles).length > 0 ? { doneTitles } : {}),
    translations,
  };
};

const assertPropertyDescriptions = (schema: unknown, label: string, path: readonly string[] = []): void => {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  const value = schema as Record<string, unknown>;
  const properties = value.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    for (const [field, definition] of Object.entries(properties)) {
      if (!definition || typeof definition !== "object" || Array.isArray(definition)) continue;
      const property = definition as Record<string, unknown>;
      if (typeof property.description !== "string" || !property.description.trim()) {
        throw new Error(`${label}.${[...path, field].join(".")} needs a concise Zod description`);
      }
      assertPropertyDescriptions(property, label, [...path, field]);
    }
  }
  if (value.items) assertPropertyDescriptions(value.items, label, [...path, "[]"]);
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    if (!Array.isArray(value[keyword])) continue;
    value[keyword].forEach((entry, index) => assertPropertyDescriptions(entry, label, [...path, `${keyword}[${index}]`]));
  }
  const definitions = value.$defs;
  if (definitions && typeof definitions === "object" && !Array.isArray(definitions)) {
    for (const [name, definition] of Object.entries(definitions)) {
      assertPropertyDescriptions(definition, label, [...path, `$defs.${name}`]);
    }
  }
};

const assertCanonicalReaderInput = (schema: JsonSchema, label: string): void => {
  const properties = schema.properties;
  const id = properties && typeof properties === "object" && !Array.isArray(properties) ? (properties as JsonSchema).id : undefined;
  if (!id || typeof id !== "object" || Array.isArray(id) || (id as JsonSchema).type !== "string") {
    throw new Error(`${label} must require a string id field`);
  }
  const required = Array.isArray(schema.required) ? schema.required.filter((field): field is string => typeof field === "string") : [];
  if (!required.includes("id")) throw new Error(`${label} must require a string id field`);
  const additionalRequired = required.filter((field) => field !== "id");
  if (additionalRequired.length > 0) {
    throw new Error(`${label} cannot require fields other than id: ${additionalRequired.join(", ")}`);
  }
};

const assertClosedObjectInput = (schema: JsonSchema, label: string): void => {
  if (schema.type !== "object") throw new Error(`${label} must be a Zod object schema`);
  if (schema.additionalProperties !== false) throw new Error(`${label} must reject unknown properties`);
  assertPropertyDescriptions(schema, label);
};

const qualifiedId = (appId: string, localId: string): string => `${appId}.${localId}`;

const assertLocalId = (localId: string, label: string): void => {
  const parsed = CapabilityLocalIdSchema.safeParse(localId);
  if (!parsed.success) throw new Error(`${label} key "${localId}" is invalid: ${parsed.error.issues[0]?.message ?? "invalid id"}`);
};

const normalizeSearchTags = (definition: QueryDefinition, label: string) => {
  if (!definition.universalSearch) return undefined;
  assertDefinedFields(definition.universalSearch, UNIVERSAL_SEARCH_FIELDS, `${label} universalSearch`);
  const seen = new Set<string>();
  const tags = definition.universalSearch.tags.map((tag) => {
    assertDefinedFields(tag, SEARCH_TAG_FIELDS, `${label} search tag ${tag.tag}`);
    assertText(tag.tag, `${label} search tag`, 64);
    assertText(tag.title, `${label} search tag title`, 120);
    assertText(tag.description, `${label} search tag description`, 500);
    const canonical = tag.tag.trim().toLowerCase();
    const aliases = [...new Set((tag.aliases ?? []).map((alias) => alias.trim().toLowerCase()))].filter(Boolean);
    for (const value of [canonical, ...aliases]) {
      if (!/^[^\s#]+$/.test(value)) throw new Error(`${label} search tag "${value}" is invalid`);
      if (seen.has(value)) throw new Error(`${label} declares duplicate search tag or alias "${value}"`);
      seen.add(value);
    }
    return {
      tag: canonical,
      title: tag.title.trim(),
      description: tag.description.trim(),
      ...(aliases.length > 0 ? { aliases } : {}),
    };
  });
  return {
    tags,
    ...(definition.universalSearch.scopeTypes ? { scopeTypes: [...new Set(definition.universalSearch.scopeTypes)] } : {}),
    ...(definition.universalSearch.lookup ? { lookup: true as const } : {}),
  };
};

const compileOperationSchemas = (definition: QueryDefinition | CapabilityActionDefinition, label: string) => {
  assertText(definition.title, `${label} title`, 120);
  assertText(definition.description, `${label} description`, 1000);
  const inputSchema = projectSchema(definition.input, `${label} input`, "input");
  assertClosedObjectInput(inputSchema, `${label} input`);
  if (
    "idempotency" in definition &&
    Object.hasOwn((inputSchema.properties as Record<string, unknown> | undefined) ?? {}, "idempotencyKey")
  ) {
    throw new Error(`${label} input field "idempotencyKey" is reserved for capability transports`);
  }
  if (definition.app !== undefined) {
    assertDefinedFields(definition.app, { permission: true, run: true, callers: true }, `${label} app`);
    if (typeof definition.app.run !== "function") throw new Error(`${label} app.run must be a function`);
    const callers = definition.app.callers;
    if (callers !== undefined && (!CapabilityAppCallersSchema.safeParse(callers).success || new Set(callers).size !== callers.length))
      throw new Error(`${label} app.callers lists 1 to 16 distinct application IDs`);
    if (definition.stream) throw new Error(`${label} app calls cannot use streams`);
  }
  const resultZodSchema = capabilityResultSchema(definition.data);
  const dataSchema = projectSchema(definition.data, `${label} data`, "output");
  return {
    inputSchema,
    dataSchema,
    resultZodSchema,
    schemaHash: capabilityHash({
      inputSchema,
      dataSchema,
      ...(definition.target !== undefined ? { target: definition.target } : {}),
      ...(definition.refs !== undefined ? { refs: definition.refs } : {}),
      ...("code" in definition && definition.code !== undefined ? { code: definition.code } : {}),
      ...("unattended" in definition && definition.unattended !== undefined
        ? { unattended: z.literal(false).parse(definition.unattended) }
        : {}),
      ...(definition.app ? { appPermission: definition.app.permission } : {}),
      ...(definition.app?.callers ? { appCallers: [...definition.app.callers] } : {}),
      ...("appOnly" in definition && definition.appOnly !== undefined ? { appOnly: definition.appOnly } : {}),
      ...(definition.stream ? { stream: { direction: definition.stream.direction, maxBytes: definition.stream.maxBytes } } : {}),
    }),
  };
};

const operationRevision = (revision: number, label: string): number => {
  const parsed = CapabilityRevisionSchema.safeParse(revision);
  if (!parsed.success) throw new Error(`${label} revision must be an integer from 2 to 1000`);
  return parsed.data;
};

/** An app describes its known resources through one search Query, so a lookup of them is one request per app. */
const assertOneSearchLookup = (queries: Iterable<{ localId: string; universalSearch?: { lookup?: boolean } }>) => {
  const lookups = [...queries].filter((query) => query.universalSearch?.lookup).map((query) => query.localId);
  if (lookups.length > 1) throw new Error(`Only one Universal Search Query may declare lookup; found ${lookups.join(", ")}`);
};

export const compileCapabilities = (
  appId: string,
  definitions: CapabilityDefinitions,
  routes?: readonly string[],
): CompiledCapabilities => {
  if (definitions.protocolVersion !== CAPABILITY_PROTOCOL_VERSION) {
    throw new Error(`Unsupported capability protocol version ${String(definitions.protocolVersion)}`);
  }
  assertDefinedFields(definitions, DECLARATION_FIELDS, "Capability declaration");
  if (definitions.calendarSource !== undefined) {
    assertDefinedFields(definitions.calendarSource, CALENDAR_SOURCE_FIELDS, "calendarSource");
    // Author declarations must fail here; the manifest reader deliberately drops unreadable declarations.
    CapabilityCalendarSourceManifestSchema.parse(definitions.calendarSource);
  }
  if (definitions.fileProvider) assertDefinedFields(definitions.fileProvider, FILE_PROVIDER_FIELDS, "fileProvider");
  if (definitions.accountSource !== undefined) {
    assertDefinedFields(definitions.accountSource, ACCOUNT_SOURCE_FIELDS, "accountSource");
    assertDefinedFields(definitions.accountSource.signIn, { verify: true, changeExpired: true }, "accountSource.signIn");
    CapabilityAccountSourceManifestSchema.parse(definitions.accountSource);
  }

  if (definitions.appStatus !== undefined) CapabilityAppStatusManifestSchema.parse(definitions.appStatus);
  if (definitions.discussions !== undefined) CapabilityDiscussionsManifestSchema.parse(definitions.discussions);
  if (definitions.messageDrafts !== undefined) {
    assertDefinedFields(definitions.messageDrafts, MESSAGE_DRAFTS_FIELDS, "messageDrafts");
    CapabilityMessageDraftsManifestSchema.parse(definitions.messageDrafts);
  }
  for (const [localId, type] of Object.entries(definitions.types ?? {})) {
    const visited = new Set([localId]);
    let container = type.container;
    while (container !== undefined) {
      CapabilityLocalIdSchema.parse(container);
      const parent = definitions.types?.[container];
      if (!parent || !Object.hasOwn(definitions.types ?? {}, container))
        throw new Error(`Resource type ${localId}: unknown container ${container}`);
      if (visited.has(container)) throw new Error(`Resource type ${localId}: container cycle at ${container}`);
      visited.add(container);
      container = parent.container;
    }
  }

  validateCodeOwners(definitions);
  for (const key of [...Object.keys(definitions.queries ?? {}), ...Object.keys(definitions.actions ?? {})]) {
    if (key.startsWith("code.access.")) throw new Error(`Declared capability ${key} collides with the reserved Code access namespace`);
  }
  const localIds = new Set<string>();
  const registerLocalId = (localId: string, kind: string): void => {
    assertLocalId(localId, kind);
    if (localIds.has(localId)) throw new Error(`localId ${localId} is declared more than once across Types, Queries, and Actions`);
    localIds.add(localId);
  };

  const types = Object.entries(definitions.types ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([localId, definition]) => {
      registerLocalId(localId, "Resource type");
      assertDefinedFields(definition, TYPE_FIELDS, `Resource type ${localId}`);
      if (definition.pages !== undefined) {
        if (!definition.reader) throw new Error(`Resource type ${localId}: pages require a reader`);
        if (!Array.isArray(definition.pages) || definition.pages.length > RESOURCE_PAGES_PER_TYPE)
          throw new Error(`Resource type ${localId}: at most ${RESOURCE_PAGES_PER_TYPE} pages are allowed`);
        for (const path of definition.pages) {
          const issue = typeof path === "string" ? resourcePageIssue(path, routes, appId) : "Expected a page pattern string";
          if (issue) throw new Error(`Resource type ${localId} pages: ${issue}`);
        }
      }
      assertText(definition.title, `Resource type ${localId} title`, 120);
      assertText(definition.description, `Resource type ${localId} description`, 500);
      return {
        localId,
        title: definition.title.trim(),
        description: definition.description.trim(),
        ...(definition.codeAccount ? { codeAccount: CodeAccountTypeLabelsSchema.parse(definition.codeAccount) } : {}),
        ...(definition.count ? { count: typeCount(definition.count, localId) } : {}),
        ...(definition.icon ? { icon: definition.icon } : {}),
        ...(definition.color !== undefined ? { color: z.enum(CAPABILITY_RESOURCE_COLORS).parse(definition.color) } : {}),
        ...(definition.reader !== undefined ? { reader: CapabilityLocalIdSchema.parse(definition.reader) } : {}),
        ...(definition.assistant !== undefined ? { assistant: CapabilityAssistantSchema.parse(definition.assistant) } : {}),
      };
    });
  const typeIds = new Set(types.map((type) => qualifiedId(appId, type.localId)));

  assertOneSearchLookup(Object.entries(definitions.queries ?? {}).map(([localId, query]) => ({ localId, ...query })));
  for (const [localId, definition] of Object.entries(definitions.queries ?? {}))
    if (Object.hasOwn(definition, "appOnly")) throw new Error(`Query ${localId}: appOnly is reserved for platform-generated reader checks`);
  const generated: Record<string, AppQueryDefinition> = {};
  for (const [localId, type] of Object.entries(definitions.types ?? {})) {
    const managers = type.access?.managers;
    if (managers) {
      const queryId = `${localId}.managers`;
      if (Object.hasOwn(definitions.queries ?? {}, queryId)) throw new Error(`Generated Query ${queryId} collides with a declared Query`);
      generated[queryId] = {
        title: "Resolve resource notification managers",
        description: `Resolve current human managers of ${type.title} for background notices without impersonating them.`,
        input: ResourceManagersInputSchema,
        data: ResourceManagersDataSchema,
        openWorld: false,
        appOnly: true,
        run: async (value: unknown, context) => {
          if (!isAppCapabilityContext(context))
            return { ok: false, error: { code: "FORBIDDEN", message: "App authority required", status: 403 } };
          const input = ResourceManagersInputSchema.parse(value);
          const userIds = [...new Set(await managers(input, context))];
          if (
            userIds.length > input.limit ||
            userIds.some((id) => (input.afterId && id <= input.afterId) || (input.userId && id !== input.userId))
          )
            throw new Error(`Resource type ${localId} managers returned an invalid page`);
          return { ok: true, data: { data: ResourceManagersDataSchema.parse({ userIds: userIds.sort() }) } };
        },
      };
    }
    const explicit = type.access?.readable;
    const readable = explicit ?? eventPlaceReader(definitions, localId);
    if (!readable) continue;
    const queryId = `${localId}.readable`;
    if (Object.hasOwn(definitions.queries ?? {}, queryId)) throw new Error(`Generated Query ${queryId} collides with a declared Query`);
    const container = type.container;
    // A derived reader for a contained event place checks the place itself, a question reserved for Code's event-place
    // check (#3539), so its input has no container; a check that names one is refused instead of answered without it.
    const input = !container
      ? ResourceReadableInputSchema
      : !explicit
        ? ResourceReadableInputSchema.omit({ container: true })
        : ResourceReadableInputSchema.extend({
            container: ResourceReadableInputSchema.shape.container
              .unwrap()
              .extend({ type: z.literal(qualifiedId(appId, container)).describe("Declared container type.") })
              .describe("Expected current container of the resource."),
          });
    generated[queryId] = {
      title: "Check resource readers",
      description: `Check current principal readability of ${type.title} without granting content access.`,
      input,
      data: ResourceReadableDataSchema,
      openWorld: false,
      appOnly: true,
      run: async (value: unknown, context) => {
        if (!isAppCapabilityContext(context))
          return { ok: false, error: { code: "FORBIDDEN", message: "App authority required", status: 403 } };
        const parsed = input.parse(value);
        const principals = await activeResourcePrincipals(parsed.principals);
        const key = (principal: (typeof principals)[number]) => JSON.stringify(principal);
        const requested = new Set(principals.map(key));
        const result = ResourceReadableDataSchema.parse({ readable: await readable({ ...parsed, principals }, context) });
        if (result.readable.some((principal) => !requested.has(key(principal))))
          throw new Error(`Resource type ${localId} readable returned an unrequested principal`);
        return { ok: true, data: { data: result } };
      },
    };
  }
  const queries = new Map<string, CompiledCapabilityQuery>();
  for (const [localId, definition] of Object.entries({ ...definitions.queries, ...generated }).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    registerLocalId(localId, "Query");
    const label = `Query ${localId}`;
    assertDefinedFields(definition, QUERY_FIELDS, label);
    if (definition.appOnly !== undefined) {
      z.literal(true).parse(definition.appOnly);
      if (definition.stream) throw new Error(`${label}: app-only queries cannot use streams`);
    }
    assertDefinedStreamFields(definition.stream, label);
    if (
      definition.stream &&
      ((definition.stream.direction === "write" && !("idempotency" in definition)) || definition.stream.maxBytes <= 0)
    )
      throw new Error(`${label}: write streams require an Action and a positive byte budget`);
    if (definition.stream?.direction === "write" && "idempotency" in definition && definition.idempotency !== "required")
      throw new Error(`${label}: write streams require idempotency`);
    const schemas = compileOperationSchemas(definition, label);
    const widget = normalizeCapabilityWidget(definition, schemas.inputSchema, appId, label);
    if (definition.target !== undefined && !typeIds.has(qualifiedId(appId, definition.target)))
      throw new Error(`${label} target must name a declared type of the same app: ${definition.target}`);
    for (const [field, type] of Object.entries(definition.refs ?? {})) {
      if (!field || field.length > 100 || !typeIds.has(qualifiedId(appId, type)))
        throw new Error(`${label} ref ${field} must name a declared type of the same app: ${type}`);
    }
    if (definition.inputRefs !== undefined && definition.target !== undefined)
      throw new Error(`${label} declares a target; inputRefs are for app-wide Queries only`);
    for (const [field, type] of Object.entries(definition.inputRefs ?? {})) {
      // Ordinary Queries require explicit resources. Widget settings may be absent or defaulted;
      // the widget compiler checks their shapes, and the owning Query still authorizes every resource.
      const property = (schemas.inputSchema.properties as Record<string, { type?: unknown; default?: unknown }> | undefined)?.[field];
      const required = Array.isArray(schemas.inputSchema.required) && schemas.inputSchema.required.includes(field);
      if (
        !typeIds.has(qualifiedId(appId, type)) ||
        (widget
          ? !widget.settings.some((setting) => setting.name === field && setting.kind === "resource")
          : property?.type !== "string") ||
        (!widget && (!required || property?.default !== undefined))
      )
        throw new Error(
          `${label} inputRefs ${field} must be ${widget ? "a string input field" : "a required string input field without a default"} naming a declared type of the same app: ${type}`,
        );
    }

    if (definition.universalSearch) {
      const expectedInput = projectSchema(UniversalSearchInputSchema, "Universal Search input", "input");
      const expectedData = projectSchema(UniversalSearchDataSchema, "Universal Search data", "output");
      if (capabilityHash(schemas.inputSchema) !== capabilityHash(expectedInput)) {
        throw new Error(`${label} exposed through Universal Search must use UniversalSearchInputSchema`);
      }
      if (capabilityHash(schemas.dataSchema) !== capabilityHash(expectedData)) {
        throw new Error(`${label} exposed through Universal Search must use UniversalSearchDataSchema`);
      }
    }
    const manifest = {
      localId,
      title: definition.title.trim(),
      description: definition.description.trim(),
      inputSchema: schemas.inputSchema,
      dataSchema: schemas.dataSchema,
      schemaHash: schemas.schemaHash,
      ...(definition.target !== undefined ? { target: definition.target } : {}),
      ...(definition.refs !== undefined ? { refs: definition.refs } : {}),
      ...("code" in definition && definition.code !== undefined ? { code: definition.code } : {}),
      ...(definition.inputRefs !== undefined ? { inputRefs: { ...definition.inputRefs } } : {}),
      ...("unattended" in definition && definition.unattended !== undefined
        ? { unattended: z.literal(false).parse(definition.unattended) }
        : {}),
      ...(definition.app ? { appPermission: definition.app.permission } : {}),
      ...(definition.app?.callers ? { appCallers: [...definition.app.callers] } : {}),
      ...(definition.stream ? { stream: { direction: definition.stream.direction, maxBytes: definition.stream.maxBytes } } : {}),
      ...(definition.revision !== undefined ? { revision: operationRevision(definition.revision, label) } : {}),
      openWorld: definition.openWorld,
      universalSearch: normalizeSearchTags(definition, label),
      ...(widget ? { widget } : {}),
      ...(definition.appOnly !== undefined ? { appOnly: definition.appOnly } : {}),
    } satisfies CapabilityQueryManifest;
    for (const type of manifest.universalSearch?.scopeTypes ?? []) {
      if (!typeIds.has(qualifiedId(appId, type))) throw new Error(`${label} declares an unknown search scope type ${type}`);
    }
    if (
      (manifest.target !== undefined || manifest.refs !== undefined) &&
      (manifest.universalSearch || capabilityQueryChecksActionOutcome(manifest))
    )
      throw new Error(`${label}: platform search and Action-check contracts do not supply target or refs`);
    capabilityToolInputSchema(manifest);
    queries.set(localId, {
      definition,
      manifest,
      resultSchema: schemas.resultZodSchema,
    });
  }
  for (const type of types) {
    if (definitions.types?.[type.localId]?.access && !type.reader)
      throw new Error(`Resource type ${type.localId}: access requires a reader`);
    if (!type.reader) continue;
    const reader = queries.get(type.reader);
    if (!reader) throw new Error(`Resource type ${type.localId} reader ${type.reader} must name an existing Query`);
    if (reader.manifest.appOnly) throw new Error(`Resource type ${type.localId} reader cannot be app-only`);
    if (reader.manifest.target !== undefined || reader.manifest.refs !== undefined)
      throw new Error(`Resource type ${type.localId} reader contract does not supply target or refs`);
    assertCanonicalReaderInput(reader.manifest.inputSchema, `Resource type ${type.localId} reader ${type.reader} input`);
  }
  const actions = new Map<string, CompiledCapabilityAction>();
  for (const [localId, definition] of Object.entries({ ...definitions.actions }).sort(([left], [right]) => left.localeCompare(right))) {
    registerLocalId(localId, "Action");
    const label = `Action ${localId}`;
    assertDefinedFields(definition, ACTION_FIELDS, label);
    assertDefinedStreamFields(definition.stream, label);
    if (definition.policy !== undefined) {
      const parsedPolicy = CapabilityActionPolicySchema.safeParse(definition.policy);
      if (!parsedPolicy.success) throw new Error(`${label} has invalid policy: ${parsedPolicy.error.message}`);
      if (definition.approval !== undefined) throw new Error(`${label} policy and approval are mutually exclusive`);
      if (!definition.review) throw new Error(`${label} policy requires review()`);
      if ("silent" in parsedPolicy.data && (definition.destructive || definition.openWorld))
        throw new Error(`${label} destructive or open-world policy must ask`);
      if ("silent" in parsedPolicy.data && parsedPolicy.data.chat === "automatic" && definition.idempotency !== "required")
        throw new Error(`${label} automatic chat policy requires idempotency: "required"`);
      if (
        "ask" in parsedPolicy.data &&
        (parsedPolicy.data.ask === "sends" || parsedPolicy.data.ask === "deletes") &&
        definition.idempotency !== "required"
      )
        throw new Error(`${label} sends or deletes policy requires idempotency: "required"`);
    }
    // Declaration rule, documented in docs/platform/capabilities.md:
    // destructive means irreversible or externally visible. An irreversible or
    // open-world effect must always be reviewable and safely repeatable, and
    // must never be approved once and then replayed silently.
    if (definition.destructive && !definition.review) {
      throw new Error(`${label} is destructive and must declare review()`);
    }
    if (definition.destructive && definition.idempotency !== "required") {
      throw new Error(`${label} is destructive and must declare idempotency: "required"`);
    }
    if (definition.openWorld && !definition.review) {
      throw new Error(`${label} is open-world and must declare review()`);
    }
    if (definition.openWorld && definition.idempotency !== "required") {
      throw new Error(`${label} is open-world and must declare idempotency: "required"`);
    }
    if (definition.approval === "rememberable" && definition.openWorld) {
      throw new Error(`${label} cannot remember approval for an open-world effect`);
    }
    if (definition.approval === "rememberable" && definition.destructive) {
      throw new Error(`${label} cannot remember approval for a destructive effect`);
    }
    if (definition.approval === "none" && (definition.destructive || definition.openWorld)) {
      throw new Error(`${label} cannot skip approval for destructive or open-world effects`);
    }
    if (definition.approval === "rememberable" && !definition.review) {
      throw new Error(`${label} must provide a review before approval can be remembered`);
    }
    if (
      definition.stream &&
      ((definition.stream.direction === "write" && !("idempotency" in definition)) || definition.stream.maxBytes <= 0)
    )
      throw new Error(`${label}: write streams require an Action and a positive byte budget`);
    if (definition.stream?.direction === "write" && "idempotency" in definition && definition.idempotency !== "required")
      throw new Error(`${label}: write streams require idempotency`);
    const schemas = compileOperationSchemas(definition, label);
    if (definition.target !== undefined && !typeIds.has(qualifiedId(appId, definition.target)))
      throw new Error(`${label} target must name a declared type of the same app: ${definition.target}`);
    for (const [field, type] of Object.entries(definition.refs ?? {})) {
      if (!field || field.length > 100 || !typeIds.has(qualifiedId(appId, type)))
        throw new Error(`${label} ref ${field} must name a declared type of the same app: ${type}`);
    }

    const manifest = {
      localId,
      title: definition.title.trim(),
      description: definition.description.trim(),
      inputSchema: schemas.inputSchema,
      dataSchema: schemas.dataSchema,
      schemaHash: schemas.schemaHash,
      ...(definition.target !== undefined ? { target: definition.target } : {}),
      ...(definition.refs !== undefined ? { refs: definition.refs } : {}),
      ...("code" in definition && definition.code !== undefined ? { code: definition.code } : {}),
      ...("unattended" in definition && definition.unattended !== undefined
        ? { unattended: z.literal(false).parse(definition.unattended) }
        : {}),
      ...(definition.app ? { appPermission: definition.app.permission } : {}),
      ...(definition.app?.callers ? { appCallers: [...definition.app.callers] } : {}),
      ...(definition.stream ? { stream: { direction: definition.stream.direction, maxBytes: definition.stream.maxBytes } } : {}),
      ...(definition.revision !== undefined ? { revision: operationRevision(definition.revision, label) } : {}),
      destructive: definition.destructive,
      openWorld: definition.openWorld,
      idempotency: definition.idempotency,
      ...(definition.policy
        ? "silent" in definition.policy
          ? { approval: "rememberable" as const }
          : {}
        : definition.approval
          ? { approval: definition.approval }
          : {}),
      ...(definition.review ? { review: true as const } : {}),
    } satisfies CapabilityActionManifest;
    capabilityToolInputSchema(manifest);
    actions.set(localId, {
      definition,
      manifest,
      resultSchema: schemas.resultZodSchema,
    });
  }

  const commands = Object.entries(definitions.commands ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([localId, definition]) => {
      registerLocalId(localId, "Command");
      assertDefinedFields(definition, COMMAND_FIELDS, `Command ${localId}`);
      const inputSchema = projectSchema(definition.input, `Command ${localId} input`, "input");
      assertClosedObjectInput(inputSchema, `Command ${localId} input`);
      return CapabilityCommandManifestSchema.parse({
        localId,
        title: definition.title.trim(),
        description: definition.description.trim(),
        icon: definition.icon,
        keywords: [...(definition.keywords ?? [])],
        inputSchema,
        path: definition.path,
      });
    });

  const events = new Map<string, CompiledAppEvent>();
  for (const [localId, definition] of Object.entries(definitions.events ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    registerLocalId(localId, "Event");
    assertDefinedFields(
      definition,
      {
        version: true,
        title: true,
        description: true,
        subject: true,
        place: true,
        group: true,
        schema: true,
        automation: true,
        catchup: true,
      } satisfies DefinedFields<AppEventDefinition>,
      `Event ${localId}`,
    );
    if (!types.some((type) => type.localId === definition.subject)) throw new Error(`Event ${localId} subject must reference a local Type`);
    if (definition.place && !types.some((type) => type.localId === definition.place && type.reader))
      throw new Error(`Event ${localId} place must reference a local Type with a reader`);
    if (definition.group !== undefined && !types.some((type) => type.localId === definition.group))
      throw new Error(`Event ${localId} group must reference a local Type`);
    const schemas = compileAppEventSchema(definition.schema, `Event ${localId} data`);
    if (definition.catchup && !queries.has(definition.catchup)) throw new Error(`Event ${localId} catchup must reference a local Query`);
    assertAppEventDeclarationSize(appId, localId, definition, schemas.dataSchema);
    const manifest = CapabilityEventManifestSchema.parse({
      localId,
      version: definition.version,
      title: definition.title,
      description: definition.description,
      subject: definition.subject,
      ...(definition.place !== undefined ? { place: definition.place } : {}),
      ...schemas,
      ...(definition.automation !== undefined ? { automation: definition.automation } : {}),
      ...(definition.catchup !== undefined ? { catchup: definition.catchup } : {}),
    });
    events.set(localId, { definition, manifest });
  }
  const eventGroups = Object.fromEntries(
    [...events].flatMap(([localId, event]) => (event.definition.group === undefined ? [] : [[localId, event.definition.group]])),
  );
  const subscribes = new Map<string, CompiledAppEventSubscription>();
  for (const [type, definition] of Object.entries(definitions.subscribes ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    CapabilityQualifiedIdSchema.parse(type);
    assertDefinedFields(
      definition,
      { version: true, schema: true, run: true } satisfies DefinedFields<AppEventSubscriptionDefinition>,
      `Subscription ${type}`,
    );
    if (typeof definition.run !== "function") throw new Error(`Subscription ${type} needs run`);
    const manifest = CapabilitySubscriptionManifestSchema.parse({
      type,
      version: definition.version,
      ...compileAppEventSchema(definition.schema, `Subscription ${type} data`, "reader"),
    });
    subscribes.set(type, { definition, manifest });
  }

  const policies = Object.fromEntries(
    [...actions].flatMap(([localId, action]) => (action.definition.policy ? [[localId, action.definition.policy]] : [])),
  );
  const fileProvider = definitions.fileProvider;
  const calendarSource = definitions.calendarSource;
  const accountSource = definitions.accountSource && CapabilityAccountSourceManifestSchema.parse(definitions.accountSource);
  const resourcePages = Object.entries(definitions.types ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([type, definition]) => (definition.pages ?? []).map((path) => ({ type, path })));
  const resourceTypes: CapabilityResourceTypeModel[] = types.flatMap((type) => {
    const declaration = definitions.types?.[type.localId];
    const model: CapabilityResourceTypeModel = {
      type: type.localId,
      ...(declaration?.container ? { container: declaration.container } : {}),
      ...(generated[`${type.localId}.readable`] ? { readable: true } : {}),
      ...(declaration?.serviceAccounts
        ? { serviceAccountLevels: objectServiceAccountLevels(declaration.serviceAccounts, type.localId) }
        : {}),
    };
    const reader = type.reader ? queries.get(type.reader) : undefined;
    if (
      reader &&
      typeViewIssues({ types, queries: [...queries.values()].map((query) => query.manifest), resourceTypes: [model] }, type.localId)
        .length === 0
    )
      model.view = true;
    return model.container || model.readable || model.view || model.serviceAccountLevels ? [model] : [];
  });
  const manifestBase = {
    ...(resourceTypes.length ? { resourceTypes } : {}),
    ...(definitions.code
      ? {
          code: {
            owners: [...(definitions.code?.owners ?? [])].sort(),
            ...(definitions.code?.ownerRead ? { ownerRead: definitions.code.ownerRead } : {}),
            ...(definitions.code?.ownerLookup ? { ownerLookup: definitions.code.ownerLookup } : {}),
            ...(definitions.code?.pages ? { pages: { ...definitions.code.pages } } : {}),
            ...(definitions.code?.publicRoutes === false ? { publicRoutes: false as const } : {}),
          },
        }
      : {}),
    ...(definitions.appStatus ? { appStatus: definitions.appStatus } : {}),
    ...(definitions.discussions ? { discussions: definitions.discussions } : {}),
    ...(definitions.messageDrafts ? { messageDrafts: { ...definitions.messageDrafts } } : {}),
    ...(resourcePages.length ? { resourcePages } : {}),
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    appId,
    ...(definitions.sdkExportName === undefined ? {} : { sdkExportName: definitions.sdkExportName }),
    types,
    queries: [...queries.values()].map((entry) => entry.manifest),
    actions: [...actions.values()].map((entry) => entry.manifest),
    commands,
    ...(definitions.events !== undefined ? { events: [...events.values()].map((event) => event.manifest) } : {}),
    // Omitted when unused so manifests without a group keep their earlier hash.
    ...(Object.keys(eventGroups).length ? { eventGroups } : {}),
    ...(definitions.subscribes !== undefined ? { subscribes: [...subscribes.values()].map((subscription) => subscription.manifest) } : {}),
    ...(Object.keys(policies).length ? { policies } : {}),
    // Omitted when unused so manifests without a provider keep their earlier hash.
    ...(calendarSource ? { calendarSource: { ...calendarSource } } : {}),
    ...(accountSource ? { accountSource } : {}),
    ...(fileProvider
      ? {
          fileProvider: {
            list: fileProvider.list,
            read: fileProvider.read,
            ...(fileProvider.save ? { save: fileProvider.save } : {}),
            // Title and icon are omitted when unset, so providers without them keep their earlier hash.
            ...(fileProvider.title !== undefined ? { title: fileProvider.title.trim() } : {}),
            ...(fileProvider.icon !== undefined ? { icon: fileProvider.icon } : {}),
          },
        }
      : {}),
  };
  const manifest = StrictCapabilityManifestSchema.parse({
    ...manifestBase,
    manifestHash: capabilityHash(manifestBase),
  });
  // Exact schema identity is a producer check; deployed consumers allow compatible versions.
  for (const [binding, contract] of [
    ["ownerRead", codeOwnerRead],
    ["ownerLookup", codeOwnerLookup],
  ] as const) {
    const queryId = manifest.code?.[binding];
    if (!queryId) continue;
    const reader = queries.get(queryId);
    if (
      !reader ||
      reader.manifest.target ||
      reader.manifest.appOnly ||
      Object.keys(reader.manifest.refs ?? {}).length ||
      Object.keys(reader.manifest.inputRefs ?? {}).length ||
      reader.manifest.code !== false ||
      capabilityHash(reader.manifest.inputSchema) !== capabilityHash(projectSchema(contract.input, "Code owners input", "input")) ||
      capabilityHash(reader.manifest.dataSchema) !== capabilityHash(projectSchema(contract.data, "Code owners data", "output"))
    )
      throw new Error(`Code ${binding} must name an app-wide code:false Query using its public input and data.`);
  }
  for (const type of manifest.types) {
    if (!type.assistant) continue;
    const provider = manifest.queries.find((query) => query.localId === type.assistant!.provider);
    if (
      provider &&
      capabilityHash(provider.dataSchema) !== capabilityHash(projectSchema(AssistantPlaceSchema, "Assistant place", "output"))
    )
      throw new Error(`Resource type ${type.localId}: assistant provider data must be AssistantPlaceSchema`);
  }
  const placeIssues = assistantPlaceIssues(manifest);
  if (placeIssues.length) throw new Error(`assistant: ${placeIssues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  const statusIssues = appStatusIssues(manifest);
  if (statusIssues.length) throw new Error(`appStatus: ${statusIssues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  const discussionIssues = discussionsIssues(manifest);
  if (discussionIssues.length)
    throw new Error(`discussions: ${discussionIssues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  const draftIssues = messageDraftsIssues(manifest);
  if (draftIssues.length)
    throw new Error(
      `messageDrafts does not match the message-drafts contract:\n- ${draftIssues.map((issue) => `${issue.function} (${issue.localId}) ${issue.path}: ${issue.message}`).join("\n- ")}`,
    );
  const calendarIssues = calendarSourceIssues(manifest);
  if (calendarIssues.length)
    throw new Error(
      `calendarSource does not match the calendar-source contract:\n- ${calendarIssues.map((issue) => `${issue.function} (${issue.localId}) ${issue.path}: ${issue.message}`).join("\n- ")}`,
    );
  const sourceIssues = accountSourceIssues(manifest);
  if (sourceIssues.length)
    throw new Error(
      `accountSource does not match the account-source contract:\n- ${sourceIssues.map((issue) => `${issue.function} (${issue.localId}) ${issue.path}: ${issue.message}`).join("\n- ")}`,
    );
  const providerIssues = fileProviderIssues(manifest);
  if (providerIssues.length > 0) {
    throw new Error(
      `fileProvider does not match the file-provider contract:\n- ${providerIssues
        .map((issue) => `${issue.function} (${issue.localId}) ${issue.path}: ${issue.message}`)
        .join("\n- ")}`,
    );
  }
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest)).byteLength;
  if (manifestBytes > MAX_CAPABILITY_MANIFEST_BYTES) {
    throw new Error(`Capability manifest exceeds the ${MAX_CAPABILITY_MANIFEST_BYTES}-byte registry limit`);
  }
  const presentation = compileCapabilityPresentation(manifest, definitions.presentation);
  return { appId, appPrefixes: routes ?? [], manifest, presentation, typeIds, queries, actions, events, subscribes };
};

const applySchemaPresentation = (schema: Record<string, unknown>, descriptions: Readonly<Record<string, string>> | undefined) => {
  if (!descriptions || Object.keys(descriptions).length === 0) return schema;
  const localized = structuredClone(schema);
  const paths = Object.keys(descriptions);
  const visit = (value: unknown, prefix = ""): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const node = value as Record<string, unknown>;
    // A shared `$defs` entry serves several paths. Copy it into this place only when a localized field
    // lies below it, so one path's wording never reaches the others; the registry record stays shared.
    // Resolve against the unlocalized schema, so a copy never carries another path's translations.
    const target = typeof node.$ref === "string" ? localSchemaRef(schema, node.$ref) : undefined;
    if (target && paths.some((path) => !prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[]`))) {
      const { $ref: _ref, ...siblings } = node;
      delete node.$ref;
      Object.assign(node, structuredClone(target), siblings);
    }
    const properties = node.properties;
    if (properties && typeof properties === "object" && !Array.isArray(properties)) {
      for (const [field, definition] of Object.entries(properties)) {
        const path = prefix ? `${prefix}.${field}` : field;
        if (definition && typeof definition === "object" && !Array.isArray(definition) && descriptions[path]) {
          (definition as Record<string, unknown>).description = descriptions[path];
        }
        visit(definition, path);
      }
    }
    if (node.items) visit(node.items, `${prefix}[]`);
    for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
      if (Array.isArray(node[keyword])) node[keyword].forEach((entry) => visit(entry, prefix));
    }
  };
  visit(localized);
  return localized;
};

const presentationOverlays = (catalog: CapabilityPresentationCatalog, requestedLocale: string): CapabilityPresentationTranslation[] => {
  const byLocale = new Map(
    Object.entries(catalog.translations).flatMap(([locale, translation]) => {
      const canonical = canonicalLocale(locale);
      return canonical ? [[canonical, translation] as const] : [];
    }),
  );
  return localeFallbackChain(requestedLocale, normalizeLocale(catalog.baseLocale))
    .filter((locale) => locale !== normalizeLocale(catalog.baseLocale))
    .reverse()
    .flatMap((locale) => {
      const translation = byLocale.get(locale);
      return translation ? [translation] : [];
    });
};

/** The display title of one Query or Action in the requested locale, without rebuilding the manifest. */
export const resolveCapabilityOperationTitle = (
  operation: Pick<CapabilityQueryManifest, "localId" | "title">,
  group: "queries" | "actions",
  catalog: CapabilityPresentationCatalog | undefined,
  requestedLocale: string,
): string =>
  (catalog ? presentationOverlays(catalog, requestedLocale) : []).reduce(
    (title, translation) => translation[group]?.[operation.localId]?.title ?? title,
    operation.title,
  );

/**
 * What a finished Query did, in the requested locale, or `undefined` when its app gives no past form there. The
 * past form comes from the same locale as the title it stands for, so a step never mixes two languages.
 */
export const resolveCapabilityQueryDoneTitle = (
  operation: Pick<CapabilityQueryManifest, "localId">,
  catalog: CapabilityPresentationCatalog | undefined,
  requestedLocale: string,
): string | undefined => {
  if (!catalog) return undefined;
  return presentationOverlays(catalog, requestedLocale).reduce<string | undefined>((done, translation) => {
    const copy = translation.queries?.[operation.localId];
    return copy?.title !== undefined || copy?.doneTitle !== undefined ? copy.doneTitle : done;
  }, catalog.doneTitles?.[operation.localId]);
};

/**
 * Everything a reader needs to word calls of one Action in the requested locale: its title, the app's
 * sentences, and the labelled fields of the generic sentence. Derived only from the live manifest and
 * presentation catalog, the same way for every app.
 */
export const resolveCapabilityActionWording = (
  operation: CapabilityActionManifest,
  catalog: CapabilityPresentationCatalog | undefined,
  requestedLocale: string,
): CapabilityActionWording => {
  const overlays = catalog ? presentationOverlays(catalog, requestedLocale) : [];
  const inputDescriptions = Object.assign({}, ...overlays.map((translation) => translation.actions?.[operation.localId]?.input ?? {}));
  const sentences = resolveCapabilityActionSentences(operation.localId, catalog, requestedLocale);
  return {
    result: overlays.reduce((form, overlay) => overlay.actions?.[operation.localId]?.result ?? form, catalog?.results?.[operation.localId]),
    title: resolveCapabilityOperationTitle(operation, "actions", catalog, requestedLocale),
    ...(sentences ? { sentences } : {}),
    fields: capabilitySentenceFields({
      inputSchema: operation.inputSchema,
      dataSchema: operation.dataSchema,
      sentences,
      inputDescriptions,
    }),
  };
};

/** Resolve only human presentation; stable IDs, flags, tags, aliases, and data shapes stay untouched. */
export const resolveCapabilityManifestPresentation = (
  manifest: CapabilityManifest,
  catalog: CapabilityPresentationCatalog | undefined,
  requestedLocale: string,
): CapabilityManifest => {
  if (!catalog) return manifest;
  let current = manifest;
  for (const translation of presentationOverlays(catalog, requestedLocale)) {
    const manifestBase = {
      protocolVersion: current.protocolVersion,
      appId: current.appId,
      ...(current.sdkExportName === undefined ? {} : { sdkExportName: current.sdkExportName }),
      types: current.types.map((type) => {
        const copy = translation.types?.[type.localId];
        return copy
          ? {
              ...type,
              title: copy.title ?? type.title,
              description: copy.description ?? type.description,
              ...(copy.codeAccount ? { codeAccount: copy.codeAccount } : {}),
              ...(copy.count && type.count ? { count: copy.count } : {}),
            }
          : type;
      }),
      queries: current.queries.map((operation) => {
        const copy = translation.queries?.[operation.localId];
        if (!copy) return operation;
        return {
          ...operation,
          title: copy.title ?? operation.title,
          description: copy.description ?? operation.description,
          inputSchema: applySchemaPresentation(operation.inputSchema, copy.input),
          dataSchema: applySchemaPresentation(operation.dataSchema, copy.data),
          ...(operation.widget
            ? {
                widget: {
                  ...operation.widget,
                  settings: operation.widget.settings.map((field) => {
                    const setting = copy.widget?.settings?.[field.name];
                    return {
                      ...field,
                      label: setting?.label ?? field.label,
                      ...(field.kind === "text" && setting?.placeholder !== undefined ? { placeholder: setting.placeholder } : {}),
                      ...(field.kind === "choice"
                        ? {
                            options: field.options.map((option) => ({
                              ...option,
                              label: setting?.options?.[option.value] ?? option.label,
                            })),
                          }
                        : {}),
                    };
                  }),
                },
              }
            : {}),
          ...(operation.universalSearch
            ? {
                universalSearch: {
                  ...operation.universalSearch,
                  tags: operation.universalSearch.tags.map((tag) => {
                    const tagCopy = copy.searchTags?.[tag.tag];
                    return tagCopy
                      ? { ...tag, title: tagCopy.title ?? tag.title, description: tagCopy.description ?? tag.description }
                      : tag;
                  }),
                },
              }
            : {}),
        };
      }),
      commands: current.commands.map((operation) => {
        const copy = translation.commands?.[operation.localId];
        return copy
          ? {
              ...operation,
              title: copy.title ?? operation.title,
              description: copy.description ?? operation.description,
              inputSchema: applySchemaPresentation(operation.inputSchema, copy.input),
              keywords: copy.keywords ? [...copy.keywords] : operation.keywords,
            }
          : operation;
      }),
      actions: current.actions.map((operation) => {
        const copy = translation.actions?.[operation.localId];
        return copy
          ? {
              ...operation,
              title: copy.title ?? operation.title,
              description: copy.description ?? operation.description,
              inputSchema: applySchemaPresentation(operation.inputSchema, copy.input),
              dataSchema: applySchemaPresentation(operation.dataSchema, copy.data),
            }
          : operation;
      }),
      ...(current.events
        ? {
            events: current.events.map((event) => {
              const copy = translation.events?.[event.localId];
              return copy ? { ...event, title: copy.title ?? event.title, description: copy.description ?? event.description } : event;
            }),
          }
        : {}),
      ...(current.eventGroups ? { eventGroups: current.eventGroups } : {}),
      ...(current.subscribes ? { subscribes: current.subscribes } : {}),
      ...(current.resourceTypes ? { resourceTypes: current.resourceTypes } : {}),
      ...(current.code ? { code: current.code } : {}),
      ...(current.appStatus ? { appStatus: current.appStatus } : {}),
      ...(current.discussions ? { discussions: current.discussions } : {}),
      ...(current.messageDrafts ? { messageDrafts: current.messageDrafts } : {}),
      ...(current.resourcePages ? { resourcePages: current.resourcePages } : {}),
      ...(current.calendarSource ? { calendarSource: current.calendarSource } : {}),
      ...(current.accountSource ? { accountSource: current.accountSource } : {}),
      ...(current.fileProvider
        ? {
            fileProvider:
              current.fileProvider.title && translation.fileProvider?.title
                ? { ...current.fileProvider, title: translation.fileProvider.title }
                : current.fileProvider,
          }
        : {}),
      ...(current.policies ? { policies: current.policies } : {}),
    };
    current = CapabilityManifestSchema.parse({ ...manifestBase, manifestHash: capabilityHash(manifestBase) });
  }
  return current;
};

const passes = (check: () => void): boolean => {
  try {
    check();
    return true;
  } catch {
    return false;
  }
};

/** Checks what the manifest schema cannot: that this release can call the operation as described. */
const assertUsableOperation = (operation: CapabilityQueryManifest | CapabilityActionManifest): void => {
  try {
    z.fromJSONSchema(structuredClone(operation.inputSchema));
    z.fromJSONSchema(structuredClone(operation.dataSchema));
  } catch (error) {
    throw new Error(
      `Operation ${operation.localId} contains unsupported JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assertClosedObjectInput(operation.inputSchema, `Operation ${operation.localId} input`);
  if (operation.stream?.direction === "write" && (!("idempotency" in operation) || operation.idempotency !== "required")) {
    throw new Error(`Operation ${operation.localId} write streams require an idempotent Action`);
  }
  if ("appOnly" in operation && operation.appOnly !== undefined && operation.stream) throw new Error("App-only queries cannot use streams");
  capabilityToolInputSchema(operation);
  if (
    !("idempotency" in operation) &&
    (operation.target !== undefined || operation.refs !== undefined) &&
    (operation.appOnly || operation.universalSearch || capabilityQueryChecksActionOutcome(operation))
  )
    throw new Error("Platform search and Action-check contracts do not supply target or refs");
  const expectedSchemaHash = capabilityHash({
    inputSchema: operation.inputSchema,
    dataSchema: operation.dataSchema,
    ...(operation.target !== undefined ? { target: operation.target } : {}),
    ...(operation.refs !== undefined ? { refs: operation.refs } : {}),
    ...("code" in operation && operation.code !== undefined ? { code: operation.code } : {}),
    ...("unattended" in operation && operation.unattended !== undefined ? { unattended: operation.unattended } : {}),
    ...(operation.appPermission ? { appPermission: operation.appPermission } : {}),
    ...(operation.appCallers ? { appCallers: operation.appCallers } : {}),
    ...("appOnly" in operation && operation.appOnly !== undefined ? { appOnly: operation.appOnly } : {}),
    ...(operation.stream ? { stream: operation.stream } : {}),
  });
  if (operation.schemaHash !== expectedSchemaHash) throw new Error(`Operation ${operation.localId} schemaHash does not match its schemas`);
  if ("universalSearch" in operation && operation.universalSearch) {
    if (
      !universalSearchInputHashes().includes(capabilityHash(operation.inputSchema)) ||
      !universalSearchDataHashes().includes(capabilityHash(operation.dataSchema))
    ) {
      throw new Error(`Operation ${operation.localId} advertises Universal Search with non-canonical schemas`);
    }
    // a lookup needs the input that carries `refs`
    if (operation.universalSearch.lookup && capabilityHash(operation.inputSchema) !== universalSearchInputHashes()[0])
      throw new Error(`Operation ${operation.localId} declares search lookups without the current Universal Search input`);
  }
};

/**
 * Accept the current search schema and the earlier versions before per-row `tag`, `group`, metadata `format`, and
 * result `context`/`status`. Project each historical shape without newer fields, preserving the app's original hashes.
 * Results still parse, because the newer fields are optional.
 */
let searchInputHashes: string[] | undefined;
/** Accept the current search input and the one before `refs` came, from an app built before lookups. */
const universalSearchInputHashes = () => {
  searchInputHashes ??= [UniversalSearchInputSchema, UniversalSearchInputSchema.omit({ refs: true })].map((schema) =>
    capabilityHash(projectSchema(schema, "Universal Search input", "input")),
  );
  return searchInputHashes;
};

let searchDataHashes: string[] | undefined;
const universalSearchDataHashes = () => {
  if (searchDataHashes) return searchDataHashes;
  const withoutTag = CloudResourceViewSchema.omit({ tag: true });
  // the shapes before result Actions (`actions`) and places (`location`) came
  const withoutActions = withoutTag.omit({ actions: true, location: true });
  const withoutGroup = withoutActions.omit({ group: true });
  const untypedMetadata = withoutGroup.extend({
    metadata: z
      .array(z.object({ label: z.string().min(1).max(120), value: z.string().max(1000) }).strict())
      .max(20)
      .optional()
      .describe("Small structured metadata shown with the result."),
  });
  searchDataHashes = [
    UniversalSearchDataSchema,
    z.array(withoutTag).max(100),
    z.array(withoutActions).max(100),
    z.array(withoutGroup).max(100),
    z.array(untypedMetadata).max(100),
    z.array(untypedMetadata.omit({ context: true, status: true })).max(100),
  ].map((schema) => capabilityHash(projectSchema(schema, "Universal Search data", "output")));
  return searchDataHashes;
};

const assertUsableCommand = (command: CapabilityCommandManifest): void => {
  z.fromJSONSchema(structuredClone(command.inputSchema));
  assertClosedObjectInput(command.inputSchema, `Command ${command.localId} input`);
};

/**
 * Validates an untrusted live manifest and recomputes every integrity hash.
 *
 * The manifest as a whole must be intact: the app id, unique local IDs, and the manifest hash. That
 * hash is checked against what the app sent, including everything ignored here, and stays the
 * manifest's identity: the app's registry summary still matches, so the app is not treated as changed
 * and a manifest without newer fields keeps its hash.
 *
 * Entries read like every reader reads them (`CapabilityManifestSchema`). An operation or Command this
 * release cannot use as described, for example because it cannot read its JSON Schema, is left out the
 * same way, together with what depends on it, and a Type whose reader Query does not take a single `id`
 * keeps no reader. The app's other entries stay available.
 */
export const parseCapabilityManifest = (value: unknown, expectedAppId: string): CapabilityManifest => {
  const sent = CapabilityManifestSchema.parse(value);
  if (sent.appId !== expectedAppId) throw new Error(`manifest appId must be ${expectedAppId}`);
  const localIds = new Set<string>();
  for (const { localId } of [...sent.types, ...sent.queries, ...sent.actions, ...sent.commands, ...(sent.events ?? [])]) {
    if (localIds.has(localId)) throw new Error(`localId ${localId} is declared more than once across Types, Queries, and Actions`);
    localIds.add(localId);
  }
  assertOneSearchLookup(sent.queries);
  // The schema accepted `value`, so it is an object; hash all of it, not only what this release read.
  const { manifestHash: _sentHash, ...sentBase } = value as Record<string, unknown>;
  if (sent.manifestHash !== capabilityHash(sentBase)) throw new Error("manifestHash does not match the manifest");

  const usableEventSchema = (entry: CapabilityEventManifest | CapabilitySubscriptionManifest) => {
    assertBoundedAppEventSchema(entry.dataSchema);
    if (entry.schemaHash !== capabilityHash({ dataSchema: entry.dataSchema }))
      throw new Error("Event schemaHash does not match its schema");
  };
  const subscriptionTypes = new Set<string>();
  for (const subscription of sent.subscribes ?? []) {
    if (subscriptionTypes.has(subscription.type)) throw new Error(`Duplicate subscription ${subscription.type}`);
    subscriptionTypes.add(subscription.type);
  }
  // Reading the usable entries again leaves out what depends on an entry left out here.
  const manifest = CapabilityManifestSchema.parse({
    ...sent,
    ...(sent.events ? { events: sent.events.filter((event) => passes(() => usableEventSchema(event))) } : {}),
    ...(sent.subscribes ? { subscribes: sent.subscribes.filter((subscription) => passes(() => usableEventSchema(subscription))) } : {}),
    queries: sent.queries.filter((query) => passes(() => assertUsableOperation(query))),
    actions: sent.actions.filter((action) => passes(() => assertUsableOperation(action))),
    commands: sent.commands.filter((command) => passes(() => assertUsableCommand(command))),
  });
  const queries = new Map(manifest.queries.map((query) => [query.localId, query]));
  return CapabilityManifestSchema.parse({
    ...manifest,
    types: manifest.types.map((type) => {
      const reader = type.reader === undefined ? undefined : queries.get(type.reader);
      if (
        !reader ||
        (reader.target === undefined &&
          reader.refs === undefined &&
          passes(() => assertCanonicalReaderInput(reader.inputSchema, `Resource type ${type.localId} reader input`)))
      )
        return type;
      const { reader: _unusable, ...withoutReader } = type;
      return withoutReader;
    }),
  });
};

const schemaSemantics = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(schemaSemantics);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "title" && key !== "description")
      .map(([key, entry]) => [key, schemaSemantics(entry)]),
  );
};

const sameSchema = (left: unknown, right: unknown): boolean =>
  JSON.stringify(stableJsonValue(schemaSemantics(left))) === JSON.stringify(stableJsonValue(schemaSemantics(right)));

const isSchemaObject = (value: unknown): value is JsonSchema => typeof value === "object" && value !== null && !Array.isArray(value);

// Input recursion visits schema nodes explicitly. Never strip annotation names from
// property maps or literal enum/const values when proving that old inputs survive.
const inputConstraints = (schema: unknown): unknown =>
  isSchemaObject(schema) ? Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "title" && key !== "description")) : schema;
const sameInputSchema = (left: unknown, right: unknown): boolean =>
  JSON.stringify(stableJsonValue(inputConstraints(left))) === JSON.stringify(stableJsonValue(inputConstraints(right)));

/** Only finite scalar tags: object/array equality and general schema exclusion are outside this proof. */
const discriminatorValues = (schema: unknown): unknown[] | undefined => {
  if (!isSchemaObject(schema)) return;
  const values = Object.hasOwn(schema, "const") ? [schema.const] : schema.enum;
  if (
    Array.isArray(values) &&
    values.length > 0 &&
    values.every(
      (value) =>
        value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)),
    )
  )
    return values;
};

const disjointObjectBranches = (left: unknown, right: unknown): boolean => {
  if (!isSchemaObject(left) || !isSchemaObject(right) || left.type !== "object" || right.type !== "object") return false;
  const leftProperties = left.properties;
  const rightProperties = right.properties;
  const leftRequired = left.required;
  const rightRequired = right.required;
  if (!isSchemaObject(leftProperties) || !isSchemaObject(rightProperties) || !Array.isArray(leftRequired) || !Array.isArray(rightRequired))
    return false;
  return leftRequired.some((name) => {
    if (typeof name !== "string" || !rightRequired.includes(name)) return false;
    const leftValues = discriminatorValues(leftProperties[name]);
    const rightValues = discriminatorValues(rightProperties[name]);
    return Boolean(leftValues && rightValues && leftValues.every((value) => !rightValues.includes(value)));
  });
};

const schemaEvolutionIssues = (previous: JsonSchema, next: JsonSchema, path: string, direction: "input" | "data"): string[] => {
  const schemasMatch = direction === "input" ? sameInputSchema : sameSchema;
  for (const keyword of ["oneOf", "anyOf"] as const) {
    const previousBranches = previous[keyword];
    const nextBranches = next[keyword];
    if (!Array.isArray(previousBranches) || !Array.isArray(nextBranches)) continue;
    const previousRest = { ...previous };
    const nextRest = { ...next };
    delete previousRest[keyword];
    delete nextRest[keyword];
    if (!schemasMatch(previousRest, nextRest)) return [`${path} changed`];
    if (direction === "input") {
      if (!previousBranches.every(isSchemaObject) || !nextBranches.every(isSchemaObject)) return [`${path} changed`];
      if (nextBranches.length < previousBranches.length) return [`${path} changed`];
      // anyOf is monotonic under branch additions. oneOf is not: a newly overlapping
      // branch rejects previously valid input, even when the branch count stays the same.
      if (
        keyword === "oneOf" &&
        !sameInputSchema(previousBranches, nextBranches) &&
        !nextBranches.every((branch, index) => nextBranches.slice(index + 1).every((other) => disjointObjectBranches(branch, other)))
      )
        return [`${path} oneOf branches are not provably disjoint`];
      return previousBranches.flatMap((branch, index) =>
        nextBranches.some((candidate) => schemaEvolutionIssues(branch, candidate, path, direction).length === 0)
          ? []
          : [`${path} ${keyword}[${index}] was removed or narrowed`],
      );
    }
    if (previousBranches.length !== nextBranches.length) return [`${path} changed`];
    return previousBranches.flatMap((branch, index) =>
      schemaEvolutionIssues(branch as JsonSchema, nextBranches[index] as JsonSchema, `${path} ${keyword}[${index}]`, direction),
    );
  }
  if (previous.type === "array" && next.type === "array") {
    const previousRest = { ...previous };
    const nextRest = { ...next };
    const previousItems = previousRest.items;
    const nextItems = nextRest.items;
    delete previousRest.items;
    delete nextRest.items;
    const issues = schemasMatch(previousRest, nextRest) ? [] : [`${path} constraints changed`];
    if (previousItems && nextItems) {
      issues.push(...schemaEvolutionIssues(previousItems as JsonSchema, nextItems as JsonSchema, `${path} items`, direction));
    } else if (!schemasMatch(previousItems, nextItems)) {
      issues.push(`${path} items changed`);
    }
    return issues;
  }
  if (previous.type !== "object" || next.type !== "object") {
    // A higher maximum still accepts every number the earlier one did; nothing else about the value may change with it.
    const raised =
      direction === "input" &&
      typeof previous.maximum === "number" &&
      typeof next.maximum === "number" &&
      next.maximum > previous.maximum &&
      schemasMatch({ ...previous, maximum: next.maximum }, next);
    return raised || schemasMatch(previous, next) ? [] : [`${path} changed`];
  }
  const issues: string[] = [];
  const previousRest = { ...previous };
  const nextRest = { ...next };
  delete previousRest.properties;
  delete previousRest.required;
  delete nextRest.properties;
  delete nextRest.required;
  if (!schemasMatch(previousRest, nextRest)) issues.push(`${path} constraints changed`);

  const previousProperties = (previous.properties ?? {}) as Record<string, JsonSchema>;
  const nextProperties = (next.properties ?? {}) as Record<string, JsonSchema>;
  if (direction === "input" && (previous.additionalProperties !== false || previous.patternProperties !== undefined)) {
    for (const name of Object.keys(nextProperties)) {
      if (!Object.hasOwn(previousProperties, name)) issues.push(`${path}.${name} may constrain previously allowed additional input`);
    }
  }
  for (const [name, schema] of Object.entries(previousProperties)) {
    const nextSchema = nextProperties[name];
    if (!nextSchema) issues.push(`${path}.${name} was removed`);
    else issues.push(...schemaEvolutionIssues(schema, nextSchema, `${path}.${name}`, direction));
  }

  const previousRequired = new Set(Array.isArray(previous.required) ? (previous.required as string[]) : []);
  const nextRequired = new Set(Array.isArray(next.required) ? (next.required as string[]) : []);
  const invalidRequired =
    direction === "input"
      ? [...nextRequired].filter((name) => !previousRequired.has(name))
      : [...previousRequired].filter((name) => !nextRequired.has(name));
  for (const name of invalidRequired) {
    issues.push(direction === "input" ? `${path}.${name} became required` : `${path}.${name} is no longer guaranteed in results`);
  }
  return issues;
};

/**
 * The schema with every local `$ref` written inline, so publishing a schema once under `$defs` is not a change.
 * A recursive reference stays a `$ref` and compares by its text.
 */
const inlineLocalRefs = (root: JsonSchema): JsonSchema => {
  const visit = (node: unknown, refs: ReadonlySet<string>): unknown => {
    if (Array.isArray(node)) return node.map((entry) => visit(entry, refs));
    if (!node || typeof node !== "object") return node;
    const value = node as JsonSchema;
    const target = typeof value.$ref === "string" && !refs.has(value.$ref) ? localSchemaRef(root, value.$ref) : undefined;
    if (target) {
      const { $ref, ...siblings } = value;
      return visit({ ...target, ...siblings }, new Set([...refs, $ref as string]));
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry, refs)]));
  };
  const { $defs: _definitions, ...schema } = visit(root, new Set()) as JsonSchema;
  return schema;
};

const manifestSchemaIssues = (previous: JsonSchema, next: JsonSchema, path: string, direction: "input" | "data"): string[] =>
  schemaEvolutionIssues(inlineLocalRefs(previous), inlineLocalRefs(next), path, direction);

const searchTokens = (operation: CapabilityQueryManifest): Set<string> =>
  new Set(operation.universalSearch?.tags.flatMap((tag) => [tag.tag, ...(tag.aliases ?? [])]) ?? []);

/** Returns breaking same-id changes; additions and optional object fields are additive. */
export const capabilityManifestEvolutionIssues = (previous: CapabilityManifest, next: CapabilityManifest): string[] => {
  const issues: string[] = [];
  if (previous.appId !== next.appId) issues.push(`appId changed from ${previous.appId} to ${next.appId}`);
  if (previous.protocolVersion !== next.protocolVersion) issues.push("protocolVersion changed");

  const nextTypes = new Map(next.types.map((type) => [type.localId, type]));
  for (const type of previous.types) {
    const current = nextTypes.get(type.localId);
    if (!current) issues.push(`Type ${type.localId} was removed`);
    else if (type.reader && current.reader !== type.reader) issues.push(`Type ${type.localId} reader changed`);
  }

  const nextCommands = new Map(next.commands.map((command) => [command.localId, command]));
  for (const command of previous.commands) {
    const current = nextCommands.get(command.localId);
    if (!current) issues.push(`Command ${command.localId} was removed`);
    else issues.push(...manifestSchemaIssues(command.inputSchema, current.inputSchema, `Command ${command.localId} input`, "input"));
  }
  const nextQueries = new Map(next.queries.map((operation) => [operation.localId, operation]));
  const nextActions = new Map(next.actions.map((operation) => [operation.localId, operation]));
  for (const operation of previous.queries) {
    const current = nextQueries.get(operation.localId);
    if (!current) {
      issues.push(
        nextActions.has(operation.localId) ? `Query ${operation.localId} changed kind` : `Query ${operation.localId} was removed`,
      );
      continue;
    }
    if (operation.openWorld !== current.openWorld) issues.push(`Query ${operation.localId} openWorld changed`);
    if ((current.revision ?? 1) < (operation.revision ?? 1)) issues.push(`Query ${operation.localId} revision went down`);
    const currentSearchTokens = searchTokens(current);
    for (const token of searchTokens(operation)) {
      if (!currentSearchTokens.has(token)) issues.push(`Query ${operation.localId} removed Universal Search token ${token}`);
    }
    issues.push(...manifestSchemaIssues(operation.inputSchema, current.inputSchema, `Query ${operation.localId} input`, "input"));
    if (operation.target !== current.target || !sameSchema(operation.refs ?? {}, current.refs ?? {}))
      issues.push(`Query ${operation.localId} changed its target contract`);
    issues.push(...manifestSchemaIssues(operation.dataSchema, current.dataSchema, `Query ${operation.localId} data`, "data"));
  }
  for (const operation of previous.actions) {
    const current = nextActions.get(operation.localId);
    if (!current) {
      issues.push(
        nextQueries.has(operation.localId) ? `Action ${operation.localId} changed kind` : `Action ${operation.localId} was removed`,
      );
      continue;
    }
    if (operation.openWorld !== current.openWorld) issues.push(`Action ${operation.localId} openWorld changed`);
    if ((current.revision ?? 1) < (operation.revision ?? 1)) issues.push(`Action ${operation.localId} revision went down`);
    if (operation.destructive !== current.destructive) issues.push(`Action ${operation.localId} destructive changed`);
    if (operation.idempotency !== current.idempotency) issues.push(`Action ${operation.localId} idempotency changed`);
    if (operation.review && !current.review) issues.push(`Action ${operation.localId} review was removed`);
    issues.push(...manifestSchemaIssues(operation.inputSchema, current.inputSchema, `Action ${operation.localId} input`, "input"));
    if (operation.target !== current.target || !sameSchema(operation.refs ?? {}, current.refs ?? {}))
      issues.push(`Action ${operation.localId} changed its target contract`);
    if (operation.unattended !== current.unattended) issues.push(`Action ${operation.localId} changed unattended availability`);
    if (operation.code !== current.code) issues.push(`Action ${operation.localId} changed Code availability`);
    issues.push(...manifestSchemaIssues(operation.dataSchema, current.dataSchema, `Action ${operation.localId} data`, "data"));
  }
  return issues;
};

const resultRefs = (result: unknown): Array<{ type: string; id: string }> => {
  if (typeof result !== "object" || result === null) return [];
  const value = result as { refs?: unknown; data?: unknown };
  const refs = Array.isArray(value.refs) ? value.refs : [];
  const resources = UniversalSearchDataSchema.safeParse(value.data);
  if (!resources.success) return refs as Array<{ type: string; id: string }>;
  return [...(refs as Array<{ type: string; id: string }>), ...resources.data.map((entry) => entry.ref)] as Array<{
    type: string;
    id: string;
  }>;
};

const compiledReviewContext = (compiled: CompiledCapabilities, localId: string) => ({
  appId: compiled.appId,
  appPrefixes: compiled.appPrefixes,
  inputSchema: compiled.actions.get(localId)?.manifest.inputSchema,
  policy: capabilityActionPolicy(compiled.manifest, localId),
  approval: compiled.actions.get(localId)?.manifest.approval,
  queries: compiled.manifest.queries,
  validateQueryInput: (query: CapabilityQueryManifest, input: Record<string, unknown>) =>
    compiled.queries.get(query.localId)?.definition.input.safeParse(input).success === true,
  ...(compiled.presentation ? { locales: [compiled.presentation.baseLocale, ...Object.keys(compiled.presentation.translations)] } : {}),
});

export const validateCapabilityResult = (
  compiled: CompiledCapabilities,
  operation: CompiledCapabilityQuery | CompiledCapabilityAction,
  result: unknown,
  onInvalidResult?: (error: unknown) => void,
): Result<unknown, ServiceError> => {
  const parsed = operation.resultSchema.safeParse(result);
  const field = (value: unknown, key: string): unknown =>
    value !== null && typeof value === "object" ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  const receipt = field(result, "receipt");
  const links = field(result, "links");
  const receiptIssues =
    receipt === undefined
      ? []
      : "idempotency" in operation.manifest
        ? capabilityActionReceiptIssues(receipt, links)
        : ["Queries cannot return a receipt"];
  const nestedReceipt = field(field(result, "data"), "receipt");
  if (!("idempotency" in operation.manifest) && nestedReceipt !== undefined && capabilityQueryChecksActionOutcome(operation.manifest))
    receiptIssues.push(...capabilityActionReceiptIssues(nestedReceipt, links));
  const paginationIssues: string[] = [];
  if (!("idempotency" in operation.manifest)) {
    const properties = field(operation.manifest.dataSchema, "properties");
    const data = field(result, "data");
    const stringSchema = (schema: unknown): boolean => {
      const type = field(schema, "type");
      if (type === "string" || (Array.isArray(type) && type.includes("string"))) return true;
      const anyOf = field(schema, "anyOf");
      return Array.isArray(anyOf) && anyOf.some(stringSchema);
    };
    const cursorKey = ["next", "nextCursor"].find((key) => stringSchema(field(properties, key)));
    const inputCursor = field(field(operation.manifest.inputSchema, "properties"), "cursor");
    if (cursorKey || stringSchema(inputCursor)) {
      const next = cursorKey ? field(data, cursorKey) : undefined;
      const page = field(result, "page");
      if (page === undefined) paginationIssues.push("Paginated queries must return page");
      if (
        (typeof next === "string" && (field(page, "hasMore") !== true || field(page, "nextCursor") !== next)) ||
        (next === null && field(page, "hasMore") !== false)
      )
        paginationIssues.push("Paginated queries must return page matching their continuation cursor");
    }
  }
  if (!parsed.success || receiptIssues.length > 0 || paginationIssues.length > 0) {
    try {
      onInvalidResult?.(
        new Error(
          `Capability ${operation.manifest.localId} returned data outside its registered schema: ${JSON.stringify(
            parsed.success
              ? [...receiptIssues, ...paginationIssues]
              : parsed.error.issues.map(({ code, path, message }) => ({ code, path, message })),
          )}`,
        ),
      );
    } catch {
      // Observability must not change the public failure contract.
    }
    return {
      ok: false,
      error: {
        code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
        message: "Capability returned an invalid result",
        status: 500,
      },
    };
  }
  for (const ref of resultRefs(parsed.data)) {
    if (ref.type.startsWith(`${compiled.manifest.appId}.`) && !compiled.typeIds.has(ref.type)) {
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
          message: `Capability returned undeclared resource type ${ref.type}`,
          status: 500,
        },
      };
    }
  }
  if (compiled.manifest.discussions?.containers === operation.manifest.localId) {
    const issues = discussionContainersPageIssues(parsed.data);
    if (issues.length > 0) {
      try {
        onInvalidResult?.(
          new Error(`Capability ${operation.manifest.localId} returned a discussion containers page: ${issues.join("; ")}`),
        );
      } catch {
        // Observability must not change the public failure contract.
      }
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
          message: "Discussion containers must return a page that matches data.next",
          status: 500,
        },
      };
    }
  }
  if ("universalSearch" in operation.manifest && operation.manifest.universalSearch) {
    const resources = UniversalSearchDataSchema.safeParse((parsed.data as { data?: unknown }).data);
    if (!resources.success || resources.data.some((resource) => !resource.links.some((link) => link.rel === "open"))) {
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
          message: "Universal Search results must include an open link",
          status: 500,
        },
      };
    }
  }
  return { ok: true, data: parsed.data };
};

const cancelledInvocation = (locale: string) => ({
  ok: false as const,
  error: {
    code: CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled,
    message: capabilityMessages(locale).requestCancelled,
    status: 499 as const,
  },
});

const isAppCapabilityContext = (
  context: CapabilityExecutionContext | CapabilityAppExecutionContext,
): context is CapabilityAppExecutionContext => context.actor.kind === "app";

const callContext = (appId: string, operation: CapabilityQueryManifest | CapabilityActionManifest, params: CapabilityInvocationBody) => {
  try {
    const call = normalizeCapabilityCall(appId, operation, { input: params.input, target: params.target, refs: params.refs });
    return { ok: true as const, target: call.target ?? undefined, refs: call.refs };
  } catch (error) {
    return {
      ok: false as const,
      error: {
        code: "VALIDATION_FAILED",
        message: error instanceof Error ? error.message : "Invalid capability target",
        status: 400 as const,
      },
    };
  }
};

export const invokeCompiledCapability = async (params: {
  compiled: CompiledCapabilities;
  kind: "query" | "action";
  localId: string;
  target?: CapabilityInvocationBody["target"];
  refs?: CapabilityInvocationBody["refs"];
  input: unknown;
  expectedSchemaHash: string | null;
  context: CapabilityExecutionContext | CapabilityAppExecutionContext;
  onUnexpectedError?: (error: unknown) => void;
}): Promise<CapabilityInvocationResult<unknown>> => {
  if (!hasCredentialScope(params.context.authority, params.compiled.appId, params.kind === "query" ? "read" : "write", "admin"))
    return { ok: false, error: { code: "FORBIDDEN", message: "Insufficient credential scope", status: 403 } };
  const operation = params.kind === "query" ? params.compiled.queries.get(params.localId) : params.compiled.actions.get(params.localId);
  if (!operation) {
    return {
      ok: false,
      error: {
        code: CAPABILITY_FRAMEWORK_ERROR_CODES.capabilityNotFound,
        message: `Capability ${params.kind} not found`,
        status: 404,
      },
    };
  }
  if (!isAppCapabilityContext(params.context) && "appOnly" in operation.definition && operation.definition.appOnly !== undefined)
    return { ok: false, error: { code: "FORBIDDEN", message: "App authority required", status: 403 } };
  if (
    "unattended" in operation.manifest &&
    operation.manifest.unattended === false &&
    params.context.actor.kind !== "app" &&
    (params.context.actor.delegation?.credentialKind === "mandate" || params.context.actor.delegation?.workloadType)
  )
    return { ok: false, error: { code: "FORBIDDEN", message: "This Action cannot execute unattended", status: 403 } };
  if (params.expectedSchemaHash !== operation.manifest.schemaHash) {
    return {
      ok: false,
      error: {
        code: "SCHEMA_MISMATCH",
        message: "Capability schema changed; refresh the live catalog and retry",
        status: 409,
        details: { expected: operation.manifest.schemaHash },
      },
    };
  }
  const coordinates = callContext(params.compiled.manifest.appId, operation.manifest, params);
  if (!coordinates.ok) return coordinates;
  let context: CapabilityExecutionContext | CapabilityAppExecutionContext = {
    ...params.context,
    target: coordinates.target,
    refs: coordinates.refs,
    via: capabilityVia(params.context.origin),
  };
  if (params.kind === "action") {
    const action = operation as CompiledCapabilityAction;
    if (action.manifest.idempotency === "required" && !params.context.idempotencyKey) {
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyRequired,
          message: "This action requires an Idempotency-Key",
          status: 400,
        },
      };
    }
    if (action.manifest.idempotency === "none" && params.context.idempotencyKey) {
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyNotAllowed,
          message: "This Action does not support idempotent retries; omit Idempotency-Key",
          status: 400,
        },
      };
    }
  } else if (params.context.idempotencyKey) {
    return {
      ok: false,
      error: {
        code: CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyNotAllowed,
        message: "Idempotency-Key is only valid for Actions that require it",
        status: 400,
      },
    };
  }
  if (params.context.idempotencyKey) {
    const idempotencyKey = CapabilityIdempotencyKeySchema.safeParse(params.context.idempotencyKey);
    if (!idempotencyKey.success) {
      return {
        ok: false,
        error: {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed,
          message: "Idempotency-Key is invalid",
          status: 400,
          details: { issues: idempotencyKey.error.issues },
        },
      };
    }
    if (!isAppCapabilityContext(context)) context = { ...context, idempotencyKey: idempotencyKey.data };
  }
  const input = operation.definition.input.safeParse(params.input);
  if (!input.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_FAILED",
        message: "Capability input is invalid",
        status: 400,
        details: { issues: input.error.issues },
      },
    };
  }
  if ("universalSearch" in operation.manifest && operation.manifest.universalSearch) {
    const search = UniversalSearchInputSchema.parse(input.data);
    // Only a Query that declares lookups receives known references, and only references of its own app.
    if (
      search.refs &&
      (!operation.manifest.universalSearch.lookup || search.refs.some((ref) => !ref.type.startsWith(`${params.compiled.manifest.appId}.`)))
    )
      return { ok: false, error: { code: "VALIDATION_FAILED", message: "Unsupported search lookup", status: 400 } };
    if (
      search.scope &&
      !(operation.manifest.universalSearch.scopeTypes ?? []).some(
        (type) => qualifiedId(params.compiled.manifest.appId, type) === search.scope!.type,
      )
    )
      return { ok: false, error: { code: "VALIDATION_FAILED", message: "Unsupported search scope", status: 400 } };
  }
  // Preparation can finish after the forwarding request was cancelled. Never
  // cross into application code for the first time with an aborted invocation.
  if (context.signal.aborted) return cancelledInvocation(context.locale);
  try {
    if (
      context.actor.kind === "service_account" &&
      context.actor.serviceAccount.kind === "code" &&
      context.actor.delegation?.workloadType === "code.version"
    ) {
      for (const ref of [context.target, ...Object.values(context.refs ?? {})]) {
        if (!ref) continue;
        const localType = ref.type.slice(params.compiled.manifest.appId.length + 1);
        const type = params.compiled.manifest.types.find((type) => type.localId === localType);
        const reader = type?.reader && params.compiled.queries.get(type.reader);
        if (!reader || !reader.definition.codeResourceTitle) continue;
        const title = await sql.begin(async (tx) => {
          await tx`SET TRANSACTION READ ONLY`;
          return z
            .string()
            .min(1)
            .max(500)
            .nullable()
            .parse(await reader.definition.codeResourceTitle!(tx, ref.id));
        });
        if (title === null)
          return {
            ok: false,
            error: { code: "CODE_TARGET_DELETED", message: capabilityMessages(context.locale).codeTargetDeleted, status: 404 },
          };
      }
    }
    if (context.signal.aborted) return cancelledInvocation(context.locale);
    let invoked: CapabilityInvocationResult<unknown>;
    if (isAppCapabilityContext(context)) {
      const definition = operation.definition;
      if (definition.app?.callers && !definition.app.callers.includes(context.actor.appId)) {
        return { ok: false, error: { code: "FORBIDDEN", message: "App caller is not allowed", status: 403 } };
      } else if (definition.app && context.actor.keyId) {
        invoked = await definition.app.run(input.data, context);
      } else if (params.kind === "query" && "appOnly" in definition && definition.appOnly === true) {
        invoked = await definition.run(input.data, context);
      } else {
        return { ok: false, error: { code: "FORBIDDEN", message: "App caller is not allowed", status: 403 } };
      }
    } else {
      if (operation.definition.appOnly || operation.definition.app?.callers)
        return { ok: false, error: { code: "FORBIDDEN", message: "App authority required", status: 403 } };
      if (params.kind === "action" && context.actor.delegation?.workloadType === "code.version") {
        // Version consent never widens a call that the owning app requires a person to confirm.
        const policy = capabilityActionPolicy(params.compiled.manifest, params.localId);
        if (
          !policy ||
          !("silent" in policy) ||
          policy.routines === false ||
          ("unattended" in operation.manifest && operation.manifest.unattended === false)
        )
          return { ok: false, error: { code: "CODE_UNATTENDED_FORBIDDEN", message: "This Action cannot execute unattended", status: 403 } };
        const reviewed = await reviewCompiledCapability({
          ...params,
          context: { ...context, idempotencyKey: undefined },
        });
        if (!reviewed.ok) return reviewed;
        if (!("sentence" in reviewed.data) || reviewed.data.ask !== undefined)
          return { ok: false, error: { code: "CODE_UNATTENDED_FORBIDDEN", message: "This call requires confirmation", status: 403 } };
        if (context.signal.aborted) return cancelledInvocation(context.locale);
      }
      invoked = await operation.definition.run(input.data, context);
    }
    if (!invoked.ok) {
      return normalizeProviderError(invoked.error, "Capability returned an invalid error", params.onUnexpectedError);
    }
    const stream = invoked.data.stream;
    if (
      stream &&
      (Buffer.byteLength(stream.id) > 2048 ||
        !operation.definition.stream ||
        stream.direction !== operation.definition.stream.direction ||
        stream.size > operation.definition.stream.maxBytes ||
        Date.parse(stream.expiresAt) <= Date.now() ||
        Date.parse(stream.expiresAt) > Date.now() + 86_400_000)
    )
      return invalidProviderError("Stream is outside its declared policy or 24 hour lifetime");
    const validated = validateCapabilityResult(params.compiled, operation, invoked.data, params.onUnexpectedError);
    if (!validated.ok) return { ok: false, error: validated.error };
    const data = validated.data as CapabilityResult<unknown>;
    // Only a dashboard tile reads what the tile says; a Core that names no tile size may not know the field.
    if ("widget" in context && context.widget) return { ok: true, data };
    const { widget: _widget, ...rest } = data;
    return { ok: true, data: rest };
  } catch (error) {
    if (isServiceError(error)) return normalizeProviderError(error, "Capability threw an invalid service error", params.onUnexpectedError);
    try {
      params.onUnexpectedError?.(error);
    } catch {
      // Observability must not change the public failure contract.
    }
    return {
      ok: false,
      error: {
        code: "INTERNAL",
        message: "Capability execution failed",
        status: 500,
      },
    };
  }
};

export const reviewCompiledCapability = async (params: {
  compiled: CompiledCapabilities;
  localId: string;
  target?: CapabilityInvocationBody["target"];
  refs?: CapabilityInvocationBody["refs"];
  input: unknown;
  expectedSchemaHash: string | null;
  context: CapabilityExecutionContext;
  onUnexpectedError?: (error: unknown) => void;
}): Promise<CapabilityActionReviewResult> => {
  if (params.context.idempotencyKey) {
    return {
      ok: false,
      error: {
        code: CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyNotAllowed,
        message: "Idempotency-Key is not valid for an Action review",
        status: 400,
      },
    };
  }
  const operation = params.compiled.actions.get(params.localId);
  if (!operation || !operation.definition.review) {
    return {
      ok: false,
      error: {
        code: CAPABILITY_FRAMEWORK_ERROR_CODES.capabilityNotFound,
        message: "Capability action review not found",
        status: 404,
      },
    };
  }
  if (params.expectedSchemaHash !== operation.manifest.schemaHash) {
    return {
      ok: false,
      error: {
        code: "SCHEMA_MISMATCH",
        message: "Capability schema changed; refresh the live catalog and retry",
        status: 409,
        details: { expected: operation.manifest.schemaHash },
      },
    };
  }
  const coordinates = callContext(params.compiled.manifest.appId, operation.manifest, params);
  if (!coordinates.ok) return coordinates;
  const input = operation.definition.input.safeParse(params.input);
  if (!input.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_FAILED",
        message: "Capability input is invalid",
        status: 400,
        details: { issues: input.error.issues },
      },
    };
  }
  if (params.context.signal.aborted) return cancelledInvocation(params.context.locale);
  try {
    const reviewed = await operation.definition.review(input.data, {
      ...params.context,
      target: coordinates.target,
      refs: coordinates.refs,
      via: capabilityVia(params.context.origin),
    });
    if (!reviewed.ok) {
      return normalizeProviderError(reviewed.error, "Capability review returned an invalid error", params.onUnexpectedError);
    }
    const issues = capabilityActionReviewIssues(reviewed.data, compiledReviewContext(params.compiled, params.localId));
    if (issues.length > 0) {
      try {
        params.onUnexpectedError?.(
          new Error(`Capability ${operation.manifest.localId} review returned an invalid result: ${issues.join("; ")}`),
        );
      } catch {
        /* Observability must not change the public failure contract. */
      }
    }
    return issues.length === 0
      ? { ok: true, data: reviewed.data }
      : {
          ok: false,
          error: {
            code: CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse,
            message: "Capability review returned an invalid result",
            status: 500,
          },
        };
  } catch (error) {
    if (isServiceError(error))
      return normalizeProviderError(error, "Capability review threw an invalid service error", params.onUnexpectedError);
    try {
      params.onUnexpectedError?.(error);
    } catch {
      // Observability must not change the public failure contract.
    }
    return {
      ok: false,
      error: {
        code: "INTERNAL",
        message: "Capability review failed",
        status: 500,
      },
    };
  }
};
