import { createHash } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { type CatalogSubscription, projectAppEventCatalog, readCatalogSubscriptions } from "../_internal/app-event-catalog";
import { isOwnAppPath } from "../_internal/app-path";
import { readBoundedJson } from "../_internal/bounded-json";
import {
  isPersonVisibleCapabilityAction,
  isPersonVisibleCapabilityQuery,
  resolveCapabilityActionWording,
  resolveCapabilityManifestPresentation,
  resolveCapabilityOperationTitle,
} from "../_internal/capabilities";
import {
  capabilityActionReceiptIssues,
  capabilityActionReviewIssues,
  capabilityQueryChecksActionOutcome,
} from "../_internal/capability-reviews";
import { capabilityTimeoutMs, createCapabilityDeadline, withCapabilityRequestTimeout } from "../_internal/capability-timeout";
import { getApp, getCapability, listApps } from "../_internal/registry";
import type { AgentDecision } from "../ai/agents/rules";
import { bindView } from "../blocks/bind";
import { withoutForeignResultReferenceTitles } from "../blocks/references";
import { validateBlocks } from "../blocks/validate";
import { retainedResultForViewLevel } from "../blocks/view-level";
import { capabilityCallDigest, capabilityInvocationBody, normalizeCapabilityCall } from "../capabilities/calls";
import { resolveCommandLink } from "../capabilities/command-link";
import {
  type CapabilityClaimScope,
  type CapabilityExecutionStatus,
  capabilityIdempotencyKeyHash,
  capabilityRequestHash,
  capabilityValueMeta,
  claimCapabilityIdempotency,
  completeCapabilityClaim,
  markCapabilityClaimUncertain,
  recordCapabilityExecution,
  releaseCapabilityClaim,
  resolveCapabilityClaim,
} from "../capabilities/executions";
import {
  type CodeBridgeAuthority,
  type CodeBridgeHost,
  CodeBridgeRefusal,
  codeBridgeDispatchRefusalKind,
  codeBridgeLocalRefusalKind,
} from "../code/bridge-contract";
import { type CodeDatabaseRequest, CodeDatabaseRequestSchema } from "../code/database-contract";
import { CodeFileRefSchema, codeFileBinding, hasFileInput } from "../code/file-ref";
import type { CodeRunTokenClaims } from "../code/run-token";
import { type CodeRunTokenVerifyOptions, verifyCodeRunToken } from "../code/run-token";
import { RUNNER_PATHS, RunnerCallRequestSchema } from "../code/runner-protocol";
import {
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_CATALOG_BYTES,
  CAPABILITY_MAX_REQUEST_BYTES,
  CAPABILITY_MAX_RESULT_BYTES,
  CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
  CAPABILITY_ORIGIN_HEADER,
  CAPABILITY_PROTOCOL_VERSION,
  CAPABILITY_WIDGET_SIZE_HEADER,
  CapabilityActionReviewDataSchema,
  type CapabilityCatalog,
  CapabilityCatalogSchema,
  CapabilityErrorSchema,
  type CapabilityExecutionContext,
  CapabilityIdempotencyKeySchema,
  type CapabilityInvocationBody,
  CapabilityInvocationBodySchema,
  type CapabilityOrigin,
  CapabilityPageSchema,
  type CloudResourceRef,
  capabilityActionPolicy,
  capabilityResultJsonSchema,
  NormalizedCapabilityCallSchema,
  type ResourcePrincipal,
  ResourceReadableInputSchema,
} from "../contracts/capabilities";
import { CapabilityStreamSchema } from "../contracts/capability-streams";
import { CAPABILITY_VIEW_LEVEL, CAPABILITY_VIEW_LEVEL_HEADER, capabilityViewLevel } from "../contracts/capability-view-level";
import { type CodeHttpRequest, CodeHttpRequestSchema } from "../contracts/code-secrets";
import { CommandLinkSchema, CommandRequestSchema } from "../contracts/commands";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import { REQUEST_ID_HEADER, REQUEST_ID_ISSUED_HEADER, withoutAccountMark } from "../runtime/request-id";
import { isRunningRequestId } from "../runtime/request-sql";
import { actorCredentialScopeCeiling, credentialScopeCeiling, hasCredentialScope, signInLimitAllows } from "../server/credential-scope";
import { getLocale, LOCALE_HEADER, preferredLocale } from "../server/locale";
import {
  type AuthContext,
  auth,
  jsonResponse,
  type RequestAuthority,
  rejectReservedWorkloadCredential,
  requiresAuth,
  type SignInLimit,
  v,
} from "../server/middleware";
import { AppAccessDeniedError, appAccessDeniedBody } from "../server/middleware/app-access";
import { oauthScopeByOperation } from "../server/middleware/auth";
import { noTransform } from "../server/middleware/no-transform";
import { ratelimit } from "../server/ratelimit";
import { REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout } from "../server/request-timeout";
import { AppAccessUnavailableError, AppUpdateRequiredError, appAccessAuthority, canUseApp } from "../services/app-access";
import { bootstrapRateLimit } from "../services/app-bootstrap";
import { discoverableApps } from "../services/app-discovery";
import { authorityFromParentInvocation, invocationAuthorityFromRequest, withSignInLimit } from "../services/identity/invocation-authority";
import { refusedAsUnknownForm } from "../services/identity/invocation-forms";
import { invocationAuthorityFromMandate } from "../services/identity/invocation-mandate";
import { capabilityInvocationOperation } from "../services/identity/invocation-operations";
import type { CloudInvocationClaims } from "../services/identity/invocation-token";
import { normalizeInvocationRequestId, signAppCapabilityInvocation, signAppQueryInvocation } from "../services/identity/invocation-token";
import { issueInvocationToken as signInvocationToken } from "../services/identity/issue-invocation";
import { withActiveIdentitySigner } from "../services/identity/key-ring";
import {
  NESTED_INVOCATION_SETUP_BUDGET_MS,
  type NestedInvocationLease,
  nestedInvocationLeases,
  nestedLeaseTurnMatches,
  nestedSourceDeadline,
} from "../services/identity/nested-invocation";
import { withoutOwnAccountsOfPeople } from "../services/identity/resource-readers";
import type { AuthenticatedWorkload } from "../services/identity/workload-auth";
import { logger } from "../services/logging";
import { withMandateIssueAuthority } from "../services/mandates";
import { serviceAccounts } from "../services/service-accounts";
import * as settings from "../services/settings";
import { resolveAppPresentation } from "../shared/app-presentation";
import { capabilityMessages } from "../shared/capability-messages";
import { authenticateSignedAppRequest } from "./authenticate-app-request";
import {
  CapabilityStreamReferenceLimitError,
  dispatchCapabilityStream,
  inspectCodeStream,
  rebindCodeWriteStream,
  rebindWriteStream,
  sealCapabilityStream,
} from "./capability-streams";
import { acceptLegacyPresentation, LEGACY_PRESENTATION_REMOVED_IN } from "./legacy-presentation";
import { createViewFormRoutes } from "./view-forms";

// Approved reader-check budget, shared across targets for each calling application.
export const APP_QUERY_REQUESTS_PER_MINUTE = 1_501;
const appQueryLimit = ratelimit({ id: "app-queries", limit: APP_QUERY_REQUESTS_PER_MINUTE, windowSecs: 60 });
const log = logger("capabilities");
const legacyPresentationWarnings = new Set<string>();
const DEFAULT_CATALOG_LIMIT = 10;
const MAX_CATALOG_LIMIT = 25;
const MAX_SCHEMA_VALIDATORS = 512;

const schemaValidators = new Map<string, z.ZodType | null>();

const schemaValidator = (key: string, schema: Record<string, unknown>): z.ZodType | null => {
  if (schemaValidators.has(key)) return schemaValidators.get(key) ?? null;
  let validator: z.ZodType | null = null;
  try {
    validator = z.fromJSONSchema(schema);
  } catch {
    // A live manifest with an unsupported schema is unusable, but must not
    // crash the dispatcher serving unrelated applications.
  }
  if (schemaValidators.size >= MAX_SCHEMA_VALIDATORS) {
    const oldest = schemaValidators.keys().next().value;
    if (oldest) schemaValidators.delete(oldest);
  }
  schemaValidators.set(key, validator);
  return validator;
};

const CapabilityInvocationRequestSchema = CapabilityInvocationBodySchema;
const CapabilityCatalogQuerySchema = z
  .object({
    cursor: z.string().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_CATALOG_LIMIT).default(DEFAULT_CATALOG_LIMIT),
  })
  .strict();
export type CapabilityRouteDependencies = {
  listApps?: () => Promise<AppRegistryEntry[]>;
  eventSubscriptions?: () => Promise<CatalogSubscription[]>;
  getApp?: (appId: string) => Promise<AppRegistryEntry | null>;
  getCapability?: (appId: string) => Promise<CapabilityRegistryEntry | null>;
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  authenticate?: MiddlewareHandler<AuthContext>;
  signInvocation?: typeof signInvocationToken;
  withActiveSigner?: typeof withActiveIdentitySigner;
  withMandateIssueAuthority?: typeof withMandateIssueAuthority;
  queryTimeoutMs?: number;
  actionTimeoutMs?: number;
  checkAppCapabilityRate?: (appId: string) => Promise<{ limited: boolean; resetIn: number }>;
  checkAppQueryRate?: (appId: string) => Promise<{ limited: boolean }>;
  reviewTimeoutMs?: number;
  appUrl?: () => Promise<string>;
};

export type CapabilityDispatchDependencies = Pick<
  CapabilityRouteDependencies,
  | "checkAppCapabilityRate"
  | "checkAppQueryRate"
  | "getApp"
  | "getCapability"
  | "fetch"
  | "queryTimeoutMs"
  | "actionTimeoutMs"
  | "reviewTimeoutMs"
  | "signInvocation"
  | "withActiveSigner"
  | "withMandateIssueAuthority"
>;

export type MandatedCapabilityAuthority = {
  mandateId: string;
  mandateRevision: number;
  ownerAppId: string;
  /** Internal proof from a completed approval flow. Public broker input cannot set this. */
  actionApproval?: "approved";
  /** Core only: the limit of the sign-in from which the order came. Public broker input cannot set it. */
  signInLimit?: SignInLimit;
};

