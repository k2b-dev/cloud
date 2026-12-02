import { lazySync } from "../_internal/process-sync";
import type { EnvSettingStatus } from "../contracts/settings-env";
import { logger } from "./logging";

/** Written by the gateway router, read by gateway-ops: one owner, one declaration. */
const GATEWAY_RESOURCE_OWNER = "cloud";
const SNAPSHOT_TTL_MS = 90_000;
const TOPIC_ID = "cloud-gateway-telemetry";
const TOPIC_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Hard loss boundary for the 24h request-telemetry buffer (discard-old). */
const TOPIC_RETENTION_BYTES = 1024 * 1024 * 1024;
/** Whole envelope; events are a few hundred bytes with 200-char text bounds. */
const TOPIC_PAYLOAD_BYTES = 16 * 1024;
const TOPIC_TENANT = "default";
const DROP_LOG_INTERVAL_MS = 30_000;

const log = logger("gateway:telemetry");

export type GatewayRouteWarning = {
  appId: string;
  prefix: string;
  reason: string;
  detail?: string;
};

export type GatewayRouteSnapshotInput = {
  instanceId: string;
  /** Sanitized migration diagnostics; omitted by pre-migration gateways. */
  envSettings?: EnvSettingStatus[];
  baseUrl: string;
  startedAt: number;
  routeHash: string;
  routeWarnings: GatewayRouteWarning[];
  table: {
    version: number;
    builtAt: number;
    routeCount: number;
    routes: Array<{ prefix: string; appId: string }>;
  };
  stats: {
    totalRequests: number;
    noRouteCount: number;
    byApp: Map<string, { count: number; totalMs: number; errors: number }>;
    byRoute: Map<string, { count: number; errors: number; lastSeen: number }>;
  };
};

export type GatewayRouteSnapshot = {
  instanceId: string;
  /** Sanitized migration diagnostics; omitted by pre-migration gateways. */
  envSettings?: EnvSettingStatus[];
  baseUrl: string;
  startedAt: number;
  updatedAt: number;
  tableVersion: number;
  tableBuiltAt: number;
  routeCount: number;
  routeHash: string;
  routeWarnings: GatewayRouteWarning[];
  routes: Array<{ prefix: string; appId: string }>;
  stats: {
    totalRequests: number;
    noRouteCount: number;
    byApp: Array<{ appId: string; count: number; totalMs: number; errors: number }>;
    byRoute: Array<{ prefix: string; count: number; errors: number; lastSeen: number }>;
  };
};

/**
 * Response header an app uses to tell the gateway which route template it
 * matched (`/api/mail/mailboxes/:mailboxId`). Set by `middleware.runtime()`
 * / `middleware.observability()`, consumed and stripped by the gateway proxy.
 */
export const ROUTE_TEMPLATE_HEADER = "X-Route-Template";

export type GatewayTelemetryEvent = {
  v: 1;
  kind: "request";
  appId: string;
  routePrefix: string;
  /**
   * Matched route template, id segments collapsed and query string dropped.
   * `null` when neither the app nor the gateway fallback could derive one —
   * older rows predating this field read the same way.
   */
  pathTemplate: string | null;
  method: string;
  status: number;
  durationMs: number;
  /** A peer close (including an app idle timeout) does not establish that the app is unreachable. */
  errorKind:
    | "upstream_unavailable"
    | "upstream_connection_closed"
    | "upstream_timeout"
    | "gateway_resource_exhausted"
    | "unmatched_route"
    | null;
  occurredAt: string;
};

const snapshots = lazySync((sync) =>
  sync.ephemeral<GatewayRouteSnapshot>({
    id: "gateway-route-snapshots",
    owner: GATEWAY_RESOURCE_OWNER,
    // Preserve the existing bucket declaration across rolling upgrades; each write sets its lease.
    ttlMs: 30_000,
    maxValueBytes: 128_000,
  }),
);

// A lost hint is repaired by the gateway's 30-second durable domain reconciliation.
const domainChanges = lazySync((sync) =>
  sync.topic<null>({
    id: "cloud:gateway-domain-changes",
    owner: GATEWAY_RESOURCE_OWNER,
    retention: { maxAgeMs: 120_000, maxBytes: 1_048_576 },
    maxPayloadBytes: 2000,
  }),
);

export const notifyGatewayDomainsChanged = (): void => {
  void Promise.resolve()
    .then(() => domainChanges().publish({ tenantId: "default", data: null }))
    .catch((error) => {
      log.warn("Gateway domain notification failed; periodic reconciliation will repair it", { error: String(error) });
    });
};

