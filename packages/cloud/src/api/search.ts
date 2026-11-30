import { Hono, type MiddlewareHandler } from "hono";
import { describeRoute, resolver } from "hono-openapi";
import { readBoundedJson } from "../_internal/bounded-json";
import { resolveCapabilityManifestPresentation } from "../_internal/capabilities";
import { type listApps, listCapabilities } from "../_internal/registry";
import type { CapabilityRegistryEntry } from "../contracts";
import {
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_RESULT_BYTES,
  type CapabilityActionPolicy,
  type CapabilityAskReason,
  type CloudResourceView,
  capabilityActionPolicy,
  capabilityResultSchema,
  ErrorResponseSchema,
  UniversalSearchDataSchema,
} from "../contracts";
import { type AuthContext, auth, expectUserBackedActor, jsonResponse, preferredLocale, requiresAuth, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { logger } from "../services";
import { appAccessAuthority } from "../services/app-access";
import { discoverableAppEntries } from "../services/app-discovery";
import { invocationAuthorityFromRequest } from "../services/identity/invocation-authority";
import { searchInvocationOperation } from "../services/identity/invocation-operations";
import { normalizeInvocationRequestId, type signInvocationToken } from "../services/identity/invocation-token";
import { prepareFanoutIssuance } from "../services/identity/issue-invocation";
import { withActiveIdentitySigner } from "../services/identity/key-ring";
import { LOCALE_HEADER } from "../shared/locale";
import { ndjsonLine, ndjsonStream, ndjsonStreamHeaders, startBounded, waitWithin } from "./fanout";
import {
  SEARCH_STREAM_CONTENT_TYPE,
  type SearchItem,
  SearchItemSchema,
  type SearchProviderStatus,
  SearchQuerySchema,
  type SearchResponse,
  SearchResponseSchema,
  type SearchStreamLine,
  SearchStreamLineSchema,
} from "./search/schemas";
import { createSearchPreviewRoutes, type SearchPreviewDependencies } from "./search-preview";
import { createSearchRecentRoutes } from "./search-recent";

const log = logger("search");
const SearchProviderResultSchema = capabilityResultSchema(UniversalSearchDataSchema);

/**
 * Maximum items of the merged JSON response. A streamed search has no merged
 * list: each app's line carries at most that app's provider limit.
 */
const GLOBAL_RESULT_LIMIT = 30;
const PROVIDER_CONCURRENCY = 8;
const PROVIDER_TIMEOUT_MS = 8_000;

type HttpSearchProvider = {
  appId: string;
  appName: string;
  appIcon: string;
  appAccent?: string;
  endpoint: string;
  tags: string[];
  /** The first tag the Query declares: what its rows are, for the type filters of the search dialog. */
  facet?: string;
  scopeTypes: string[];
  typeIds: Set<string>;
  schemaHash: string;
};

/**
 * Discovers search providers from live capability manifests.
 * Only live apps with a Query that opts into Universal Search are included.
 */
const getSearchProviders = (entries: CapabilityRegistryEntry[]): HttpSearchProvider[] => {
  return entries.flatMap((entry) => {
    return entry.manifest.queries.flatMap((query) =>
      query.universalSearch
        ? [
            {
              appId: entry.appId,
              appName: entry.appName,
              appIcon: entry.appIcon,
              ...(entry.appAccent ? { appAccent: entry.appAccent } : {}),
              endpoint: `${entry.endpoint}/queries/${encodeURIComponent(query.localId)}`,
              tags: query.universalSearch.tags.flatMap((tag) => [tag.tag, ...(tag.aliases ?? [])]),
              facet: query.universalSearch.tags[0]?.tag.toLowerCase(),
              scopeTypes: (query.universalSearch.scopeTypes ?? []).map((type) => `${entry.appId}.${type}`),
              typeIds: new Set(entry.manifest.types.map((type) => `${entry.appId}.${type.localId}`)),
              schemaHash: query.schemaHash,
            },
          ]
        : [],
    );
  });
};

type SearchRouteDependencies = SearchPreviewDependencies & {
  listCapabilities?: () => Promise<CapabilityRegistryEntry[]>;
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  authenticate?: MiddlewareHandler<AuthContext>;
  listApps?: typeof listApps;
  signInvocation?: typeof signInvocationToken;
  prepareFanout?: typeof prepareFanoutIssuance;
  withActiveSigner?: typeof withActiveIdentitySigner;
};

type SearchResultActionInfo = { title: string; target: string; ask: CapabilityAskReason | undefined };

/**
 * Why Cloud asks before it runs an Action a person chose on a search result: its policy's reason; without a policy an
 * irreversible Action cannot be undone and an open-world one reaches others. A form the person sends is consent of its
 * own (#4784); a button is not, so every reason asks.
 */
const searchActionAsk = (
  policy: CapabilityActionPolicy | undefined,
  action: { destructive: boolean; openWorld: boolean },
): CapabilityAskReason | undefined =>
  policy ? ("ask" in policy ? policy.ask : undefined) : action.destructive ? "cannot_undo" : action.openWorld ? "sends" : undefined;

/** The result's Actions that its app declares on the result's type; anything else is left out with a warning. */
const searchResultActions = (
  appId: string,
  view: CloudResourceView,
  known: ReadonlyMap<string, SearchResultActionInfo>,
): SearchItem["actions"] => {
  const actions = (view.actions ?? []).flatMap((entry) => {
    const info = known.get(`${appId}.${entry.action}`);
    if (!info || info.target !== view.ref.type) {
      log.warn("Search result offers an Action its app does not declare on the result's type", { appId, action: entry.action });
      return [];
    }
    return [
      {
        action: entry.action,
        input: entry.input,
        label: entry.label ?? info.title,
        ...(entry.icon ? { icon: entry.icon } : {}),
        ...(entry.primary ? { primary: true as const } : {}),
        ...(info.ask ? { ask: info.ask } : {}),
      },
    ];
  });
  return actions.length ? actions : undefined;
};

/** Highest app-provided priority first; equal priorities keep the order the app ranked them in, such as newest first. */
const rankItems = (items: SearchItem[]) => items.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

/** The browser asks for a stream explicitly; every other client keeps the merged JSON response. */
const acceptsStream = (accept: string | undefined) =>
  accept?.split(",").some((type) => type.split(";")[0]?.trim().toLowerCase() === SEARCH_STREAM_CONTENT_TYPE) ?? false;

type AppOutcome = { appId: string; status: SearchProviderStatus; items: SearchItem[]; more: boolean; ms: number };

/**
 * Creates the global search route.
 * Discovers search providers from the capability registry and fetches results via HTTP,
 * authenticating each provider with an operation-bound invocation JWT.
 */
export const createSearchRoutes = (dependencies: SearchRouteDependencies = {}) => {
  const registry = dependencies.listCapabilities ?? listCapabilities;
  const fetchProvider = dependencies.fetch ?? globalThis.fetch;
  const router = new Hono<AuthContext>()
    .use("/search/*", noTransform())
    .route("/", createSearchPreviewRoutes(dependencies, PROVIDER_TIMEOUT_MS))
    .route("/", createSearchRecentRoutes({ authenticate: dependencies.authenticate }, PROVIDER_TIMEOUT_MS));
  return router.use(dependencies.authenticate ?? auth.requireRole("authenticated")).get(
    "/search",
    describeRoute({
      tags: ["Search"],
      summary: "Global search",
      description: "Searches across app providers discovered via the service registry with optional tag filters.",
      ...requiresAuth,
      responses: {
        200: {
          description:
            "Merged search results. With `Accept: application/x-ndjson`, one JSON line per app in the order the apps finish instead.",
          content: {
            "application/json": { schema: resolver(SearchResponseSchema) },
            [SEARCH_STREAM_CONTENT_TYPE]: { schema: resolver(SearchStreamLineSchema) },
          },
        },
        400: jsonResponse(ErrorResponseSchema, "Invalid query"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "User-backed actor required"),
        503: jsonResponse(ErrorResponseSchema, "Capability registry or invocation authority unavailable"),
      },
    }),
    v("query", SearchQuerySchema),
    async (c) => {
      expectUserBackedActor(c);

      const query = c.req.valid("query");
      const stream = acceptsStream(c.req.header("accept"));
      const requestId = normalizeInvocationRequestId(c.req.header("x-request-id"));
      const invocationAuthority = invocationAuthorityFromRequest(auth.getAuthority(c));
      // One request-wide budget covers resource access, signing and provider I/O.
      const providerDeadline = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
      // A client that stops reading a stream ends the search too.
      const streamCancelled = new AbortController();
      const fanoutSignal = AbortSignal.any([c.req.raw.signal, providerDeadline, streamCancelled.signal]);
      let entries: CapabilityRegistryEntry[];
      try {
        entries = await discoverableAppEntries(appAccessAuthority(c), await registry(), dependencies.listApps, { signal: fanoutSignal });
      } catch (error) {
        log.warn("Search capability registry unavailable", { error: error instanceof Error ? error.message : String(error) });
        return c.json(
          {
            code: CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable,
            message: "Capability registry is currently unavailable",
          },
          503,
        );
      }
      const providers = getSearchProviders(entries);
      const requestLocale = preferredLocale(c.req.raw.headers) ?? "en";
      // The type names in the reader's language: a row says what it is ("Message", "Note").
      const typeTitles = new Map<string, string>();
      // The Actions a result may offer: an app's own, on the result's type, in the reader's language, with the reason
      // Cloud asks before it runs one for the person.
      const resultActions = new Map<string, SearchResultActionInfo>();
      const apps = entries
        .flatMap((entry) => {
          const manifest = resolveCapabilityManifestPresentation(entry.manifest, entry.presentation, requestLocale);
          const queries = manifest.queries.filter((operation) => operation.universalSearch);
          if (!queries.length) return [];
          for (const type of manifest.types) typeTitles.set(`${entry.appId}.${type.localId}`, type.title);
          for (const action of manifest.actions)
            if (action.target && !action.stream)
              resultActions.set(`${entry.appId}.${action.localId}`, {
                title: action.title,
                target: `${entry.appId}.${action.target}`,
                ask: searchActionAsk(capabilityActionPolicy(entry.manifest, action.localId), action),
              });
          return [
            {
              id: entry.appId,
              name: entry.appName,
              icon: entry.appIcon,
              ...(entry.appAccent ? { accent: entry.appAccent } : {}),
              tags: [
                ...new Map(
                  queries.flatMap((operation) => (operation.universalSearch?.tags ?? []).map((tag) => [tag.tag, tag] as const)),
                ).values(),
              ],
            },
          ];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      const readableTypes = new Set(
        entries.flatMap((entry) => entry.manifest.types.filter((type) => type.reader).map((type) => `${entry.appId}.${type.localId}`)),
      );

      // Pre-filter providers by tag overlap. With no tags, every provider
      // runs (text-only search). With tags, only providers that own at least
      // one requested tag participate — saves fanout to apps that can't
      // contribute. Tags the user typed that no provider declares are
      // returned to the client so it can render a helpful empty state.
      const knownTags = new Set(providers.flatMap((p) => p.tags));
      const unsupportedTags = query.tag.filter((t) => !knownTags.has(t));
      const scope = query.scope_type && query.scope_id ? { type: query.scope_type, id: query.scope_id } : undefined;
      const appProviders = providers.filter(
        (provider) =>
          (!query.app || provider.appId === query.app) &&
          (!scope || provider.scopeTypes.includes(scope.type)) &&
          (!query.scope_tag || provider.tags.includes(query.scope_tag)),
      );
      if ((scope || query.scope_tag) && !appProviders.length)
        return c.json({ code: "INVALID_SEARCH_SCOPE", message: "Search scope is unavailable" }, 400);
      const active =
        query.tag.length === 0 ? appProviders : appProviders.filter((provider) => provider.tags.some((tag) => query.tag.includes(tag)));

      // Answers without a provider call: the catalog alone, or only unsupported tags.
      const answerWithoutProviders = (body: SearchResponse) =>
        stream
          ? new Response(
              [
                ndjsonLine({
                  type: "start",
                  query: body.query,
                  apps,
                  providers: [],
                  ...(body.unsupportedTags ? { unsupportedTags } : {}),
                } satisfies SearchStreamLine),
                ndjsonLine({ type: "done", status: "complete", count: 0 } satisfies SearchStreamLine),
              ].join(""),
              { headers: ndjsonStreamHeaders },
            )
          : c.json(body);

      if (query.q.length === 0 && query.tag.length === 0 && !query.app && !scope) {
        return answerWithoutProviders({ query: "", count: 0, items: [], apps });
      }

      if (query.tag.length > 0 && active.length === 0) {
        return answerWithoutProviders({ query: query.q, count: 0, items: [], apps, unsupportedTags });
      }

      // Single-provider queries get a larger sample for better local
      // ranking — the global slice below still caps the response. Capped
      // at GLOBAL_RESULT_LIMIT so a single app can saturate the response
      // but no more, unless the browser loads more with `limit`.
      // One app counts once, however many Queries it searches with.
      const effectiveProviderLimit =
        new Set(active.map((provider) => provider.appId)).size === 1
          ? (query.limit ?? Math.min(GLOBAL_RESULT_LIMIT, query.provider_limit * 3))
          : query.provider_limit;
      // Guard the whole issuance batch once, then reuse the prepared signer for
      // every target. This is one Postgres check per outer search request, not
      // one check per provider.
      let signedInvocations: PromiseSettledResult<Awaited<ReturnType<typeof signInvocationToken>>>[] | null = null;
      try {
        if (active.length > 0) {
          signedInvocations = await waitWithin(
            (dependencies.withActiveSigner ?? withActiveIdentitySigner)(
              "invocation",
              async (signer, db) => {
                const sign = await (dependencies.prepareFanout ?? prepareFanoutIssuance)(
                  { authority: invocationAuthority, callingAppId: "core", entries: active },
                  {
                    db,
                    groupsAdmin: signer.groupsAdmin,
                    signal: fanoutSignal,
                    registry: dependencies.listApps,
                    sign: dependencies.signInvocation,
                  },
                );
                return Promise.all(
                  startBounded(
                    active,
                    PROVIDER_CONCURRENCY,
                    (provider) =>
                      sign({
                        targetAppId: provider.appId,
                        operation: searchInvocationOperation,
                        schemaHash: provider.schemaHash,
                        requestId,
                        signer,
                        issuer: signer.issuer,
                      }),
                    fanoutSignal,
                  ),
                );
              },
              { signal: fanoutSignal, timeoutMs: PROVIDER_TIMEOUT_MS },
            ),
            fanoutSignal,
          );
        }
      } catch {
        log.warn("Search invocation authority unavailable", {
          reason: fanoutSignal.aborted ? "signing_deadline" : "signing_guard_failed",
        });
        return c.json(
          { code: CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable, message: "Search invocation authority is currently unavailable" },
          503,
        );
      }
      // One request-wide budget keeps latency flat as the number of apps grows.
      // Workers that have not started when the deadline expires fail fast on
      // the already-aborted signal instead of opening a fresh timeout window.
      const fanoutStarted = performance.now();
      const settled = startBounded(active, PROVIDER_CONCURRENCY, async (provider, index) => {
        // Scope tags to those this provider declared. Apps no longer need
        // their own gate — the framework guarantees they only see tags
        // they understand.
        const scopedTags = [...new Set([...(query.scope_tag ? [query.scope_tag] : []), ...query.tag])].filter((tag) =>
          provider.tags.includes(tag),
        );

        const headers = await (async () => {
          const signed = await signedInvocations?.[index];
          if (!signed || signed.status === "rejected") {
            throw signed?.reason ?? new Error("Resolved request authority is required for search invocation issuance");
          }
          return new Headers({
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${signed.value.token}`,
          });
        })();
        if (requestId) headers.set("x-request-id", requestId);
        for (const name of ["traceparent", "tracestate"] as const) {
          const value = c.req.header(name);
          if (value) headers.set(name, value);
        }
        const requestLocale = preferredLocale(c.req.raw.headers);
        if (requestLocale) headers.set(LOCALE_HEADER, requestLocale);
        headers.set("x-cloud-capability-schema-hash", provider.schemaHash);
        headers.set("x-cloud-invocation-operation", searchInvocationOperation);

        const res = await fetchProvider(provider.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            input: {
              query: query.q,
              tags: scopedTags,
              ...(scope ? { scope } : {}),
              // One row more than listed tells whether the app has more.
              limit: effectiveProviderLimit + 1,
            },
          }),
          signal: fanoutSignal,
        });

        if (!res.ok) {
          throw new Error(`Search provider ${provider.appId} returned ${res.status}`);
        }

        const parsedBody = await readBoundedJson(res, CAPABILITY_MAX_RESULT_BYTES);
        if (!parsedBody.ok) throw new Error(`Search provider ${provider.appId} returned invalid or oversized JSON`);
        const envelope = SearchProviderResultSchema.safeParse(parsedBody.data);
        if (!envelope.success) throw new Error(`Search provider ${provider.appId} returned an invalid capability result`);
        const results = envelope.data.data;
        const validItems: SearchItem[] = [];

        for (const view of results) {
          if (view.ref.type.startsWith(`${provider.appId}.`) && !provider.typeIds.has(view.ref.type)) {
            log.warn("Search capability returned an undeclared provider-owned resource type", {
              appId: provider.appId,
              type: view.ref.type,
            });
            continue;
          }
          const open = view.links.find((link) => link.rel === "open");
          if (!open) {
            log.warn("Search capability returned a resource without an open link", { appId: provider.appId, type: view.ref.type });
            continue;
          }
          const preview = view.links.find((link) => link.rel === "preview");
          const parsed = SearchItemSchema.safeParse({
            ref: view.ref,
            title: view.title,
            group: view.group,
            href: open.href,
            context: view.context,
            status: view.status,
            location: view.location,
            preview: view.preview,
            icon: view.icon,
            priority: view.priority,
            metadata: view.metadata,
            previewUrl: preview?.href,
            appId: provider.appId,
            appName: provider.appName,
            appIcon: provider.appIcon,
            appAccent: provider.appAccent,
            tag: provider.facet,
            typeName: typeTitles.get(view.ref.type),
            actions: searchResultActions(provider.appId, view, resultActions),
            readable: readableTypes.has(view.ref.type),
          });
          if (!parsed.success) {
            log.warn("Search provider returned invalid item", {
              appId: provider.appId,
              tags: query.tag,
              issues: parsed.error.issues.map((issue) => issue.message),
            });
            continue;
          }
          if (!query.require_reader || parsed.data.readable) validItems.push(parsed.data);
          if (validItems.length > effectiveProviderLimit) break;
        }

        return validItems;
      });

      // One outcome per app, when all of its Queries have finished. Multiple
      // focused Queries from one app must not buy that app a larger share.
      const appIds = [...new Set(active.map((provider) => provider.appId))];
      const outcomes = appIds.map(async (appId): Promise<AppOutcome> => {
        const results = await Promise.all(active.flatMap((provider, index) => (provider.appId === appId ? [settled[index]!] : [])));
        const failed = results.filter((result) => result.status === "rejected");
        for (const result of failed) {
          log.warn("Search provider failed", {
            appId,
            tags: query.tag,
            error: result.reason instanceof Error ? result.reason.message : String(result.reason),
          });
        }
        const found = rankItems(results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])));
        const items = found.slice(0, effectiveProviderLimit);
        const status = failed.length ? (providerDeadline.aborted ? "timeout" : "error") : items.length ? "ok" : "empty";
        return { appId, status, items, more: found.length > items.length, ms: Math.round(performance.now() - fanoutStarted) };
      });
      const failure = (outcome: AppOutcome) => outcome.status === "timeout" || outcome.status === "error";

      if (stream) {
        // A slow app never holds back the others: each line is written when its app finishes.
        return ndjsonStream<SearchStreamLine>({
          first: { type: "start", query: query.q, apps, providers: appIds, ...(unsupportedTags.length > 0 ? { unsupportedTags } : {}) },
          pending: outcomes.map((pending) =>
            pending.then(
              (outcome): SearchStreamLine => ({
                type: "provider",
                provider: outcome.appId,
                status: outcome.status,
                results: outcome.items,
                ...(outcome.more ? { more: true } : {}),
                ms: outcome.ms,
              }),
            ),
          ),
          last: (lines) => {
            const providerLines = lines.filter((line) => line.type === "provider");
            return {
              type: "done",
              status: providerLines.some((line) => line.status === "timeout" || line.status === "error") ? "partial" : "complete",
              count: providerLines.reduce((count, line) => count + line.results.length, 0),
            };
          },
          onCancel: () => streamCancelled.abort(),
        });
      }

      const finished = await Promise.all(outcomes);
      const items = rankItems(finished.flatMap((outcome) => outcome.items)).slice(0, GLOBAL_RESULT_LIMIT);
      const failedApps = finished.filter(failure).map((outcome) => outcome.appId);

      return c.json({
        query: query.q,
        count: items.length,
        items,
        apps,
        ...(unsupportedTags.length > 0 ? { unsupportedTags } : {}),
        ...(failedApps.length > 0 ? { failedApps } : {}),
      });
    },
  );
};

export type SearchApiType = ReturnType<typeof createSearchRoutes>;