export const loadCapabilityCatalogPage = async (
  query: { cursor?: string; limit: number },
  dependencies: Pick<CapabilityRouteDependencies, "listApps" | "getCapability" | "eventSubscriptions"> = {},
  locale?: string,
  authority: RequestAuthority | null = null,
): Promise<CapabilityCatalog> => {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_CATALOG_LIMIT) {
    throw new RangeError(`Capability catalog limit must be between 1 and ${MAX_CATALOG_LIMIT}`);
  }
  const registry = dependencies.listApps ?? listApps;
  const capabilityLookup = dependencies.getCapability ?? getCapability;
  const entries = await discoverableApps(authority, await registry());
  const liveApps = entries
    .filter((entry) => entry.capabilities?.protocolVersion === CAPABILITY_PROTOCOL_VERSION)
    .sort((left, right) => left.id.localeCompare(right.id));
  const resolved = new Map<string, CapabilityRegistryEntry | null>();
  const lookup = async (appId: string) => {
    if (!resolved.has(appId)) resolved.set(appId, await capabilityLookup(appId));
    return resolved.get(appId) ?? null;
  };
  let subscriptions: CatalogSubscription[] | undefined;
  const loadSubscribers = async () => {
    if (!subscriptions) {
      const visibleApps = new Set(liveApps.map((entry) => entry.id));
      subscriptions = (await (dependencies.eventSubscriptions ?? readCatalogSubscriptions)()).filter((subscription) =>
        visibleApps.has(subscription.appId),
      );
    }
    return subscriptions;
  };
  const start = query.cursor ? liveApps.findIndex((entry) => entry.id > query.cursor!) : 0;
  const offset = start < 0 ? liveApps.length : start;
  const apps: CapabilityCatalog["apps"] = [];
  let bytes = 0;
  let lastScannedAppId: string | undefined;
  const envelopeBytes = new TextEncoder().encode(
    JSON.stringify({
      protocolVersion: CAPABILITY_PROTOCOL_VERSION,
      apps: [],
      page: { hasMore: true, nextCursor: "x".repeat(80) },
    }),
  ).byteLength;
  for (const entry of liveApps.slice(offset)) {
    if (apps.length === query.limit) break;
    const capability = await lookup(entry.id);
    if (!capability || capability.manifest.manifestHash !== entry.capabilities?.manifestHash) {
      lastScannedAppId = entry.id;
      continue;
    }
    const presentedEntry = locale ? resolveAppPresentation(entry, locale) : entry;
    const manifest = locale
      ? resolveCapabilityManifestPresentation(capability.manifest, capability.presentation, locale)
      : capability.manifest;
    const projected = {
      appId: capability.appId,
      appName: presentedEntry.name,
      appIcon: capability.appIcon,
      appDescription: presentedEntry.description,
      manifest: {
        ...manifest,
        queries: manifest.queries.filter(isPersonVisibleCapabilityQuery),
        actions: manifest.actions.filter(isPersonVisibleCapabilityAction),
      },
      ...(manifest.events ? { events: projectAppEventCatalog(manifest, manifest.events.length ? await loadSubscribers() : []) } : {}),
    };
    const projectedBytes = new TextEncoder().encode(JSON.stringify(projected)).byteLength;
    const separatingCommas = apps.length;
    if (envelopeBytes + bytes + separatingCommas + projectedBytes > CAPABILITY_MAX_CATALOG_BYTES) {
      if (!apps.length) throw new RangeError("An app's event catalog exceeds the catalog response byte limit");
      break;
    }
    apps.push(projected);
    bytes += projectedBytes;
    lastScannedAppId = entry.id;
  }
  const hasMore = lastScannedAppId !== undefined && liveApps.some((entry) => entry.id > lastScannedAppId);
  const page: CapabilityCatalog["page"] =
    hasMore && lastScannedAppId ? { hasMore: true, nextCursor: lastScannedAppId } : { hasMore: false };
  return {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    apps,
    page,
  };
};

const errorResponse = (code: string, message: string, status: number, details?: Record<string, unknown>) => ({
  body: { code, message, ...(details ? { details } : {}) },
  status,
});

const capabilityJsonResponse = (body: unknown, status: number): Response => {
  const limited =
    status === 429 ? z.object({ details: z.object({ retryAfter: z.number().int().positive().safe() }) }).safeParse(body) : null;
  return Response.json(body, {
    status,
    headers: {
      "content-type": "application/json",
      ...(limited?.success ? { "retry-after": String(limited.data.details.retryAfter) } : {}),
      ...(status === 503 && bodyErrorCode(body) === "app_access_unavailable" ? { "retry-after": "1" } : {}),
    },
  });
};

export type CapabilityDispatchParams = {
  /** Set only by the verified runner bridge. Generic mandate brokers cannot invoke Code versions. */
  codeRun?: true;
  /**
   * Core-only: what the rules of the agent say about exactly this call. Without it nothing is signed under the mandate of an
   * agent, so the general ways for applications cannot use one. Never taken from a request.
   */
  agentDecision?: AgentDecision;
  /** Which run of the mandate's workload this call belongs to, stated by the workload's own app or the verified runner bridge. */
  workloadRun?: string;
  /** Verified runner attempt; signed only for direct Code calls. */
  workloadGeneration?: number;
  /** Trusted Core continuation binding; never read from client headers. */
  continuation?: string;
  request: Request;
  kind: "queries" | "actions";
  review?: boolean;
  appId: string;
  capabilityId: string;
  target?: CapabilityInvocationBody["target"];
  refs?: CapabilityInvocationBody["refs"];
  input: unknown;
  locale?: string;
  /** Cloud surface this invocation came from; recorded on the execution row. */
  origin: CapabilityOrigin;
  /** Core-owned tile metadata; never taken from caller headers. */
  widget?: CapabilityExecutionContext["widget"];
  /** Core-only: the view level of a surface Core draws itself under another origin, such as the search preview. */
  viewLevel?: number;
  authority?: RequestAuthority;
  /** Core-only verified parent; never constructed from app JSON. */
  parentInvocation?: CloudInvocationClaims;
  /** Core-only turn coordinates used to recheck allowed tools at a child exchange. */
  assistantTurn?: { conversationId: string; turnId: string };
  /** Core-only place binding after the Assistant refreshed the owner, consent and provider. Never populated from client input. */
  assistantPlace?: CloudResourceRef;
  /** Core-only absolute child deadline; cannot be extended by the application. */
  deadline?: number;
  /** Core-only authenticated workload. Never populated from request JSON. */
  workload?: AuthenticatedWorkload;
  /** Verified Ed25519 app identity, separate from person and legacy workload authority. */
  appCaller?: { appId: string; keyId: string };
  mandate?: MandatedCapabilityAuthority;
  callingAppId?: string;
  /** Internal observation only: called immediately before attempting the app request. */
  onUpstreamAttempt?: () => void | Promise<void>;
  /** Internal observation of the actual provider status, before body validation or transport projection. */
  onUpstreamResponse?: (status: number) => void;
  onReplay?: () => void;
  /** Core-only aggregate budget, charged on upstream bytes before parsing or validation. */
  consumeResponseBytes?: (bytes: number) => void;
  dependencies?: CapabilityDispatchDependencies;
};

type CapabilityDispatchOutcome = { body: unknown; status: number; replayed?: boolean };

/** Principal resolved while dispatching. A mandate only reveals it during issuance. */
type CapabilityDispatchObservation = {
  subject: { type: "user" | "service_account"; id: string } | null;
  destructive: boolean;
  invocationId?: string;
  leaseId?: string;
  /** Core made the request ID for this one call, so the ID of nobody else's request can equal it. */
  requestIdIssued?: boolean;
};

type CapabilityPrincipal = { type: "user" | "service_account"; id: string } | null;

/** Acting principal for the execution row and the idempotency claim scope. A mandate reveals it during issuance. */
const dispatchPrincipal = (params: CapabilityDispatchParams, observed: CapabilityDispatchObservation): CapabilityPrincipal => {
  const actor = params.authority?.actor;
  if (actor?.kind === "user") return { type: "user", id: actor.user.id };
  if (actor?.kind === "service_account") return { type: "service_account", id: actor.serviceAccount.id };
  return observed.subject;
};