export const watchGatewayDomainChanges = async (options: { signal: AbortSignal; onChange(): Promise<void> }): Promise<void> => {
  for await (const _event of domainChanges().live({ tenantId: "default", signal: options.signal })) await options.onChange();
};

export const buildGatewayRouteSnapshot = (input: GatewayRouteSnapshotInput): GatewayRouteSnapshot => ({
  instanceId: input.instanceId,
  ...(input.envSettings ? { envSettings: input.envSettings } : {}),
  baseUrl: input.baseUrl,
  startedAt: input.startedAt,
  updatedAt: Date.now(),
  tableVersion: input.table.version,
  tableBuiltAt: input.table.builtAt,
  routeCount: input.table.routeCount,
  routeHash: input.routeHash,
  routeWarnings: input.routeWarnings,
  routes: input.table.routes,
  stats: {
    totalRequests: input.stats.totalRequests,
    noRouteCount: input.stats.noRouteCount,
    byApp: [...input.stats.byApp.entries()].map(([appId, value]) => ({ appId, ...value })),
    byRoute: [...input.stats.byRoute.entries()].map(([prefix, value]) => ({ prefix, ...value })),
  },
});

export const publishGatewayRouteSnapshot = async (snapshot: GatewayRouteSnapshot): Promise<void> => {
  await snapshots().upsert({ key: `instances/${snapshot.instanceId}`, value: snapshot, ttlMs: SNAPSHOT_TTL_MS });
};

export const removeGatewayRouteSnapshot = async (instanceId: string): Promise<void> => {
  await snapshots().delete({ key: `instances/${instanceId}` });
};

export const listGatewayRouteSnapshots = async (): Promise<GatewayRouteSnapshot[]> => {
  const snap = await snapshots().snapshot({ prefix: "instances/" });
  return snap.entries.map((entry) => entry.value).sort((a, b) => a.instanceId.localeCompare(b.instanceId));
};

export const latestGatewayRouteSnapshot = async (): Promise<GatewayRouteSnapshot | null> => {
  const all = await listGatewayRouteSnapshots();
  return all.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
};

/**
 * Dead letters keep the event stream's limit. Gateway Ops leaves dead letters
 * when rollup writes fail; if they exceeded a lowered limit, this topic, and
 * with it Gateway Ops' start, would fail until they expired.
 */
export const gatewayTelemetryTopic = lazySync((sync) =>
  sync.topic<GatewayTelemetryEvent>({
    id: TOPIC_ID,
    owner: GATEWAY_RESOURCE_OWNER,
    retention: { maxAgeMs: TOPIC_RETENTION_MS, maxBytes: TOPIC_RETENTION_BYTES },
    maxPayloadBytes: TOPIC_PAYLOAD_BYTES,
  }),
);

export const GATEWAY_TELEMETRY_TENANT = TOPIC_TENANT;

const normalizeMethod = (method: string): string => method.toUpperCase().slice(0, 16);
const normalizeStatus = (status: number): number => (Number.isFinite(status) ? Math.max(0, Math.min(999, Math.round(status))) : 0);
const normalizeDuration = (durationMs: number): number => (Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0);
const normalizeText = (value: string, fallback: string): string => {
  const trimmed = value.trim();
  return (trimmed.length ? trimmed : fallback).slice(0, 200);
};

export const publishRequestTelemetry = (event: Omit<GatewayTelemetryEvent, "v" | "kind" | "occurredAt">): void => {
  const payload: GatewayTelemetryEvent = {
    v: 1,
    kind: "request",
    appId: normalizeText(event.appId, "unknown"),
    routePrefix: normalizeText(event.routePrefix, "(unknown)"),
    pathTemplate: event.pathTemplate ? normalizeText(event.pathTemplate, "(unknown)") : null,
    method: normalizeMethod(event.method),
    status: normalizeStatus(event.status),
    durationMs: normalizeDuration(event.durationMs),
    errorKind: event.errorKind,
    occurredAt: new Date().toISOString(),
  };

  void gatewayTelemetryTopic()
    .publish({
      tenantId: GATEWAY_TELEMETRY_TENANT,
      orderingKey: payload.appId,
      data: payload,
    })
    .catch((error) => {
      const now = Date.now();
      if (now - lastPublishErrorAt < DROP_LOG_INTERVAL_MS) return;
      lastPublishErrorAt = now;
      log.warn("Dropped gateway telemetry event", {
        appId: payload.appId,
        routePrefix: payload.routePrefix,
        error: error instanceof Error ? error.message : String(error),
      });
    });
};

let lastPublishErrorAt = 0;