const runCapabilityDispatch = async (
  params: CapabilityDispatchParams,
  requestId: string,
  observed: CapabilityDispatchObservation,
  deadline: ReturnType<typeof createCapabilityDeadline>,
): Promise<CapabilityDispatchOutcome> => {
  const { signal } = deadline;
  const messages = capabilityMessages(params.locale ?? preferredLocale(params.request.headers));
  const registryEntry = params.dependencies?.getCapability ?? getCapability;
  const fetchUpstream = params.dependencies?.fetch ?? globalThis.fetch;
  let entry: CapabilityRegistryEntry | null;
  try {
    entry = await deadline.wait(() => registryEntry(params.appId));
  } catch (error) {
    deadline.check();
    log.warn("Capability registry unavailable", {
      appId: params.appId,
      error,
    });
    const unavailable = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable, messages.registryUnavailable, 503);
    return unavailable;
  }
  if (!entry) {
    const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable, messages.appUnavailable({ appId: params.appId }), 503);
    return error;
  }

  const operations = params.kind === "queries" ? entry.manifest.queries : entry.manifest.actions;
  const operation = operations.find((candidate) => candidate.localId === params.capabilityId);
  if (params.capabilityId.startsWith("code.access."))
    return errorResponse("FORBIDDEN", "Code access capabilities have been removed; use ordinary target grants", 403);
  if (operation && "destructive" in operation) observed.destructive = operation.destructive;
  if (!operation) {
    const label = params.kind === "queries" ? messages.query : messages.action;
    const error = errorResponse(
      "CAPABILITY_NOT_FOUND",
      messages.notFound({ kind: label, reference: `${params.appId}.${params.capabilityId}` }),
      404,
    );
    return error;
  }
  if (
    params.origin === "assistant" &&
    params.kind === "actions" &&
    entry.manifest.types.some((type) => type.assistant?.tools.includes(params.capabilityId))
  ) {
    const ref = params.assistantPlace;
    const declaration = ref && entry.manifest.types.find((type) => `${params.appId}.${type.localId}` === ref.type);
    if (
      !ref ||
      !declaration?.assistant?.tools.includes(params.capabilityId) ||
      ref.type !== `${params.appId}.${operation.target}` ||
      params.target?.type !== ref.type ||
      params.target.id !== ref.id
    )
      return errorResponse("PLACE_REJECTED", "Place Actions require the chat's checked, fixed place.", 403);
  }
  if (
    "unattended" in operation &&
    operation.unattended === false &&
    (params.mandate || params.parentInvocation?.credential_kind === "mandate")
  )
    return errorResponse("FORBIDDEN", "This Action cannot execute unattended", 403);
  if ("appOnly" in operation && operation.appOnly !== undefined && !params.workload)
    return errorResponse("FORBIDDEN", "App authority required for this query", 403);
  // An operation with listed callers runs only for those applications, never for people, Code, mandates or other apps.
  if (operation.appCallers && !operation.appCallers.includes(params.appCaller?.appId ?? ""))
    return errorResponse("APP_CAPABILITY_NOT_ADMITTED", "Only the listed applications may call this capability", 403);
  if (params.appCaller) {
    if (
      params.authority ||
      params.workload ||
      params.mandate ||
      params.parentInvocation ||
      params.review ||
      !operation.appPermission ||
      operation.stream
    )
      return errorResponse("FORBIDDEN", "This capability does not accept app authority", 403);
    try {
      const app = params.appCaller;
      const caller = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(app.appId));
      if (!caller) return errorResponse("APP_UNAVAILABLE", "Calling app registry entry unavailable", 503);
      if (!caller.platformPermissions?.includes(operation.appPermission))
        return errorResponse("APP_CAPABILITY_NOT_ADMITTED", `App caller does not declare ${operation.appPermission}`, 403);
      // Same operator-owned per-second budget as signed app ingress; shared by all keys of the app.
      const rate = await deadline.wait(() =>
        (
          params.dependencies?.checkAppCapabilityRate ??
          (async (appId) => ratelimit({ id: "app-capabilities", limit: await bootstrapRateLimit() }).check(appId))
        )(app.appId),
      );
      if (rate.limited)
        return errorResponse("RATE_LIMITED", "App capability rate limit reached", 429, {
          retryAfter: Math.max(1, Math.ceil(rate.resetIn / 1000)),
        });
    } catch {
      deadline.check();
      return errorResponse("APP_UNAVAILABLE", "App capability admission unavailable", 503);
    }
  }
  if (params.workload) {
    if (
      params.authority ||
      params.mandate ||
      params.parentInvocation ||
      params.review ||
      params.kind !== "queries" ||
      !("appOnly" in operation) ||
      operation.appOnly !== true ||
      operation.stream
    )
      return errorResponse("FORBIDDEN", "App caller is not allowed for this query", 403);
    try {
      const caller = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(params.workload!.appId));
      if (!caller) return errorResponse("APP_UNAVAILABLE", "Calling app registry entry unavailable", 503);
      if (!caller.platformPermissions?.includes("resources:readers"))
        return errorResponse("APP_QUERY_NOT_ADMITTED", "App caller does not declare resources:readers", 403);
    } catch {
      deadline.check();
      return errorResponse("APP_UNAVAILABLE", "App registry unavailable", 503);
    }
    try {
      if (
        (
          await deadline.wait(() =>
            (params.dependencies?.checkAppQueryRate ?? ((appId) => appQueryLimit.check(appId)))(params.workload!.appId),
          )
        ).limited
      )
        return errorResponse("RATE_LIMITED", "App query rate limit exceeded; retry after one minute", 429);
    } catch {
      deadline.check();
      return errorResponse("APP_UNAVAILABLE", "App query rate limiter unavailable", 503);
    }
  }
  if (params.review && (params.kind !== "actions" || !("review" in operation) || operation.review !== true)) {
    const error = errorResponse(
      "CAPABILITY_NOT_FOUND",
      messages.notFound({ kind: messages.review, reference: `${params.appId}.${params.capabilityId}` }),
      404,
    );
    return error;
  }

  const rawIdempotencyKey = params.request.headers.get("idempotency-key");
  if (params.kind === "actions" && !params.review) {
    const action = operation as (typeof entry.manifest.actions)[number];
    if (action.idempotency === "required" && rawIdempotencyKey === null) {
      const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyRequired, messages.idempotencyRequired, 400);
      return error;
    }
    if (action.idempotency === "none" && rawIdempotencyKey !== null) {
      const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyNotAllowed, messages.idempotencyNotAllowed, 400);
      return error;
    }
  } else if (rawIdempotencyKey !== null) {
    const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyKeyNotAllowed, messages.idempotencyOnlyActions, 400);
    return error;
  }
  const idempotencyKey = rawIdempotencyKey === null ? null : CapabilityIdempotencyKeySchema.safeParse(rawIdempotencyKey);
  if (idempotencyKey && !idempotencyKey.success) {
    const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, messages.idempotencyInvalid, 400, {
      issues: idempotencyKey.error.issues.map((issue) => ({ message: issue.message })),
    });
    return error;
  }

  const inputValidator = schemaValidator(`${operation.schemaHash}:input`, operation.inputSchema);
  if (!inputValidator) {
    const invalid = errorResponse("INVALID_APP_RESPONSE", messages.unsupportedSchema({ appId: params.appId }), 502);
    return invalid;
  }
  const input = inputValidator.safeParse(params.input);
  if (!input.success) {
    const invalid = errorResponse("VALIDATION_FAILED", messages.inputSchemaMismatch, 400, {
      issues: input.error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
    return invalid;
  }
  if (params.workload && params.capabilityId.endsWith(".readable")) {
    const question = ResourceReadableInputSchema.safeParse(input.data);
    if (!question.success) return errorResponse("VALIDATION_FAILED", messages.inputSchemaMismatch, 400);
    const { principals } = question.data;
    let asked: ResourcePrincipal[];
    try {
      asked = await deadline.wait(() => withoutOwnAccountsOfPeople(principals));
    } catch {
      deadline.check();
      return errorResponse("APP_UNAVAILABLE", "Accounts of the reader check unavailable", 503);
    }
    if (!asked.length && principals.length) return { status: 200, body: { data: { readable: [] } } };
    input.data = { ...question.data, principals: asked };
  }

  let call: ReturnType<typeof normalizeCapabilityCall>;
  try {
    call = normalizeCapabilityCall(params.appId, operation, { input: input.data, target: params.target, refs: params.refs });
  } catch (error) {
    return errorResponse("VALIDATION_FAILED", error instanceof Error ? error.message : "Invalid capability target", 400);
  }
  const invocationBody = capabilityInvocationBody(call);
  const boundCall = operation.target !== undefined || operation.refs !== undefined;
  // Execution mandates retain their policy check. Event visibility dependencies use the claimed proof and ordinary read grants.
  if (params.parentInvocation?.credential_kind === "mandate" && !params.parentInvocation.workload_event && !params.mandate)
    return errorResponse("MANDATE_POLICY_DENIED", "A current mandate is required", 403);

  if (
    (params.mandate || params.parentInvocation) &&
    operation.stream &&
    !(params.mandate && !params.parentInvocation && (params.agentDecision || (params.codeRun && params.continuation)))
  )
    return errorResponse("STREAM_UNSUPPORTED_AUTHORITY", "Streams require an interactive user or service-account request", 403);

  let requestBody: string;
  try {
    requestBody = JSON.stringify(invocationBody);
  } catch {
    const invalid = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, messages.inputNotSerializable, 400);
    return invalid;
  }
  if (new TextEncoder().encode(requestBody).byteLength > CAPABILITY_MAX_REQUEST_BYTES) {
    const invalid = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, messages.requestTooLarge, 400);
    return invalid;
  }

  const invocationOperation = capabilityInvocationOperation(params.kind, params.capabilityId, params.review);
  const mandate = params.mandate;
  const leaseSource = !params.codeRun && !params.parentInvocation && (mandate || params.authority?.credentialProof || params.assistantTurn);
  // An Assistant or choice call without its turn (resource and origin readers) cannot carry turn authority. It keeps
  // working without nesting; the debug line names why, instead of a lease that cannot be stored.
  const leaseTurnMatches = nestedLeaseTurnMatches(params.origin, !!params.assistantTurn);
  if (leaseSource && !leaseTurnMatches)
    log.debug("Nested Query exchange not offered", { appId: params.appId, origin: params.origin, reason: "turn_authority_mismatch" });
  const lease: NestedInvocationLease | undefined =
    leaseSource && leaseTurnMatches
      ? {
          appId: params.appId,
          deadline: Math.min(
            Date.now() + deadline.remainingMs(),
            nestedSourceDeadline(params.authority?.credentialProof),
            params.authority?.actor.kind === "service_account" && params.authority.actor.credentialExpiresAt
              ? Date.parse(params.authority.actor.credentialExpiresAt)
              : Infinity,
          ),
          origin: params.origin,
          ...(params.authority?.credentialProof ? { proof: params.authority.credentialProof } : {}),
          ...(params.assistantTurn ? { assistantTurn: params.assistantTurn } : {}),
        }
      : undefined;
  let leaseClaims: CloudInvocationClaims | undefined;
  const observeSigned = (signed: Awaited<ReturnType<typeof signInvocationToken>>) => {
    observed.invocationId = signed.claims.jti;
    leaseClaims = signed.claims;
    return signed;
  };
  let headers: Headers;
  let codeBridgeRequired = false;
  let updateRequired: AppUpdateRequiredError | undefined;
  try {
    headers = mandate
      ? await (async () => {
          const issued = await deadline.wait(() =>
            (params.dependencies?.withActiveSigner ?? withActiveIdentitySigner)(
              "invocation",
              (signer, db) => {
                deadline.check();
                return (params.dependencies?.withMandateIssueAuthority ?? withMandateIssueAuthority)(
                  {
                    mandateId: mandate.mandateId,
                    expectedRevision: mandate.mandateRevision,
                    ownerAppId: mandate.ownerAppId,
                    targetAppId: params.appId,
                    operation: invocationOperation,
                    actionApproval: mandate.actionApproval ?? "none",
                    input: input.data,
                    call,
                    capabilityApproval: "approval" in operation ? (operation.approval ?? "always") : "always",
                    capabilityPolicy: capabilityActionPolicy(entry.manifest, params.capabilityId),
                    requestId,
                    codeRun: params.codeRun === true,
                    agentDecision: params.agentDecision,
                  },
                  async (mandateAuthority) => {
                    deadline.check();
                    if (mandateAuthority.workloadType === "code.version" && !params.codeRun) {
                      codeBridgeRequired = true;
                      throw new Error("Code version invocations require the runner bridge");
                    }
                    observed.subject = mandateAuthority.subject;
                    return (params.dependencies?.signInvocation ?? signInvocationToken)(
                      {
                        targetAppId: params.appId,
                        callingAppId: params.callingAppId ?? mandate.ownerAppId,
                        operation: invocationOperation,
                        schemaHash: operation.schemaHash,
                        authority: params.parentInvocation
                          ? authorityFromParentInvocation(params.parentInvocation)
                          : withSignInLimit(
                              {
                                ...invocationAuthorityFromMandate(mandateAuthority),
                                ...(params.workloadRun ? { workload_run: params.workloadRun } : {}),
                                ...(params.workloadGeneration ? { workload_generation: params.workloadGeneration } : {}),
                              },
                              mandate.signInLimit ?? null,
                            ),
                        parent: params.parentInvocation,
                        expiresAt: params.parentInvocation
                          ? Math.floor((params.deadline ?? params.parentInvocation.exp * 1000) / 1000)
                          : undefined,
                        requestId,
                        signer,
                        issuer: signer.issuer,
                      },
                      { db },
                    ).then(observeSigned, (error) => {
                      if (error instanceof AppUpdateRequiredError) updateRequired = error;
                      throw error;
                    });
                  },
                  { db },
                );
              },
              { signal, timeoutMs: deadline.remainingMs() },
            ),
          );
          if (!issued.ok) {
            if (codeBridgeRequired) throw new MandateDispatchError(403);
            if (updateRequired) throw updateRequired;
            if (issued.error.code === "INTERNAL") throw new Error("Mandate invocation issuance failed");
            throw new MandateDispatchError(issued.error.code === "CONFLICT" ? 409 : 403);
          }
          return new Headers({
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${issued.data.token}`,
          });
        })()
      : await (async () => {
          if (params.appCaller && operation.appPermission) {
            const app = params.appCaller;
            const permission = operation.appPermission;
            return deadline.wait(() =>
              (params.dependencies?.withActiveSigner ?? withActiveIdentitySigner)(
                "invocation",
                async (signer) => {
                  deadline.check();
                  const signed = await signAppCapabilityInvocation({
                    app,
                    permission,
                    kind: params.kind === "queries" ? "query" : "action",
                    targetAppId: params.appId,
                    capabilityId: params.capabilityId,
                    schemaHash: operation.schemaHash,
                    input: boundCall ? call : input.data,
                    requestId,
                    signer,
                  });
                  observed.invocationId = signed.claims.jti;
                  return new Headers({
                    "content-type": "application/json",
                    accept: "application/json",
                    authorization: `Bearer ${signed.token}`,
                  });
                },
                { signal, timeoutMs: deadline.remainingMs() },
              ),
            );
          }
          if (params.workload) {
            const workload = params.workload;
            return deadline.wait(() =>
              (params.dependencies?.withActiveSigner ?? withActiveIdentitySigner)(
                "invocation",
                async (signer) => {
                  deadline.check();
                  const signed = await signAppQueryInvocation({
                    workload,
                    targetAppId: params.appId,
                    capabilityId: params.capabilityId,
                    schemaHash: operation.schemaHash,
                    input: boundCall ? call : input.data,
                    requestId,
                    signer,
                  });
                  observed.invocationId = signed.claims.jti;
                  return new Headers({
                    "content-type": "application/json",
                    accept: "application/json",
                    authorization: `Bearer ${signed.token}`,
                  });
                },
                { signal, timeoutMs: deadline.remainingMs() },
              ),
            );
          }
          if (!params.authority) throw new Error("Resolved request authority is required for Cloud invocation issuance");
          const authority = params.authority;
          const signed = await deadline.wait(() =>
            (params.dependencies?.withActiveSigner ?? withActiveIdentitySigner)(
              "invocation",
              (signer, db) => {
                deadline.check();
                return (params.dependencies?.signInvocation ?? signInvocationToken)(
                  {
                    targetAppId: params.appId,
                    callingAppId: params.callingAppId ?? "core",
                    operation: invocationOperation,
                    schemaHash: operation.schemaHash,
                    authority: params.parentInvocation
                      ? authorityFromParentInvocation(params.parentInvocation)
                      : invocationAuthorityFromRequest(authority),
                    parent: params.parentInvocation,
                    expiresAt: params.parentInvocation
                      ? Math.floor((params.deadline ?? params.parentInvocation.exp * 1000) / 1000)
                      : undefined,
                    requestId,
                    signer,
                    issuer: signer.issuer,
                  },
                  { db },
                ).then(observeSigned);
              },
              { signal, timeoutMs: deadline.remainingMs() },
            ),
          );
          return new Headers({
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${signed.token}`,
          });
        })();
  } catch (error) {
    if (error instanceof AppAccessDeniedError) return { body: appAccessDeniedBody(error.app), status: 403 };
    if (error instanceof AppUpdateRequiredError) return errorResponse(error.code, messages.appUpdateRequired({ appId: error.app.id }), 502);
    if (error instanceof AppAccessUnavailableError)
      return { body: { code: error.code, app: error.app.id, message: error.message }, status: 503 };
    if (error instanceof MandateDispatchError) {
      const denied = errorResponse(
        error.status === 409 ? "MANDATE_REVISION_CHANGED" : "MANDATE_FORBIDDEN",
        error.status === 409 ? "Mandate revision changed" : "Mandate does not authorize this capability invocation",
        error.status,
      );
      return denied;
    }
    if (signal.aborted) {
      const cancelled = params.request.signal.aborted;
      const failure = errorResponse(
        cancelled ? CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled : CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded,
        cancelled ? messages.requestCancelled : messages.deadlineExceeded,
        cancelled ? 499 : 504,
        { retrySafe: true },
      );
      return failure;
    }
    if (error instanceof CodeBridgeRefusal)
      return errorResponse(error.code, "Code call refused", error.status === 200 ? 403 : error.status);
    console.error("[capabilities] Invocation issuance failed", { appId: params.appId, operation: invocationOperation });
    const failure = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.internal, messages.issuanceFailed, 500, { retrySafe: true });
    return failure;
  }
  // Optional exchange state belongs to the active dispatch, after the signing
  // transaction. Losing it disables nesting without failing the original call.
  if (lease && leaseClaims) {
    const claims = leaseClaims;
    observed.leaseId = claims.jti;
    const setup = createCapabilityDeadline(NESTED_INVOCATION_SETUP_BUDGET_MS, signal);
    try {
      await setup.wait(() => nestedInvocationLeases.create(claims, lease, setup.signal));
    } catch (error) {
      // Class and code only: the lease holds credential proof, so neither the value nor the message is logged.
      log.warn("Nested Query exchange unavailable", {
        invocationId: claims.jti,
        error: error instanceof Error ? error.name : typeof error,
        ...(error instanceof Error && "code" in error && typeof error.code === "string" ? { code: error.code } : {}),
      });
    } finally {
      setup.clear();
    }
  }
  deadline.check();
  headers.set(REQUEST_ID_HEADER, requestId);
  if (observed.requestIdIssued) headers.set(REQUEST_ID_ISSUED_HEADER, "1");
  headers.set(CAPABILITY_ORIGIN_HEADER, params.origin);
  // Core draws what it asks for itself; any other caller names the blocks it knows, and one that names none gets text.
  const coreReads = params.origin === "assistant" || params.origin === "choice" || params.origin === "mcp";
  const viewLevel = params.viewLevel ?? (coreReads ? CAPABILITY_VIEW_LEVEL : capabilityViewLevel(params.request.headers));
  headers.set(CAPABILITY_VIEW_LEVEL_HEADER, String(viewLevel));
  for (const name of ["traceparent", "tracestate"] as const) {
    const value = params.request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const invocationLocale = preferredLocale(params.request.headers);
  if (invocationLocale) headers.set(LOCALE_HEADER, invocationLocale);
  if (params.widget) headers.set(CAPABILITY_WIDGET_SIZE_HEADER, params.widget.size);
  if (idempotencyKey?.success) headers.set("idempotency-key", idempotencyKey.data);
  headers.set("x-cloud-capability-schema-hash", operation.schemaHash);
  const actionWithoutRetrySafety =
    params.kind === "actions" && !params.review && "idempotency" in operation && operation.idempotency === "none";
  const outcomeUnknown = (): CapabilityDispatchOutcome => {
    const unknown = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.actionOutcomeUnknown, messages.actionOutcomeUnknown, 502, {
      retrySafe: false,
    });
    return unknown;
  };

  const claimPrincipal = dispatchPrincipal(params, observed);
  const claimScope: CapabilityClaimScope | null =
    params.kind === "actions" &&
    !params.review &&
    "idempotency" in operation &&
    operation.idempotency === "required" &&
    idempotencyKey?.success
      ? {
          appId: params.appId,
          capability: `${params.appId}.${params.capabilityId}`,
          // Every Action uses the same principal/capability/key scope across runs.
          principal: params.appCaller
            ? `app:${params.appCaller.appId}`
            : claimPrincipal
              ? `${claimPrincipal.type}:${claimPrincipal.id}`
              : "anonymous",
          keyHash: capabilityIdempotencyKeyHash(idempotencyKey.data),
        }
      : null;
  if (claimScope) {
    let claim: Awaited<ReturnType<typeof claimCapabilityIdempotency>>;
    try {
      // A person and the programs with all their rights share their claims: a repeated request can come from any of them.
      const [owner, ...others] =
        claimPrincipal && !params.appCaller
          ? (await serviceAccounts.ownActors({ kind: claimPrincipal.type, id: claimPrincipal.id })).map(({ kind, id }) => `${kind}:${id}`)
          : [];
      if (owner) claimScope.principal = owner;
      claim = await claimCapabilityIdempotency(
        claimScope,
        boundCall ? capabilityCallDigest(call) : capabilityRequestHash(input.data),
        params.authority && !params.appCaller
          ? actorCredentialScopeCeiling(params.authority, params.appId)
          : mandate?.signInLimit
            ? credentialScopeCeiling({ credentialKind: mandate.signInLimit.kind, scopes: mandate.signInLimit.scopes }, params.appId)
            : "admin",
        // Earlier, a claim had the name of an account, and the browser had its own.
        others,
      );
    } catch (error) {
      // Nothing has been forwarded yet, so refusing the call is the safe answer.
      log.error("Capability idempotency claim failed", {
        appId: params.appId,
        capabilityId: params.capabilityId,
        error,
      });
      return errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.internal, messages.cloudUnavailable, 503, { retrySafe: true });
    }
    if (claim.state === "replay") {
      const retained = retainedResultForViewLevel(claim.body, viewLevel, params.locale ?? invocationLocale);
      if (params.codeRun && params.mandate && params.continuation && params.deadline && operation.stream?.direction === "write") {
        const body = z.object({ stream: CapabilityStreamSchema }).passthrough().safeParse(retained);
        if (!body.success) return errorResponse("STREAM_FAILED", "Stored upload reservation unavailable", 409);
        try {
          body.data.stream = await rebindCodeWriteStream(body.data.stream, {
            binding: params.continuation,
            call,
            expiresAt: params.deadline,
          });
          return { body: body.data, status: claim.status, replayed: true };
        } catch (error) {
          if (error instanceof CodeBridgeRefusal) return errorResponse(error.code, messages.cloudUnavailable, 503, { retrySafe: true });
          if (error instanceof CapabilityStreamReferenceLimitError)
            return errorResponse(error.code, error.message, 400, { retrySafe: true });
          return errorResponse("STREAM_EXPIRED", "Upload reservation unavailable; inspect the provider receipt", 410);
        }
      }
      if (operation.stream?.direction === "write" && params.authority && !params.appCaller && !params.continuation) {
        const body = z.object({ stream: CapabilityStreamSchema }).passthrough().safeParse(retained);
        if (body.success)
          try {
            // The claim proves whose reservation this is. The reference in it counts only for the sign-in that made it.
            body.data.stream = await rebindWriteStream(body.data.stream, {
              appId: params.appId,
              capabilityId: params.capabilityId,
              schemaHash: operation.schemaHash,
              authority: params.authority,
              target: call.target,
              refs: call.refs,
            });
            return { body: body.data, status: claim.status, replayed: true };
          } catch (error) {
            if (!(error instanceof CapabilityStreamReferenceLimitError)) throw error;
            return errorResponse(error.code, error.message, 400, { retrySafe: true });
          }
      }
      return { body: retained, status: claim.status, replayed: true };
    }
    if (claim.state === "conflict")
      return errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyConflict, messages.idempotencyConflict, 409);
    if (claim.state === "in_flight") {
      return errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyInProgress, messages.idempotencyInProgress, 409, {
        retrySafe: false,
      });
    }
    if (claim.state === "uncertain") {
      return errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyUncertain, messages.idempotencyUncertain, 409, { retrySafe: false });
    }
    if (claim.state === "not_retained") {
      return errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyUncertain, messages.idempotencyResultNotRetained, 409, {
        retrySafe: false,
      });
    }
  }

  /**
   * Resolve the claim once the outcome is known: a definitive success is
   * replayable, a failure that proves nothing happened frees the key for a
   * corrected retry, and anything ambiguous freezes the key.
   */
  const settle = async (outcome: CapabilityDispatchOutcome, disposition: "succeeded" | "nothing_happened" | "uncertain") => {
    if (!claimScope) return outcome;
    await resolveCapabilityClaim(
      disposition === "succeeded"
        ? completeCapabilityClaim(claimScope, outcome.status, outcome.body)
        : disposition === "nothing_happened"
          ? releaseCapabilityClaim(claimScope)
          : markCapabilityClaimUncertain(claimScope),
      claimScope,
    );
    return outcome;
  };

  // Claims are mutations: await their settlement, then refuse any late upstream start.
  try {
    deadline.check();
  } catch {
    const cancelled = params.request.signal.aborted;
    return settle(
      errorResponse(
        cancelled ? CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled : CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded,
        cancelled ? messages.requestCancelled : messages.deadlineExceeded,
        cancelled ? 499 : 504,
        { retrySafe: true },
      ),
      "nothing_happened",
    );
  }

  let response: Response;
  try {
    await params.onUpstreamAttempt?.();
    const fetchResponse = () =>
      fetchUpstream(
        `${entry.endpoint}/${params.appCaller ? `app-capabilities/${params.kind}` : params.workload ? "app-queries" : params.kind}/${encodeURIComponent(params.capabilityId)}${params.review ? "/review" : ""}`,
        {
          method: "POST",
          headers,
          body: requestBody,
          signal,
        },
      );
    // A read may be released at its deadline; Action effects retain their existing uncertainty handling.
    response = params.kind === "queries" || params.review ? await deadline.wait(fetchResponse) : await fetchResponse();
  } catch (error) {
    log.warn("Capability app unavailable", {
      appId: params.appId,
      capabilityId: params.capabilityId,
      kind: params.kind,
      error,
    });
    if (actionWithoutRetrySafety) return settle(outcomeUnknown(), "uncertain");
    if (params.request.signal.aborted) {
      const cancelled = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled, messages.requestCancelled, 499, {
        retrySafe: params.kind === "queries" || ("idempotency" in operation && operation.idempotency === "required"),
      });
      return settle(cancelled, "uncertain");
    }
    if (signal.aborted) {
      const deadline = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded, messages.deadlineExceeded, 504, {
        retrySafe: params.kind === "queries" || ("idempotency" in operation && operation.idempotency === "required"),
      });
      return settle(deadline, "uncertain");
    }
    const unavailable = errorResponse(
      CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable,
      messages.appCouldNotServe({ appId: params.appId }),
      503,
      { retrySafe: params.kind === "queries" || ("idempotency" in operation && operation.idempotency === "required") },
    );
    return settle(unavailable, "uncertain");
  }

  params.onUpstreamResponse?.(response.status);
  let upstreamBody: Awaited<ReturnType<typeof readBoundedJson>>;
  try {
    upstreamBody = await deadline.wait(() =>
      readBoundedJson(
        response,
        params.review ? CAPABILITY_MAX_REVIEW_RESPONSE_BYTES : CAPABILITY_MAX_RESULT_BYTES,
        signal,
        params.consumeResponseBytes,
      ),
    );
  } catch {
    if (actionWithoutRetrySafety) return settle(outcomeUnknown(), "uncertain");
    const cancelled = params.request.signal.aborted;
    return settle(
      errorResponse(
        cancelled ? CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled : CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded,
        cancelled ? messages.requestCancelled : messages.deadlineExceeded,
        cancelled ? 499 : 504,
        { retrySafe: true },
      ),
      "uncertain",
    );
  }
  if (!upstreamBody.ok) {
    if (actionWithoutRetrySafety) return settle(outcomeUnknown(), "uncertain");
    const code =
      upstreamBody.reason === "too_large"
        ? CAPABILITY_FRAMEWORK_ERROR_CODES.responseTooLarge
        : CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse;
    const invalid = errorResponse(code, messages.invalidCapabilityJson({ appId: params.appId }), 502);
    return settle(invalid, "uncertain");
  }

  if (leaseClaims && refusedAsUnknownForm(leaseClaims, response)) {
    log.warn(capabilityMessages().appUpdateRequired({ appId: params.appId }), { appId: params.appId, requestId });
    const { appUpdateRequired: code } = CAPABILITY_FRAMEWORK_ERROR_CODES;
    return settle(errorResponse(code, messages.appUpdateRequired({ appId: params.appId }), 502), "nothing_happened");
  }
  if (!response.ok) {
    const parsed = CapabilityErrorSchema.safeParse(upstreamBody.data);
    if (parsed.success && response.status >= 400 && response.status <= 599) {
      // A 4xx from the owning app is a decision about the request itself and
      // proves the effect did not happen; a 5xx proves nothing.
      return settle({ body: parsed.data, status: response.status }, response.status < 500 ? "nothing_happened" : "uncertain");
    }
    if (actionWithoutRetrySafety) return settle(outcomeUnknown(), "uncertain");
    const invalid = errorResponse("INVALID_APP_RESPONSE", messages.invalidCapabilityError({ appId: params.appId }), 502);
    return settle(invalid, "uncertain");
  }

  const legacyBody = upstreamBody.data;
  if (!params.review && legacyBody !== null && typeof legacyBody === "object" && Object.hasOwn(legacyBody, "presentation")) {
    let appPrefixes: readonly string[] | null = null;
    try {
      const app = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(params.appId));
      if (app?.id === params.appId) appPrefixes = app.routes;
    } catch {
      /* Without the registration the table is dropped, never the result. */
    }
    const locale = params.locale ?? preferredLocale(params.request.headers);
    const legacy = acceptLegacyPresentation(legacyBody, {
      appId: params.appId,
      appPrefixes,
      // Callers that parse results with their own SDK may predate `view`; only Core-rendered surfaces get one.
      toView: coreReads,
      title: () => (locale ? resolveCapabilityOperationTitle(operation, params.kind, entry.presentation, locale) : operation.title),
    });
    upstreamBody = { ok: true, data: legacy.body };
    const warning = `${params.appId}\0${params.kind}\0${params.capabilityId}`;
    // One warning per registered capability and process; the set is bounded by the registry, not by requests.
    if (legacy.outcome && !legacyPresentationWarnings.has(warning)) {
      legacyPresentationWarnings.add(warning);
      log.warn("Capability result uses the deprecated presentation field", {
        appId: params.appId,
        kind: params.kind,
        capabilityId: params.capabilityId,
        outcome: legacy.outcome,
        removedIn: LEGACY_PRESENTATION_REMOVED_IN,
      });
    }
  }

  const reviewContext = {
    appId: params.appId,
    appPrefixes: [] as readonly string[],
    inputSchema: operation.inputSchema,
    policy: capabilityActionPolicy(entry.manifest, params.capabilityId),
    approval: "approval" in operation ? operation.approval : undefined,
    queries: entry.manifest.queries,
    validateQueryInput: (query: (typeof entry.manifest.queries)[number], input: Record<string, unknown>) =>
      schemaValidator(`${query.schemaHash}:input`, query.inputSchema)?.safeParse(input).success === true,
    ...(entry.presentation ? { locales: [entry.presentation.baseLocale, ...Object.keys(entry.presentation.translations)] } : {}),
  };
  const resultValidator = params.review
    ? CapabilityActionReviewDataSchema
    : schemaValidator(`${operation.schemaHash}:result`, capabilityResultJsonSchema(operation.dataSchema));
  const parsedResult = resultValidator?.safeParse(upstreamBody.data);
  const field = (value: unknown, key: string): unknown =>
    value !== null && typeof value === "object" ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  let reviewRegistryUnavailable = false;
  if (params.review && field(upstreamBody.data, "view") !== undefined) {
    try {
      const app = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(params.appId));
      if (!app || app.id !== params.appId) throw new Error("View app registration unavailable");
      reviewContext.appPrefixes = app.routes;
    } catch {
      reviewRegistryUnavailable = true;
    }
  }
  const receipt = field(upstreamBody.data, "receipt");
  const links = field(upstreamBody.data, "links");
  const reviewIssues = params.review
    ? capabilityActionReviewIssues(upstreamBody.data, reviewContext)
    : receipt === undefined
      ? []
      : params.kind === "queries"
        ? ["Queries cannot return a receipt"]
        : capabilityActionReceiptIssues(receipt, links);
  if (reviewRegistryUnavailable) reviewIssues.push("Review app registration unavailable");
  // Reader navigation belongs to its provider, including a resource's embedded page. Check here
  // so server tools and browser hosts share the same live registry boundary, without a second catalog.
  if (
    !params.review &&
    params.kind === "queries" &&
    entry.manifest.types.some((type) => type.reader === params.capabilityId) &&
    Array.isArray(links)
  ) {
    const navigation = links.filter((link) => field(link, "rel") === "open" || field(link, "rel") === "frame");
    if (navigation.length) {
      try {
        const app = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(params.appId));
        if (
          !app ||
          app.id !== params.appId ||
          navigation.some((link) => {
            const href = field(link, "href");
            return typeof href !== "string" || !isOwnAppPath(href, app.routes);
          })
        )
          reviewIssues.push("Reader route outside its app registration");
      } catch {
        reviewIssues.push("Reader app registration unavailable");
      }
    }
  }
  const nestedReceipt = field(field(upstreamBody.data, "data"), "receipt");
  if (
    !params.review &&
    params.kind === "queries" &&
    nestedReceipt !== undefined &&
    !("idempotency" in operation) &&
    capabilityQueryChecksActionOutcome(operation)
  )
    reviewIssues.push(...capabilityActionReceiptIssues(nestedReceipt, links));
  if (!params.review && field(upstreamBody.data, "view") !== undefined) {
    try {
      const app = await deadline.wait(() => (params.dependencies?.getApp ?? getApp)(params.appId));
      if (!app || app.id !== params.appId) throw new Error("View app registration unavailable");
      const view = bindView(field(upstreamBody.data, "view"), field(upstreamBody.data, "data"));
      validateBlocks(view.blocks, "result", { appId: params.appId, appPrefixes: app.routes, envelope: upstreamBody.data });
      const visit = (blocks: typeof view.blocks): void => {
        for (const block of blocks) {
          if (block.kind === "Section") visit(block.children);
          if (block.kind === "Choice" && block.then) {
            const localId = block.then.query.slice(`${params.appId}.query.`.length);
            if (!entry.manifest.queries.some((query) => query.localId === localId)) throw new Error("Unknown follow-up query");
          }
        }
      };
      visit(view.blocks);
    } catch {
      reviewIssues.push("Invalid capability block view");
    }
  }
  if (!resultValidator || !parsedResult?.success || reviewIssues.length > 0) {
    if (actionWithoutRetrySafety) return settle(outcomeUnknown(), "uncertain");
    const invalid = errorResponse("INVALID_APP_RESPONSE", messages.outsideResultSchema({ appId: params.appId }), 502);
    return settle(invalid, "uncertain");
  }

  // An app names only its own objects for the caller: Cloud drops the titles it wrote for other apps' objects before the
  // result or the approval is stored or shown, and readers name those for each person who reads them
  // (blocks/references.ts). A review binds its view into itself.
  const body = withoutForeignResultReferenceTitles(upstreamBody.data, params.appId, params.review ? "envelope" : "data") as Record<
    string,
    unknown
  >;
  if (!params.review && body.stream !== undefined) {
    const stream = CapabilityStreamSchema.safeParse(body.stream);
    const authority = params.authority;
    if (
      !stream.success ||
      !operation.stream ||
      stream.data.direction !== operation.stream.direction ||
      stream.data.size > operation.stream.maxBytes ||
      Date.parse(stream.data.expiresAt) <= Date.now() ||
      Date.parse(stream.data.expiresAt) > Date.now() + 86_400_000 ||
      (!authority && !(params.mandate && (params.agentDecision || (params.codeRun && params.continuation))))
    )
      return settle(errorResponse("INVALID_APP_RESPONSE", "Invalid stream offer", 502), "uncertain");
    try {
      const seal = () =>
        sealCapabilityStream(stream.data, {
          appId: params.appId,
          kind: params.kind,
          capabilityId: params.capabilityId,
          schemaHash: operation.schemaHash,
          authority,
          target: call.target,
          refs: call.refs,
          requestId,
          origin: params.origin,
          continuation: params.continuation,
          ...(params.codeRun && params.mandate && params.continuation
            ? { code: { binding: params.continuation, call, expiresAt: params.deadline ?? Date.now() } }
            : {}),
          ...(params.agentDecision && params.mandate ? { agent: params.mandate } : {}),
        });
      body.stream = params.kind === "queries" ? await deadline.wait(seal) : await seal();
      if (Buffer.byteLength(JSON.stringify(body)) > CAPABILITY_MAX_RESULT_BYTES) throw new Error("Stream result too large");
    } catch (error) {
      if (params.kind === "queries") deadline.check();
      // The provider prepared an idempotent reservation; no transfer has begun.
      // Releasing this claim lets its own idempotency reconcile the retry.
      if (error instanceof CodeBridgeRefusal)
        return settle(errorResponse(error.code, messages.cloudUnavailable, 503, { retrySafe: true }), "nothing_happened");
      if (error instanceof CapabilityStreamReferenceLimitError)
        return settle(errorResponse(error.code, error.message, 400, { retrySafe: true }), "nothing_happened");
      return settle(errorResponse("INVALID_APP_RESPONSE", "Invalid stream offer", 502), "uncertain");
    }
  }
  if (params.kind === "queries" || params.review) deadline.check();
  return settle({ body, status: 200 }, "succeeded");
};

const executionStatus = (status: number, code: string | null): CapabilityExecutionStatus => {
  if (status < 400) return "succeeded";
  if (status === 400) return "invalid_input";
  if (status === 401 || status === 403) return "denied";
  if (status === 504 || code === CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded) return "timed_out";
  return "failed";
};

const bodyErrorCode = (body: unknown): string | null =>
  body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : null;

const resultDataMeta = (body: unknown) =>
  capabilityValueMeta(body && typeof body === "object" && "data" in body ? (body as { data: unknown }).data : body);

/**
 * Dispatch one already-parsed capability invocation through the live registry.
 * HTTP, MCP, and assistant callers share this exact app lookup, credential
 * forwarding, schema pinning, timeout, and response validation path.
 *
 * One invocation
 * produces exactly one execution row, whatever its outcome. Binary stream
 * continuations record their own row under the same request ID. Action reviews are a
 * read-only preview and are not executions, so they are not recorded.
 */
export const dispatchCapability = async (params: CapabilityDispatchParams): Promise<Response> => {
  const deadline = createCapabilityDeadline(
    Math.min(
      capabilityTimeoutMs(params.review ? "review" : params.kind === "queries" ? "query" : "action", params.dependencies),
      params.deadline ? Math.max(0, params.deadline - Date.now()) : Infinity,
    ),
    params.request.signal,
  );
  const observed: CapabilityDispatchObservation = { subject: null, destructive: false };
  const revoke = () =>
    observed.leaseId
      ? nestedInvocationLeases.revoke(observed.leaseId).catch(() => {
          log.error("Invocation exchange lease could not be revoked", { invocationId: observed.leaseId });
        })
      : Promise.resolve();
  const onAbort = () => {
    void revoke();
  };
  deadline.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const sentRequestId = normalizeInvocationRequestId(params.request.headers.get(REQUEST_ID_HEADER));
    const requestId = (sentRequestId && withoutAccountMark(sentRequestId)) || crypto.randomUUID();
    // The Assistant makes a new ID for each of its calls. An ID that it passes on from a request was chosen by the caller.
    observed.requestIdIssued =
      sentRequestId === undefined || ((params.origin === "assistant" || params.origin === "choice") && !isRunningRequestId(sentRequestId));
    const startedAt = new Date();
    let outcome: CapabilityDispatchOutcome;
    try {
      const required = [params.review || params.kind === "queries" ? "read" : "write", "admin"] as const;
      outcome =
        hasCredentialScope(params.authority, params.appId, ...required) &&
        signInLimitAllows(params.mandate?.signInLimit, params.appId, ...required)
          ? await runCapabilityDispatch(params, requestId, observed, deadline)
          : errorResponse("FORBIDDEN", "Insufficient credential scope", 403);
    } catch (error) {
      if (!deadline.signal.aborted) throw error;
      const cancelled = params.request.signal.aborted;
      const messages = capabilityMessages(params.locale ?? preferredLocale(params.request.headers));
      outcome = errorResponse(
        cancelled ? CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled : CAPABILITY_FRAMEWORK_ERROR_CODES.deadlineExceeded,
        cancelled ? messages.requestCancelled : messages.deadlineExceeded,
        cancelled ? 499 : 504,
        { retrySafe: true },
      );
    }
    if (!params.review) {
      const actor = params.authority?.actor;
      const principal = dispatchPrincipal(params, observed);
      const accessSubject = params.authority?.accessSubject;
      const subject =
        accessSubject?.type === "user"
          ? ({ type: "user", id: accessSubject.userId } as const)
          : accessSubject?.type === "service_account"
            ? ({ type: "service_account", id: accessSubject.serviceAccountId } as const)
            : null;
      const errorCode = outcome.status >= 400 ? bodyErrorCode(outcome.body) : null;
      const recording = recordCapabilityExecution({
        requestId,
        origin: params.origin,
        invocationId: observed.invocationId,
        parentInvocationId: params.parentInvocation?.jti,
        viaAppId: params.appCaller?.appId ?? params.workload?.appId ?? (params.parentInvocation ? params.callingAppId : undefined),
        appId: params.appId,
        capability: `${params.appId}.${params.capabilityId}`,
        kind: params.kind === "queries" ? "query" : "action",
        destructive: observed.destructive,
        actorKind: params.appCaller || params.workload ? "app" : (principal?.type ?? null),
        actorId: principal?.id ?? null,
        actorAppId: params.appCaller?.appId ?? params.workload?.appId,
        actorKeyId: params.appCaller?.keyId,
        userId: actor?.kind === "user" ? actor.user.id : (actor?.delegatedUser?.id ?? (principal?.type === "user" ? principal.id : null)),
        accessSubject: subject && subject.id !== principal?.id ? subject : null,
        status: executionStatus(outcome.status, errorCode),
        errorCode,
        inputMeta: capabilityValueMeta(params.input),
        outputMeta: outcome.status < 400 ? resultDataMeta(outcome.body) : null,
        idempotencyKey: CapabilityIdempotencyKeySchema.safeParse(params.request.headers.get("idempotency-key")).data ?? null,
        replayed: outcome.replayed === true,
        startedAt,
        completedAt: new Date(),
      }).catch((error) => {
        // History is operational evidence; losing a row must not fail the call.
        log.error("Capability execution could not be recorded", {
          appId: params.appId,
          capabilityId: params.capabilityId,
          error,
        });
      });
      // Operational history must not extend a Query's response budget. The store
      // bounds this independent, best-effort write even for already-expired calls.
      if (params.kind === "queries") {
        try {
          await deadline.wait(() => recording);
        } catch {
          // The outcome is already known; return it while the bounded record finishes.
        }
      } else {
        await recording;
      }
    }
    if (outcome.replayed) params.onReplay?.();
    return capabilityJsonResponse(outcome.body, outcome.status);
  } finally {
    deadline.signal.removeEventListener("abort", onAbort);
    void revoke();
    deadline.clear();
  }
};

class MandateDispatchError extends Error {
  constructor(readonly status: 403 | 409) {
    super("Mandate does not authorize this capability invocation");
  }
}

export const createCapabilityRoutes = (dependencies: CapabilityRouteDependencies = {}) => {
  const requireReadScope = auth.requireOAuthScope("read", "admin");
  const requireWriteScope = auth.requireOAuthScope("write", "admin");
  const requireInvocationScope: MiddlewareHandler<AuthContext> = (c, next) =>
    (c.req.param("kind") === "actions" ? requireWriteScope : requireReadScope)(c, next);

  return new Hono<AuthContext>()
    .use("/capabilities/v1/*", noTransform())
    .use("/capabilities/v1/*", dependencies.authenticate ?? auth.requireRole("authenticated"))
    .use("/capabilities/v1/*", rejectReservedWorkloadCredential)
    .route(
      "/",
      createViewFormRoutes({ dispatch: dispatchCapability, getCapability: dependencies.getCapability, getApp: dependencies.getApp }),
    )
    .post(
      "/capabilities/v1/streams/:verb",
      oauthScopeByOperation,
      describeRoute({
        tags: ["Capabilities"],
        summary: "Transfer or inspect one authorized binary stream",
        ...requiresAuth,
        description:
          "POST read/write/status/abort with x-cloud-stream-id. Write sends raw bytes; read returns raw bytes. Status and abort return the upload state. No automatic retries.",
        responses: {
          200: { description: "Binary content, write receipt, or transfer state" },
          403: { description: "Stream does not belong to this caller" },
          409: { description: "Transfer or contract changed" },
          410: { description: "Stream expired" },
        },
      }),
      async (c) => dispatchCapabilityStream(c.req.raw, auth.getAuthority(c), c.req.param("verb"), dependencies),
    )
    .get(
      "/capabilities/v1/catalog",
      describeRoute({
        tags: ["Capabilities"],
        summary: "List live app capabilities",
        description: "Returns the versioned capability manifests currently advertised by live app leases.",
        ...requiresAuth,
        responses: {
          200: jsonResponse(CapabilityCatalogSchema, "Live capability catalog"),
          401: jsonResponse(CapabilityErrorSchema, "Authentication required"),
          403: jsonResponse(CapabilityErrorSchema, "Insufficient OAuth scope"),
          503: jsonResponse(CapabilityErrorSchema, "Capability registry unavailable"),
        },
      }),
      requireReadScope,
      v("query", CapabilityCatalogQuerySchema),
      async (c) => {
        const query = c.req.valid("query");
        const messages = capabilityMessages(getLocale(c));
        try {
          return c.json(await loadCapabilityCatalogPage(query, dependencies, getLocale(c), appAccessAuthority(c)));
        } catch (error) {
          log.warn("Capability catalog unavailable", { error });
          const unavailable = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable, messages.registryUnavailable, 503);
          return capabilityJsonResponse(unavailable.body, unavailable.status);
        }
      },
    )
    .post(
      "/capabilities/v1/commands/:appId/:capabilityId",
      oauthScopeByOperation,
      describeRoute({
        tags: ["Capabilities"],
        summary: "Resolve an interactive Command link",
        ...requiresAuth,
        responses: {
          200: jsonResponse(CommandLinkSchema, "Command entry URL"),
          400: jsonResponse(CapabilityErrorSchema, "Invalid command input"),
          403: jsonResponse(CapabilityErrorSchema, "Application access denied"),
          404: jsonResponse(CapabilityErrorSchema, "Command unavailable"),
          503: jsonResponse(CapabilityErrorSchema, "Route owner unavailable"),
        },
      }),
      requireReadScope,
      async (c) => {
        if (!hasCredentialScope(auth.getAuthority(c), c.req.param("appId"), "read", "admin"))
          return c.json({ code: "FORBIDDEN", message: "Insufficient credential scope" }, 403);
        const body = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES);
        const request = body.ok ? CommandRequestSchema.safeParse(body.data) : null;
        if (!request?.success) return c.json({ code: "VALIDATION_FAILED", message: capabilityMessages(getLocale(c)).requestBodyJson }, 400);
        const appId = c.req.param("appId");
        const apps = await (dependencies.listApps ?? listApps)();
        const target = apps.find((app) => app.id === appId);
        try {
          if (target && !(await canUseApp(appAccessAuthority(c), target))) return c.json(appAccessDeniedBody(target), 403);
        } catch (error) {
          if (!(error instanceof AppAccessUnavailableError)) throw error;
          c.header("Retry-After", "1");
          return c.json({ code: error.code, app: error.app.id, message: error.message }, 503);
        }
        const entry = await (dependencies.getCapability ?? getCapability)(appId);
        const command = entry?.manifest.commands.find((command) => command.localId === c.req.param("capabilityId"));
        if (!command)
          return c.json(
            {
              code: "CAPABILITY_NOT_FOUND",
              message: capabilityMessages(getLocale(c)).notFound({ kind: "Command", reference: `${appId}.${c.req.param("capabilityId")}` }),
            },
            404,
          );
        const pathname = new URL(command.path, "https://cloud.invalid").pathname;
        const owner = apps
          .flatMap((app) => app.routes.map((prefix) => ({ app, prefix })))
          .filter(({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`))
          .sort((a, b) => b.prefix.length - a.prefix.length)[0]?.app;
        if (owner?.id !== appId)
          return c.json({ code: "APP_UNAVAILABLE", message: capabilityMessages(getLocale(c)).appUnavailable({ appId }) }, 503);
        try {
          const appUrl = await (dependencies.appUrl ?? (() => settings.get<string>("app.url")))();
          return c.json(resolveCommandLink(appId, command, request.data.input, { returnTo: request.data.returnTo }, appUrl));
        } catch (error) {
          if (!(error instanceof z.ZodError) && !(error instanceof Error && error.message === "Command link is too large")) throw error;
          return c.json({ code: "VALIDATION_FAILED", message: capabilityMessages(getLocale(c)).inputSchemaMismatch }, 400);
        }
      },
    )
    .post(
      "/capabilities/v1/actions/:appId/:capabilityId/review",
      oauthScopeByOperation,
      describeRoute({
        tags: ["Capabilities"],
        summary: "Review one live app Action",
        description: "Resolves the optional read-only human review for an Action with the caller credential.",
        ...requiresAuth,
        responses: {
          200: jsonResponse(z.unknown(), "Capability Action review"),
          400: jsonResponse(CapabilityErrorSchema, "Invalid request"),
          401: jsonResponse(CapabilityErrorSchema, "Authentication required"),
          403: jsonResponse(CapabilityErrorSchema, "Insufficient OAuth scope"),
          404: jsonResponse(CapabilityErrorSchema, "Capability review not found"),
          409: jsonResponse(CapabilityErrorSchema, "Schema changed"),
          499: jsonResponse(CapabilityErrorSchema, "Request cancelled"),
          500: jsonResponse(CapabilityErrorSchema, "Capability review failed"),
          502: jsonResponse(CapabilityErrorSchema, "Invalid app response"),
          503: jsonResponse(CapabilityErrorSchema, "App unavailable"),
          504: jsonResponse(CapabilityErrorSchema, "App deadline exceeded"),
        },
      }),
      requireReadScope,
      async (c) =>
        withCapabilityRequestTimeout(c, "review", async () => {
          const locale = getLocale(c);
          const messages = capabilityMessages(locale);
          const body = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES);
          if (!body.ok) {
            const message = body.reason === "too_large" ? messages.requestTooLarge : messages.requestBodyJson;
            const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, message, 400);
            return capabilityJsonResponse(error.body, error.status);
          }
          const request = CapabilityInvocationRequestSchema.safeParse(body.data);
          if (!request.success) {
            const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, messages.requestInputOnly, 400);
            return capabilityJsonResponse(error.body, error.status);
          }
          return dispatchCapability({
            request: c.req.raw,
            kind: "actions",
            review: true,
            origin: "http",
            appId: c.req.param("appId") ?? "",
            capabilityId: c.req.param("capabilityId") ?? "",
            ...request.data,
            authority: auth.getAuthority(c),
            locale,
            dependencies,
          });
        }),
    )
    .post(
      "/capabilities/v1/:kind{queries|actions}/:appId/:capabilityId",
      oauthScopeByOperation,
      describeRoute({
        tags: ["Capabilities"],
        summary: "Invoke one live app capability",
        description: "Validates the live manifest and dispatches to the framework-owned app endpoint with the caller credential.",
        ...requiresAuth,
        responses: {
          200: jsonResponse(z.unknown(), "Capability result"),
          400: jsonResponse(CapabilityErrorSchema, "Invalid request"),
          401: jsonResponse(CapabilityErrorSchema, "Authentication required"),
          403: jsonResponse(CapabilityErrorSchema, "Insufficient OAuth scope"),
          404: jsonResponse(CapabilityErrorSchema, "Capability not found"),
          409: jsonResponse(CapabilityErrorSchema, "Schema changed"),
          429: jsonResponse(CapabilityErrorSchema, "Capability rate limited"),
          499: jsonResponse(CapabilityErrorSchema, "Request cancelled"),
          500: jsonResponse(CapabilityErrorSchema, "Capability execution failed"),
          502: jsonResponse(CapabilityErrorSchema, "Invalid app response"),
          503: jsonResponse(CapabilityErrorSchema, "App unavailable"),
          504: jsonResponse(CapabilityErrorSchema, "App deadline exceeded"),
        },
      }),
      requireInvocationScope,
      async (c) =>
        withCapabilityRequestTimeout(c, c.req.param("kind") === "queries" ? "query" : "action", async () => {
          const locale = getLocale(c);
          const messages = capabilityMessages(locale);
          const body = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES);
          if (!body.ok) {
            const message = body.reason === "too_large" ? messages.requestTooLarge : messages.requestBodyJson;
            const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, message, 400);
            return capabilityJsonResponse(error.body, error.status);
          }
          const request = CapabilityInvocationRequestSchema.safeParse(body.data);
          if (!request.success) {
            const error = errorResponse(CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, messages.requestInputOnly, 400);
            return capabilityJsonResponse(error.body, error.status);
          }

          return dispatchCapability({
            request: c.req.raw,
            kind: c.req.param("kind") as "queries" | "actions",
            origin: "http",
            appId: c.req.param("appId") ?? "",
            capabilityId: c.req.param("capabilityId") ?? "",
            ...request.data,
            authority: auth.getAuthority(c),
            locale,
            dependencies,
          });
        }),
    );
};

export type CapabilityApiType = ReturnType<typeof createCapabilityRoutes>;

/** Dependencies for the private runner bridge. Production uses the shared signed-app transport seam. */
export type CodeRunnerDispatchDependencies = {
  host: CodeBridgeHost;
  database?: (input: { claims: CodeRunTokenClaims; request: CodeDatabaseRequest; signal: AbortSignal }) => Promise<Response>;
  /** Core-only HTTP dispatcher; it must use the admitted mandate wrapper before any effect or secret insertion. */
  http?: (input: {
    claims: CodeRunTokenClaims;
    request: CodeHttpRequest;
    authority: CodeBridgeAuthority;
    ownOrigins: readonly string[];
    signal: AbortSignal;
  }) => Promise<Response>;
  dispatch?: CapabilityDispatchDependencies;
  appProof?: Parameters<typeof authenticateSignedAppRequest>[2];
  token?: CodeRunTokenVerifyOptions;
  /** Installation-owned public and internal origins, including registered application origins. */
  ownOrigins: () => Promise<readonly string[]>;
};

const codeBridgeError = (code: string, status: CodeBridgeRefusal["status"] = 200, capabilityStatus?: number) =>
  Response.json(
    { ok: false, error: { code, status: capabilityStatus ?? new CodeBridgeRefusal(code, status).errorStatus } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
const CodeSdkInvocationSchema = z
  .object({
    call: NormalizedCapabilityCallSchema,
    metadata: z.object({ idempotencyKey: CapabilityIdempotencyKeySchema.optional() }).strict(),
  })
  .strict();
/** Exact origins include scheme and effective port. Invalid/non-HTTPS URLs are never eligible for Code HTTP. */
export const codeHttpOriginAllowed = (url: string, ownOrigins: readonly string[]): boolean => {
  try {
    const canonical = (value: string) => {
      const parsed = new URL(value);
      parsed.hostname = parsed.hostname.replace(/\.+$/, "");
      return parsed;
    };
    const target = canonical(url);
    return (
      target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      !ownOrigins.some((origin) => canonical(origin).origin === target.origin)
    );
  } catch {
    return false;
  }
};
/**
 * Transport ingress for C4/C13. App proof authenticates the supervisor; the separate Core token
 * identifies its attempt. Neither is accepted alone, and client headers never supply authority.
 */
export const createCodeRunnerCallRoutes = (dependencies: CodeRunnerDispatchDependencies) =>
  new Hono().post(RUNNER_PATHS.call, async (c) => {
    c.header("Cache-Control", "no-store");
    // A runner key is shared by the fleet. Keep unsigned ingress protection, but
    // authenticated call admission belongs to the durable per-run/per-Code budgets.
    const signed = await authenticateSignedAppRequest(c, "identity:invoke", {
      admit: async (keyId, appId) =>
        appId === "runner"
          ? { limited: false, remaining: 0, resetIn: 0 }
          : ratelimit({ id: "app-bootstrap-key", limit: await bootstrapRateLimit() }).check(keyId),
      ...dependencies.appProof,
    });
    if (signed instanceof Response) return signed;
    if (signed.appId !== "runner") return codeBridgeError("code_runner_required", 403);
    try {
      const body = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES, c.req.raw.signal);
      const parsed = RunnerCallRequestSchema.safeParse(body.ok ? body.data : null);
      if (!parsed.success) return codeBridgeError("code_invalid_call", 400);
      const request = parsed.data;
      const claims = await verifyCodeRunToken(request.token, dependencies.token);
      if (!claims) return codeBridgeError("code_invalid_token", 403);
      if (claims.runId !== request.runId || claims.generation !== request.generation) return codeBridgeError("runner_lease_lost", 409);
      // Execution is bounded by the caller/run signal; the bootstrap transport budget must not truncate inference.
      setRequestTimeout(c, 240);
      if (["db.query", "db.exec", "db.batch"].includes(request.operation)) {
        return await dependencies.host.withCall(
          {
            claims,
            kind: "database",
            call: {
              capability: request.operation,
              target: null,
              refs: {},
              input: request.input,
            },
          },
          async () => {
            const input = request.input && typeof request.input === "object" && !Array.isArray(request.input) ? request.input : {};
            const parsed = CodeDatabaseRequestSchema.safeParse({ ...input, operation: request.operation });
            if (!parsed.success) return codeBridgeError("code_db_invalid");
            return dependencies.database
              ? dependencies.database({ claims, request: parsed.data, signal: c.req.raw.signal })
              : codeBridgeError("code_db_unavailable", 503);
          },
        );
      }
      // HTTP retains the same fencing and observations; only the admitted Core dispatcher may inject secrets.
      if (request.operation === "http.fetch") {
        return await dependencies.host.withCall(
          {
            claims,
            kind: "internet",
            call: {
              capability: "http.fetch",
              target: null,
              refs: {},
              input: request.input,
            },
          },
          async (authority) => {
            const http = CodeHttpRequestSchema.safeParse(request.input);
            const ownOrigins = [new URL(c.req.url).origin, ...(await dependencies.ownOrigins())];
            if (!http.success) return codeBridgeError("code_http_invalid_call");
            if (!codeHttpOriginAllowed(http.data.url, ownOrigins)) {
              authority.onRefusal?.("policy");
              return codeBridgeError("code_http_origin_forbidden");
            }
            return dependencies.http
              ? dependencies.http({ claims, request: http.data, authority, ownOrigins, signal: c.req.raw.signal })
              : codeBridgeError("code_operation_not_found");
          },
        );
      }
      return await dispatchCodeSdkCall({
        claims,
        invocation: request.input,
        operationId: request.operation,
        request: c.req.raw,
        dependencies,
      });
    } catch (error) {
      if (error instanceof CodeBridgeRefusal) return codeBridgeError(error.code, error.status);
      return codeBridgeError("code_bridge_unavailable", 503);
    } finally {
      setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
    }
  });

/** Core-only reusable bridge seam. Inputs must come from the verified runner or its signed Code invocation. */
export async function dispatchCodeSdkCall({
  claims,
  invocation,
  operationId,
  request,
  dependencies,
}: {
  claims: CodeRunTokenClaims;
  invocation: unknown;
  operationId: string;
  request: Request;
  dependencies: CodeRunnerDispatchDependencies;
}): Promise<Response> {
  const sdk = CodeSdkInvocationSchema.safeParse(invocation);
  if (!sdk.success || operationId !== sdk.data.call.capability) return codeBridgeError("code_invalid_call");
  const split = operationId.indexOf(".");
  const appId = operationId.slice(0, split);
  const capabilityId = operationId.slice(split + 1);
  const entry = await (dependencies.dispatch?.getCapability ?? getCapability)(appId);
  const query = entry?.manifest.queries.find((op) => op.localId === capabilityId);
  const action = entry?.manifest.actions.find((op) => op.localId === capabilityId);
  const operation = query ?? action;
  const kind = query ? "query" : "action";
  const policy = entry && kind === "action" ? capabilityActionPolicy(entry.manifest, capabilityId) : undefined;
  const objectInput = z.record(z.string(), z.unknown()).safeParse(sdk.data.call.input);
  const file =
    operation?.stream?.direction === "write" ? CodeFileRefSchema.safeParse(objectInput.success ? objectInput.data.file : null) : null;
  const call = file?.success
    ? {
        ...sdk.data.call,
        input: {
          ...(objectInput.success ? objectInput.data : {}),
          file: {
            ...(file.data.name ? { name: file.data.name } : {}),
            mediaType: file.data.mediaType,
            size: file.data.size,
          },
        },
      }
    : sdk.data.call;
  const continuation = codeFileBinding(claims);
  const execute = async (authority: CodeBridgeAuthority) => {
    const refusePolicy = (code: string) => {
      authority.onRefusal?.(codeBridgeLocalRefusalKind(code));
      return codeBridgeError(code);
    };
    if (!entry || !operation) return codeBridgeError("code_operation_not_found");
    if (capabilityId.startsWith("code.access.")) return refusePolicy("code_access_forbidden");
    if (operation.stream?.direction === "write" && !hasFileInput(operation.inputSchema)) return refusePolicy("code_stream_forbidden");
    if ("code" in operation && operation.code === false) return refusePolicy("code_disabled");
    if (("unattended" in operation && operation.unattended === false) || ("appOnly" in operation && operation.appOnly))
      return refusePolicy("code_unattended_forbidden");
    let source: Awaited<ReturnType<typeof inspectCodeStream>> | undefined;
    if (operation.stream?.direction === "write") {
      if (!file?.success) return codeBridgeError("code_file_invalid");
      try {
        source = await inspectCodeStream(file.data.id, continuation);
        if (
          source.stream.direction !== "read" ||
          source.stream.size !== file.data.size ||
          source.stream.mediaType !== file.data.mediaType ||
          source.stream.name !== file.data.name
        )
          return codeBridgeError("code_file_invalid");
      } catch (error) {
        if (error instanceof CodeBridgeRefusal) return codeBridgeError(error.code, error.status);
        return codeBridgeError("code_file_invalid");
      }
      if (source.stream.size > operation.stream.maxBytes) return codeBridgeError("code_file_size_limit");
      if (!authority.consumeFileRef) return codeBridgeError("code_bridge_unavailable");
      if (!(await authority.consumeFileRef(createHash("sha256").update(source.redemptionId).digest("hex"))))
        return codeBridgeError("code_file_spent");
    }
    let targetStatus: number | undefined;
    const headers = new Headers({ "Content-Type": "application/json" });
    if (sdk.data.metadata.idempotencyKey) headers.set("Idempotency-Key", sdk.data.metadata.idempotencyKey);
    const response = await dispatchCapability({
      request: new Request(request.url, { method: "POST", headers, signal: request.signal }),
      kind: kind === "query" ? "queries" : "actions",
      appId,
      capabilityId,
      target: call.target ?? undefined,
      refs: call.refs,
      input: call.input,
      continuation,
      origin: "app",
      codeRun: true,
      onUpstreamResponse: (status) => {
        targetStatus = status;
      },
      onUpstreamAttempt: authority.onReceiptCommitted,
      onReplay: authority.onReplay,
      workloadRun: claims.runId,
      workloadGeneration: claims.generation,
      callingAppId: "core",
      deadline: claims.exp * 1000,
      mandate: { mandateId: authority.mandateId, mandateRevision: authority.mandateRevision, ownerAppId: "core" },
      dependencies: {
        ...dependencies.dispatch,
        getCapability: async (id) => (id === appId ? entry : null),
        withMandateIssueAuthority: authority.withMandateIssueAuthority,
      },
    });
    let result = await readBoundedJson(response, CAPABILITY_MAX_RESULT_BYTES, request.signal);
    if (response.ok && operation.stream) {
      const offered = z.object({ stream: CapabilityStreamSchema }).safeParse(result.ok ? result.data : null);
      if (!offered.success) return codeBridgeError("code_file_unavailable");
      const targetStream = offered.data.stream;
      if (operation.stream.direction === "read") {
        return Response.json({
          ok: true,
          data: {
            id: targetStream.id,
            ...(targetStream.name ? { name: targetStream.name } : {}),
            mediaType: targetStream.mediaType,
            size: targetStream.size,
          },
        });
      }
      if (!source || !file?.success || targetStream.size !== source.stream.size || targetStream.mediaType !== source.stream.mediaType)
        return codeBridgeError("code_file_mismatch");
      const sourceCall = source.codeCall;
      let read: Response | undefined;
      const transferSignal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, claims.exp * 1000 - Date.now()))]);
      const transferRequest = (id: string, body?: ReadableStream<Uint8Array>) =>
        new Request(request.url, {
          method: "POST",
          headers: { "x-cloud-stream-id": id },
          body,
          signal: transferSignal,
          // @ts-expect-error Bun and Node stream request bodies use duplex.
          duplex: body ? "half" : undefined,
        });
      const transferDeps = (admitted: CodeBridgeAuthority) => ({
        ...dependencies.dispatch,
        continuation,
        code: {
          binding: continuation,
          mandate: {
            mandateId: admitted.mandateId,
            mandateRevision: admitted.mandateRevision,
            ownerAppId: admitted.ownerAppId,
          },
          runId: claims.runId,
        },
        withMandateIssueAuthority: admitted.withMandateIssueAuthority,
      });
      // Re-admit the actual source operation, including its current policy and resource access.
      const sourceEntry = await (dependencies.dispatch?.getCapability ?? getCapability)(source.appId);
      const admittedRead = await dependencies.host.withCall(
        {
          claims,
          call: sourceCall,
          kind: source.kind === "queries" ? "query" : "action",
          policy: source.kind === "actions" && sourceEntry ? capabilityActionPolicy(sourceEntry.manifest, source.capabilityId) : undefined,
        },
        async (sourceAuthority) => {
          read = await dispatchCapabilityStream(transferRequest(file.data.id), null, "read", transferDeps(sourceAuthority));
          return read.ok ? Response.json({ ok: true, data: null }) : codeBridgeError("code_file_source_refused");
        },
      );
      const readOutcome = z.object({ ok: z.boolean() }).safeParse(await admittedRead.clone().json());
      if (!readOutcome.success || !readOutcome.data.ok || !read?.ok || !read.body) {
        await read?.body?.cancel().catch(() => undefined);
        if (admittedRead.status === 409) return admittedRead;
        return codeBridgeError("code_file_source_refused");
      }
      try {
        const written = await dispatchCapabilityStream(transferRequest(targetStream.id, read.body), null, "write", transferDeps(authority));
        targetStatus = written.status;
        result = await readBoundedJson(written, CAPABILITY_MAX_RESULT_BYTES, transferSignal);
        if (!written.ok) {
          authority.onRefusal?.(codeBridgeDispatchRefusalKind("stream_failed", written.status));
          return codeBridgeError("code_file_target_refused", 200, written.status);
        }
      } finally {
        if (!read.body.locked) await read.body.cancel().catch(() => undefined);
      }
    }
    if (kind === "action" && result.ok && "idempotency" in operation) {
      const observed = z.object({ refs: z.array(z.object({ type: z.string(), id: z.string() })).default([]) }).safeParse(result.data);
      if (observed.success)
        authority.onEffect?.({
          forms: Object.fromEntries(
            (["de", "en"] as const).flatMap((locale) => {
              const form = resolveCapabilityActionWording(operation, entry.presentation, locale).result;
              return form ? [[locale, form]] : [];
            }),
          ),
          refs: observed.data.refs,
        });
    }
    const payload = z.object({ data: z.json(), page: CapabilityPageSchema.optional() }).safeParse(result.ok ? result.data : null);
    if (response.ok && payload.success) return Response.json({ ok: true, data: kind === "query" ? payload.data : payload.data.data });
    const failure = z.object({ code: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,127}$/) }).safeParse(result.ok ? result.data : null);
    const code = failure.success ? failure.data.code.toLowerCase() : "code_call_failed";
    authority.onRefusal?.(failure.success ? codeBridgeDispatchRefusalKind(code, targetStatus, call.capability) : "bridge");
    if (result.ok) authority.onFailure?.(result.data);
    return codeBridgeError(code, 200, response.status >= 400 && response.status <= 599 ? response.status : undefined);
  };
  return await dependencies.host.withCall({ claims, call, kind, policy }, execute, operation?.stream ? undefined : { receipt: "issuance" });
}
