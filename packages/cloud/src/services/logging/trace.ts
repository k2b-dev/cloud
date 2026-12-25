import { createHash, randomBytes } from "node:crypto";
import type { JobContext, ScheduleContext, SyncEvent } from "@k2b/sync";
import { getProcessApplicationId } from "../../_internal/process-identity";
import type { PaginationParams } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { withoutRequestSql } from "../../runtime/request-sql";
import { escapeLikePattern, parsePgJsonRecord, toPgTextArray } from "../postgres";
import { type BackgroundLoop, registerBackgroundLoop, SYNC_SLOW_AFTER_MS } from "./background-loop-policy";
import { databaseErrorFacts, errorText } from "./database-error";
import { readQuery } from "./read";
import { isSensitiveMetadataKey, REDACTED, redactLinkTokens, redactMetadata } from "./redaction";
import { RUN_DURATION_BOUNDS, reportRunRollupError, runPercentile, runRollups } from "./run-rollups";
import { cleanupTraceStorage } from "./trace-retention";

export type TraceAttributeValue = string | number | boolean | null | undefined;
export type TraceAttributes = Record<string, TraceAttributeValue>;
export type TraceCategory = "job" | "schedule" | "backfill" | "ai" | "http" | "notification" | "sync" | "custom";
export type TraceSeverity = "debug" | "info" | "warn" | "error";
export type TraceSpanKind = "internal" | "server" | "client" | "producer" | "consumer";
export type TraceStatus = "unset" | "ok" | "error";

export type TraceContext = {
  traceId: string;
  spanId: string;
  traceparent: string;
};

export type TraceSpan = TraceContext & {
  spanKey: string | null;
  parentSpanId: string | null;
  name: string;
  source: string;
  appId: string | null;
  category: TraceCategory;
  kind: TraceSpanKind;
  status: TraceStatus;
  statusMessage: string | null;
  attributes: Record<string, unknown> | null;
  summary: Record<string, unknown> | null;
  eventCount: number;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  updatedAt: string;
};

export type TraceEvent = {
  id: string;
  traceId: string;
  spanId: string;
  name: string;
  severity: TraceSeverity;
  attributes: Record<string, unknown> | null;
  body: string | null;
  occurredAt: string;
};

export type TraceSummary = {
  total: number;
  totalWindow: number;
  running: number;
  succeededWindow: number;
  failedWindow: number;
  sources: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
};

export type TraceWindow = "10m" | "1h" | "12h" | "24h" | "7d" | "30d";

/**
 * A span open longer than this is treated as abandoned rather than running,
 * and a span that *closed* after longer than this is treated as anomalous
 * rather than slow.
 *
 * Both cases are real: a process that dies mid-run leaves an open span
 * forever, and a sweep that closes such spans later produces "runs" of
 * several days. Counting either as normal makes "running" report activity
 * that is not happening and drags duration percentiles far off the real
 * distribution, so both are separated out instead of silently averaged in.
 */
export const TRACE_STUCK_AFTER_MS = 60 * 60 * 1000;

export type TraceRunStats = {
  runs: number;
  sources: number;
  /** Open and started recently — genuinely in flight. */
  running: number;
  /** Open past the abandonment threshold — nothing is working on these. */
  stuck: number;
  /** Closed, but with a duration past the threshold; excluded from percentiles. */
  anomalous: number;
  succeeded: number;
  failed: number;
  errorRate: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  p99DurationMs: number | null;
};

export type TraceSourceGroup = {
  source: string;
  appId: string | null;
  categories: TraceCategory[];
  names: string[];
  runs: number;
  jobRuns: number;
  scheduleRuns: number;
  aiRuns: number;
  customRuns: number;
  running: number;
  stuck: number;
  anomalous: number;
  succeeded: number;
  failed: number;
  errorRate: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  p99DurationMs: number | null;
  /** Last successful completion, including minute-only runs. Trace counters above remain separate. */
  latestSuccessAt?: string;
  latestName: string | null;
  latestCategory: TraceCategory | null;
  latestStatus: TraceStatus | null;
  latestStartedAt: string | null;
  latestEndedAt: string | null;
  latestDurationMs: number | null;
};

export type TraceListFilter = {
  appId?: string;
  source?: string;
  sources?: string[];
  status?: TraceStatus;
  active?: boolean;
  category?: TraceCategory;
  attributeEquals?: TraceAttributes;
  search?: string;
  sinceHours?: number;
  sinceSeconds?: number;
  window?: TraceWindow;
  minDurationMs?: number;
};

export type TraceStartParams = {
  name: string;
  source: string;
  spanKey?: string;
  parent?: TraceContext;
  appId?: string;
  category?: TraceCategory;
  kind?: TraceSpanKind;
  attributes?: TraceAttributes | Record<string, unknown>;
  startedAt?: Date | number | string;
};

export type TraceRecordParams = {
  context?: TraceContext;
  spanKey?: string;
  name?: string;
  source?: string;
  appId?: string;
  category?: TraceCategory;
  kind?: TraceSpanKind;
  event: string;
  severity?: TraceSeverity;
  attributes?: TraceAttributes | Record<string, unknown>;
  body?: string;
  status?: TraceStatus;
  statusMessage?: string;
  summary?: Record<string, unknown>;
  occurredAt?: Date | number | string;
};

export type TraceEndParams = {
  context?: TraceContext;
  spanKey?: string;
  status?: TraceStatus;
  statusMessage?: string;
  summary?: Record<string, unknown>;
  endedAt?: Date | number | string;
};

export type TraceCompleteParams = TraceStartParams & {
  status?: TraceStatus;
  statusMessage?: string;
  summary?: Record<string, unknown>;
  endedAt?: Date | number | string;
};

export type TraceWithSpanOptions<T> = {
  summarize?: (result: T) => Record<string, unknown> | undefined;
  onError?: (error: unknown) => Record<string, unknown> | undefined;
};

type DbTraceSpanRow = {
  trace_id: string;
  span_id: string;
  span_key: string | null;
  parent_span_id: string | null;
  name: string;
  source: string;
  app_id: string | null;
  category: TraceCategory;
  kind: TraceSpanKind;
  status: TraceStatus;
  status_message: string | null;
  attributes: Record<string, unknown> | string | null;
  summary: Record<string, unknown> | string | null;
  event_count?: number;
  started_at: Date | string;
  ended_at: Date | string | null;
  duration_ms: number | string | null;
  updated_at: Date | string;
};

type DbTraceEventRow = {
  id: string | number;
  trace_id: string;
  span_id: string;
  name: string;
  severity: TraceSeverity;
  attributes: Record<string, unknown> | string | null;
  body: string | null;
  occurred_at: Date | string;
};

type DbTraceStatsRow = {
  runs: number;
  sources: number;
  running: number;
  stuck: number;
  anomalous: number;
  succeeded: number;
  failed: number;
  error_rate: number | string | null;
  avg_duration_ms: number | string | null;
  p95_duration_ms: number | string | null;
  p99_duration_ms: number | string | null;
};

type DbTraceSourceGroupRow = DbTraceStatsRow & {
  source: string;
  app_id: string | null;
  categories: TraceCategory[] | string | null;
  names: string[] | string | null;
  job_runs: number;
  schedule_runs: number;
  ai_runs: number;
  custom_runs: number;
  latest_name: string | null;
  latest_category: TraceCategory | null;
  latest_status: TraceStatus | null;
  latest_started_at: Date | string | null;
  latest_ended_at: Date | string | null;
  latest_duration_ms: number | string | null;
};

const MAX_TEXT_LENGTH = 2_000;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const MAX_JSON_DEPTH = 4;
const DEFAULT_SOURCE = "trace";
const TRACE_WINDOW_SECONDS: Record<TraceWindow, number> = {
  "10m": 10 * 60,
  "1h": 60 * 60,
  "12h": 12 * 60 * 60,
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
};

const normalizeDate = (value: Date | number | string | undefined): Date => {
  if (value instanceof Date) return value;
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return new Date();
};

const toIso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

const toNumberOrNull = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const toNumber = (value: number | string | null | undefined): number => toNumberOrNull(value) ?? 0;

const toStringArray = <T extends string>(value: T[] | string | null | undefined): T[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  return value
    .replace(/[{}]/g, "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean) as T[];
};

const randomHex = (bytes: number): string => randomBytes(bytes).toString("hex");

const hashHex = (value: string, bytes: number): string =>
  createHash("sha256")
    .update(value)
    .digest("hex")
    .slice(0, bytes * 2);

const contextFor = (traceId: string, spanId: string): TraceContext => ({
  traceId,
  spanId,
  traceparent: `00-${traceId}-${spanId}-01`,
});

const newContext = (spanKey?: string, parent?: TraceContext): TraceContext => {
  if (spanKey) return contextFor(hashHex(`trace:${spanKey}`, 16), hashHex(`span:${spanKey}`, 8));
  return contextFor(parent?.traceId ?? randomHex(16), randomHex(8));
};

const contextFromParams = (params: { context?: TraceContext; spanKey?: string }): TraceContext | null => {
  if (params.context) return params.context;
  if (params.spanKey) return newContext(params.spanKey);
  return null;
};

const sanitizeJson = (input: unknown, depth = 0): unknown => {
  const redacted = redactMetadata(input);
  if (redacted === null) return null;
  if (typeof redacted === "string") return redacted.length > MAX_TEXT_LENGTH ? `${redacted.slice(0, MAX_TEXT_LENGTH)}...` : redacted;
  if (typeof redacted === "number") return Number.isFinite(redacted) ? redacted : null;
  if (typeof redacted === "boolean") return redacted;
  if (typeof redacted === "bigint") return redacted.toString();
  if (redacted === undefined || typeof redacted === "function" || typeof redacted === "symbol") return null;
  if (depth >= MAX_JSON_DEPTH) return "[Max depth]";
  if (Array.isArray(redacted)) {
    const items = redacted.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeJson(item, depth + 1));
    if (redacted.length > MAX_ARRAY_ITEMS) items.push(`[${redacted.length - MAX_ARRAY_ITEMS} more]`);
    return items;
  }
  if (typeof redacted === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(redacted as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS);
    for (const [key, value] of entries) {
      out[key] = isSensitiveMetadataKey(key) ? REDACTED : sanitizeJson(value, depth + 1);
    }
    const extra = Object.keys(redacted as Record<string, unknown>).length - entries.length;
    if (extra > 0) out.__truncatedKeys = extra;
    return out;
  }
  return null;
};

const sanitizeRecord = (input: Record<string, unknown> | TraceAttributes | undefined): Record<string, unknown> | null => {
  if (!input) return null;
  const sanitized = sanitizeJson(input);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) return null;
  return sanitized as Record<string, unknown>;
};

const sanitizeAttributes = (input: Record<string, unknown> | TraceAttributes | undefined): Record<string, unknown> | null => {
  const record = sanitizeRecord(input);
  if (!record) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    } else {
      out[key] = JSON.stringify(value);
    }
  }
  return out;
};

const errorAttributes = (error: unknown): TraceAttributes => {
  const { message = errorText(error), ...database } = databaseErrorFacts(error) ?? {};
  return {
    ...(error instanceof Error ? { "exception.type": error.name || "Error" } : {}),
    "exception.message": message,
    ...Object.fromEntries(Object.entries(database).map(([field, value]) => [`db.${field}`, value])),
  };
};

const mapSpanRow = (row: DbTraceSpanRow): TraceSpan => {
  const context = contextFor(row.trace_id, row.span_id);
  return {
    ...context,
    spanKey: row.span_key,
    parentSpanId: row.parent_span_id,
    name: row.name,
    source: row.source,
    appId: row.app_id,
    category: row.category,
    kind: row.kind,
    status: row.status,
    statusMessage: row.status_message,
    attributes: parsePgJsonRecord(row.attributes),
    summary: parsePgJsonRecord(row.summary),
    eventCount: Number(row.event_count ?? 0),
    startedAt: toIso(row.started_at),
    endedAt: row.ended_at ? toIso(row.ended_at) : null,
    durationMs: toNumberOrNull(row.duration_ms),
    updatedAt: toIso(row.updated_at),
  };
};

const mapEventRow = (row: DbTraceEventRow): TraceEvent => ({
  id: String(row.id),
  traceId: row.trace_id,
  spanId: row.span_id,
  name: row.name,
  severity: row.severity,
  attributes: parsePgJsonRecord(row.attributes),
  body: row.body,
  occurredAt: toIso(row.occurred_at),
});

const mapStatsRow = (row: DbTraceStatsRow | undefined): TraceRunStats => ({
  runs: row?.runs ?? 0,
  sources: row?.sources ?? 0,
  running: row?.running ?? 0,
  stuck: row?.stuck ?? 0,
  anomalous: row?.anomalous ?? 0,
  succeeded: row?.succeeded ?? 0,
  failed: row?.failed ?? 0,
  errorRate: toNumber(row?.error_rate),
  avgDurationMs: toNumberOrNull(row?.avg_duration_ms),
  p95DurationMs: toNumberOrNull(row?.p95_duration_ms),
  p99DurationMs: toNumberOrNull(row?.p99_duration_ms),
});

const mapSourceGroupRow = (row: DbTraceSourceGroupRow): TraceSourceGroup => ({
  source: row.source,
  appId: row.app_id,
  categories: toStringArray(row.categories),
  names: toStringArray(row.names),
  runs: row.runs,
  jobRuns: row.job_runs,
  scheduleRuns: row.schedule_runs,
  aiRuns: row.ai_runs,
  customRuns: row.custom_runs,
  running: row.running,
  stuck: row.stuck,
  anomalous: row.anomalous,
  succeeded: row.succeeded,
  failed: row.failed,
  errorRate: toNumber(row.error_rate),
  avgDurationMs: toNumberOrNull(row.avg_duration_ms),
  p95DurationMs: toNumberOrNull(row.p95_duration_ms),
  p99DurationMs: toNumberOrNull(row.p99_duration_ms),
  latestName: row.latest_name,
  latestCategory: row.latest_category,
  latestStatus: row.latest_status,
  latestStartedAt: row.latest_started_at ? toIso(row.latest_started_at) : null,
  latestEndedAt: row.latest_ended_at ? toIso(row.latest_ended_at) : null,
  latestDurationMs: toNumberOrNull(row.latest_duration_ms),
});

const updateSpan = async (
  context: TraceContext,
  params: {
    status?: TraceStatus;
    statusMessage?: string;
    summary?: Record<string, unknown>;
    endedAt?: Date;
  },
): Promise<void> => {
  const summary = sanitizeRecord(params.summary);
  const summaryJson = summary ? JSON.stringify(summary) : null;
  const statusMessage = params.statusMessage ? String(sanitizeJson(params.statusMessage)) : null;
  await sql`
    UPDATE logging.trace_spans
    SET
      status = COALESCE(${params.status ?? null}::text, status),
      status_message = COALESCE(${statusMessage}::text, status_message),
      summary = CASE
        WHEN (${summaryJson}::text)::jsonb IS NULL THEN logging.trace_spans.summary
        ELSE COALESCE(logging.trace_spans.summary, '{}'::jsonb) || (${summaryJson}::text)::jsonb
      END,
      ended_at = COALESCE(${params.endedAt ?? null}, ended_at),
      duration_ms = CASE
        WHEN COALESCE(${params.endedAt ?? null}, ended_at) IS NULL THEN duration_ms
        ELSE GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(${params.endedAt ?? null}, ended_at) - started_at)) * 1000)
      END,
      updated_at = now()
    WHERE trace_id = ${context.traceId} AND span_id = ${context.spanId}
  `.catch((error: unknown) => console.error("[logging:trace] span update failed:", errorText(error)));
};

const start = async (params: TraceStartParams, preservePresentation = false): Promise<TraceContext> => {
  const deferred = params.spanKey ? deferredSyncRuns.get(params.spanKey) : undefined;
  if (deferred && !deferred.materialized) {
    if (!preservePresentation)
      deferred.params = { ...deferred.params, ...params, attributes: { ...deferred.params.attributes, ...params.attributes } };
    return newContext(params.spanKey);
  }
  const context = newContext(params.spanKey, params.parent);
  const attributes = sanitizeAttributes(params.attributes);
  const attributesJson = attributes ? JSON.stringify(attributes) : null;
  const startedAt = normalizeDate(params.startedAt);
  const [stored] = await sql<Array<{ trace_id: string; span_id: string }>>`
    INSERT INTO logging.trace_spans (
      trace_id,
      span_id,
      span_key,
      parent_span_id,
      name,
      source,
      app_id,
      category,
      kind,
      status,
      attributes,
      started_at,
      updated_at
    )
    VALUES (
      ${context.traceId},
      ${context.spanId},
      ${params.spanKey ? redactLinkTokens(params.spanKey) : null},
      ${params.parent?.spanId ?? null},
      ${redactLinkTokens(params.name)},
      ${redactLinkTokens(params.source)},
      ${params.appId ?? null},
      ${params.category ?? "custom"},
      ${params.kind ?? "internal"},
      'unset',
      (${attributesJson}::text)::jsonb,
      ${startedAt},
      now()
    )
    ON CONFLICT (trace_id, span_id) DO UPDATE
    SET
      span_key = COALESCE(logging.trace_spans.span_key, EXCLUDED.span_key),
      parent_span_id = COALESCE(logging.trace_spans.parent_span_id, EXCLUDED.parent_span_id),
      name = CASE WHEN ${preservePresentation} THEN logging.trace_spans.name ELSE EXCLUDED.name END,
      source = CASE WHEN ${preservePresentation} THEN logging.trace_spans.source ELSE EXCLUDED.source END,
      app_id = COALESCE(EXCLUDED.app_id, logging.trace_spans.app_id),
      category = CASE WHEN ${preservePresentation} THEN logging.trace_spans.category ELSE EXCLUDED.category END,
      kind = CASE WHEN ${preservePresentation} THEN logging.trace_spans.kind ELSE EXCLUDED.kind END,
      attributes = COALESCE(logging.trace_spans.attributes, '{}'::jsonb) || COALESCE(EXCLUDED.attributes, '{}'::jsonb),
      started_at = LEAST(logging.trace_spans.started_at, EXCLUDED.started_at),
      status = CASE WHEN ${preservePresentation} THEN 'unset' ELSE logging.trace_spans.status END,
      ended_at = CASE WHEN ${preservePresentation} THEN NULL ELSE logging.trace_spans.ended_at END,
      duration_ms = CASE WHEN ${preservePresentation} THEN NULL ELSE logging.trace_spans.duration_ms END,
      updated_at = now()
    RETURNING trace_id, span_id
  `.catch((error: unknown) => {
    console.error("[logging:trace] span start failed:", errorText(error));
    return [];
  });
  return stored ? contextFor(stored.trace_id, stored.span_id) : context;
};

/**
 * Persists a span whose complete lifecycle is already known. Hot request paths
 * can retain exact tracing without a start/update round-trip pair.
 */
const complete = async (params: TraceCompleteParams, preservePresentation = false): Promise<TraceContext> => {
  const deferred = params.spanKey ? deferredSyncRuns.get(params.spanKey) : undefined;
  if (deferred && !deferred.materialized && !preservePresentation) {
    deferred.params = { ...deferred.params, ...params, attributes: { ...deferred.params.attributes, ...params.attributes } };
    deferred.summary = { ...deferred.summary, ...params.summary };
    if (params.status !== "error") return newContext(params.spanKey);
    await materializeSyncRun(params.spanKey!);
  }
  const context = newContext(params.spanKey, params.parent);
  const attributes = sanitizeAttributes(params.attributes);
  const summary = sanitizeRecord(params.summary);
  const attributesJson = attributes ? JSON.stringify(attributes) : null;
  const summaryJson = summary ? JSON.stringify(summary) : null;
  const statusMessage = params.statusMessage ? String(sanitizeJson(params.statusMessage)) : null;
  const startedAt = normalizeDate(params.startedAt);
  const endedAt = normalizeDate(params.endedAt);
  const [stored] = await sql<Array<{ trace_id: string; span_id: string }>>`
    INSERT INTO logging.trace_spans (
      trace_id,
      span_id,
      span_key,
      parent_span_id,
      name,
      source,
      app_id,
      category,
      kind,
      status,
      status_message,
      attributes,
      summary,
      started_at,
      ended_at,
      duration_ms,
      updated_at
    )
    VALUES (
      ${context.traceId},
      ${context.spanId},
      ${params.spanKey ? redactLinkTokens(params.spanKey) : null},
      ${params.parent?.spanId ?? null},
      ${redactLinkTokens(params.name)},
      ${redactLinkTokens(params.source)},
      ${params.appId ?? null},
      ${params.category ?? "custom"},
      ${params.kind ?? "internal"},
      ${params.status ?? "ok"},
      ${statusMessage},
      (${attributesJson}::text)::jsonb,
      (${summaryJson}::text)::jsonb,
      ${startedAt},
      ${endedAt},
      GREATEST(0, EXTRACT(EPOCH FROM (${endedAt}::timestamptz - ${startedAt}::timestamptz)) * 1000),
      now()
    )
    ON CONFLICT (trace_id, span_id) DO UPDATE
    SET
      span_key = COALESCE(logging.trace_spans.span_key, EXCLUDED.span_key),
      parent_span_id = COALESCE(logging.trace_spans.parent_span_id, EXCLUDED.parent_span_id),
      name = CASE WHEN ${preservePresentation} THEN logging.trace_spans.name ELSE EXCLUDED.name END,
      source = CASE WHEN ${preservePresentation} THEN logging.trace_spans.source ELSE EXCLUDED.source END,
      app_id = COALESCE(EXCLUDED.app_id, logging.trace_spans.app_id),
      category = CASE WHEN ${preservePresentation} THEN logging.trace_spans.category ELSE EXCLUDED.category END,
      kind = CASE WHEN ${preservePresentation} THEN logging.trace_spans.kind ELSE EXCLUDED.kind END,
      status = EXCLUDED.status,
      status_message = EXCLUDED.status_message,
      attributes = COALESCE(logging.trace_spans.attributes, '{}'::jsonb) || COALESCE(EXCLUDED.attributes, '{}'::jsonb),
      summary = COALESCE(logging.trace_spans.summary, '{}'::jsonb) || COALESCE(EXCLUDED.summary, '{}'::jsonb),
      started_at = LEAST(logging.trace_spans.started_at, EXCLUDED.started_at),
      ended_at = GREATEST(logging.trace_spans.ended_at, EXCLUDED.ended_at),
      duration_ms = GREATEST(
        0,
        EXTRACT(EPOCH FROM (GREATEST(logging.trace_spans.ended_at, EXCLUDED.ended_at) - LEAST(logging.trace_spans.started_at, EXCLUDED.started_at))) * 1000
      ),
      updated_at = now()
    RETURNING trace_id, span_id
  `.catch((error: unknown) => {
    console.error("[logging:trace] completed span write failed:", errorText(error));
    return [];
  });
  return stored ? contextFor(stored.trace_id, stored.span_id) : context;
};

const record = async (params: TraceRecordParams, preservePresentation = false): Promise<TraceContext> => {
  const deferredKey = params.spanKey ?? (params.context ? deferredSyncContexts.get(params.context.spanId) : undefined);
  if (deferredKey) await materializeSyncRun(deferredKey);
  const standalone = !params.context && !params.spanKey;
  const context =
    params.context ??
    (await start(
      {
        name: params.name ?? params.event,
        source: params.source ?? DEFAULT_SOURCE,
        spanKey: params.spanKey,
        appId: params.appId,
        category: params.category ?? "custom",
        kind: params.kind ?? "internal",
        startedAt: params.occurredAt,
      },
      preservePresentation,
    ));
  const occurredAt = normalizeDate(params.occurredAt);
  const attributes = sanitizeAttributes(params.attributes);
  const attributesJson = attributes ? JSON.stringify(attributes) : null;
  const body = params.body ? String(sanitizeJson(params.body)) : null;
  await sql`
    INSERT INTO logging.trace_events (trace_id, span_id, name, severity, attributes, body, occurred_at)
    VALUES (
      ${context.traceId},
      ${context.spanId},
      ${redactLinkTokens(params.event)},
      ${params.severity ?? "info"},
      (${attributesJson}::text)::jsonb,
      ${body},
      ${occurredAt}
    )
  `.catch((error: unknown) => console.error("[logging:trace] event write failed:", errorText(error)));
  if (params.status || params.statusMessage || params.summary) {
    await updateSpan(context, { status: params.status, statusMessage: params.statusMessage, summary: params.summary });
  }
  if (standalone) await end({ context, status: params.status ?? "unset", summary: params.summary, endedAt: occurredAt });
  return context;
};

const end = async (params: TraceEndParams): Promise<void> => {
  // An application may attach a summary immediately after Sync emits start.
  // Wait for that queued insert before updating the same deterministic span.
  if (params.spanKey) await pendingSyncWrites.get(params.spanKey);
  const context = contextFromParams(params);
  if (!context) return;
  const deferredKey = params.spanKey ?? deferredSyncContexts.get(context.spanId);
  const deferred = deferredKey ? deferredSyncRuns.get(deferredKey) : undefined;
  if (deferred && !deferred.materialized) {
    deferred.summary = { ...deferred.summary, ...params.summary };
    if (params.status !== "error") return;
    await materializeSyncRun(deferredKey!);
  }
  await updateSpan(context, {
    status: params.status ?? "ok",
    statusMessage: params.statusMessage,
    summary: params.summary,
    endedAt: normalizeDate(params.endedAt),
  });
};

const withSpan = async <T>(
  params: TraceStartParams,
  fn: (span: TraceContext) => Promise<T> | T,
  options?: TraceWithSpanOptions<T>,
): Promise<T> => {
  const span = await start(params);
  try {
    const result = await fn(span);
    await end({ context: span, status: "ok", summary: options?.summarize?.(result) });
    return result;
  } catch (error) {
    await record({ context: span, event: "exception", severity: "error", attributes: errorAttributes(error) });
    await end({ context: span, status: "error", statusMessage: errorText(error), summary: options?.onError?.(error) });
    throw error;
  }
};

const normalizeSinceHours = (sinceHours: number | undefined): number | null =>
  Number.isFinite(sinceHours) && sinceHours && sinceHours > 0 ? Math.trunc(sinceHours) : null;

const normalizeSinceSeconds = (filter: TraceListFilter | undefined): number | null => {
  if (Number.isFinite(filter?.sinceSeconds) && filter?.sinceSeconds && filter.sinceSeconds > 0) return Math.trunc(filter.sinceSeconds);
  if (filter?.window) return TRACE_WINDOW_SECONDS[filter.window];
  const sinceHours = normalizeSinceHours(filter?.sinceHours);
  return (sinceHours ?? 24) * 60 * 60;
};

const normalizeMinDurationMs = (value: number | undefined): number | null =>
  Number.isFinite(value) && value && value > 0 ? Math.trunc(value) : null;

const normalizeLimit = (limit: number | undefined): number => Math.min(Math.max(Math.trunc(limit ?? 50), 1), 200);

const traceConditions = (filter: TraceListFilter | undefined) => {
  const conditions = [sql`TRUE`];
  const searchPattern = filter?.search ? `%${escapeLikePattern(filter.search)}%` : null;
  const sources = filter?.sources?.map((value) => value.trim()).filter(Boolean);
  const sourceList = sources && sources.length > 0 ? toPgTextArray([...new Set(sources)]) : null;
  const sinceSeconds = normalizeSinceSeconds(filter);
  const minDurationMs = normalizeMinDurationMs(filter?.minDurationMs);
  const attributeEquals = sanitizeAttributes(filter?.attributeEquals);

  if (filter?.appId) conditions.push(sql`s.app_id = ${filter.appId}`);
  if (filter?.source) conditions.push(sql`s.source = ${filter.source}`);
  if (sourceList && !filter?.source) conditions.push(sql`s.source = ANY(${sourceList}::text[])`);
  if (filter?.status) conditions.push(sql`s.status = ${filter.status}`);
  if (filter?.active === true) conditions.push(sql`s.ended_at IS NULL`);
  if (filter?.active === false) conditions.push(sql`s.ended_at IS NOT NULL`);
  if (filter?.category) conditions.push(sql`s.category = ${filter.category}`);
  if (attributeEquals && Object.keys(attributeEquals).length > 0) {
    conditions.push(sql`s.attributes @> (${JSON.stringify(attributeEquals)}::text)::jsonb`);
  }
  if (sinceSeconds) conditions.push(sql`s.started_at >= now() - (${sinceSeconds}::int * INTERVAL '1 second')`);
  if (minDurationMs) conditions.push(sql`s.duration_ms IS NOT NULL AND s.duration_ms > ${minDurationMs}`);
  if (searchPattern) {
    conditions.push(sql`(
      s.name ILIKE ${searchPattern} ESCAPE '\'
      OR s.source ILIKE ${searchPattern} ESCAPE '\'
      OR COALESCE(s.app_id, '') ILIKE ${searchPattern} ESCAPE '\'
      OR COALESCE(s.span_key, '') ILIKE ${searchPattern} ESCAPE '\'
    )`);
  }

  return conditions;
};

const traceWhere = (filter: TraceListFilter | undefined) =>
  traceConditions(filter).reduce((acc, condition) => sql`${acc} AND ${condition}`);

// A one-hour stuck threshold needs at least a day of history even when the
// activity window is shorter. Keep the lookback bounded for abandoned runs.
const stuckWhere = (filter: TraceListFilter | undefined) =>
  sql`${traceWhere({
    ...filter,
    window: undefined,
    sinceHours: undefined,
    sinceSeconds: Math.max(normalizeSinceSeconds(filter) ?? 86400, 86400),
  })} AND s.ended_at IS NULL AND s.started_at < now() - (${TRACE_STUCK_AFTER_MS}::bigint * INTERVAL '1 millisecond')`;
const countStuckBySource = async (filter: TraceListFilter | undefined) => {
  const rows = await readQuery(
    (db) => db<{ source: string; count: number }[]>`
    SELECT s.source, count(*)::int AS count FROM logging.trace_spans s WHERE ${stuckWhere(filter)} GROUP BY s.source
  `,
  );
  return new Map(rows.map((row) => [row.source, row.count]));
};

const list = async (
  pagination: PaginationParams,
  options?: {
    filter?: TraceListFilter;
  },
): Promise<{ spans: TraceSpan[]; total: number }> => {
  const { offset, perPage } = pagination;
  const where = traceWhere(options?.filter);
  const [countRows, dataRows] = await Promise.all([
    readQuery(
      (db) => db<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM logging.trace_spans s
      WHERE ${where}
    `,
    ),
    readQuery(
      (db) => db<DbTraceSpanRow[]>`
      SELECT
        s.*,
        (
          SELECT COUNT(*)::int
          FROM logging.trace_events e
          WHERE e.trace_id = s.trace_id AND e.span_id = s.span_id
        ) AS event_count
      FROM logging.trace_spans s
      WHERE ${where}
      ORDER BY COALESCE(s.ended_at, s.updated_at, s.started_at) DESC, s.trace_id DESC, s.span_id DESC
      LIMIT ${perPage} OFFSET ${offset}
    `,
    ),
  ]);

  return { spans: dataRows.map(mapSpanRow), total: countRows[0]?.count ?? 0 };
};

const getSpan = async (params: { traceId: string; spanId: string }): Promise<TraceSpan | null> => {
  const rows = await readQuery(
    (db) => db<DbTraceSpanRow[]>`
    SELECT
      s.*,
      (
        SELECT COUNT(*)::int
        FROM logging.trace_events e
        WHERE e.trace_id = s.trace_id AND e.span_id = s.span_id
      ) AS event_count
    FROM logging.trace_spans s
    WHERE s.trace_id = ${params.traceId} AND s.span_id = ${params.spanId}
    LIMIT 1
  `,
  );
  return rows[0] ? mapSpanRow(rows[0]) : null;
};

const stats = async (options?: { filter?: TraceListFilter }): Promise<TraceRunStats> => {
  const where = traceWhere(options?.filter);
  const [row] = await readQuery(
    (db) => db<DbTraceStatsRow[]>`
    SELECT
      COUNT(*)::int AS runs,
      COUNT(DISTINCT s.source)::int AS sources,
      COUNT(*) FILTER (WHERE s.ended_at IS NULL AND s.started_at >= now() - (${TRACE_STUCK_AFTER_MS}::bigint * INTERVAL '1 millisecond'))::int AS running,
        COUNT(*) FILTER (WHERE s.ended_at IS NULL AND s.started_at < now() - (${TRACE_STUCK_AFTER_MS}::bigint * INTERVAL '1 millisecond'))::int AS stuck,
        COUNT(*) FILTER (WHERE s.duration_ms > ${TRACE_STUCK_AFTER_MS})::int AS anomalous,
      COUNT(*) FILTER (WHERE s.status = 'ok')::int AS succeeded,
      COUNT(*) FILTER (WHERE s.status = 'error')::int AS failed,
      COALESCE(ROUND((COUNT(*) FILTER (WHERE s.status = 'error'))::numeric * 100 / NULLIF(COUNT(*), 0), 2), 0)::float AS error_rate,
      (AVG(s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS avg_duration_ms,
      (percentile_cont(0.95) WITHIN GROUP (ORDER BY s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS p95_duration_ms,
      (percentile_cont(0.99) WITHIN GROUP (ORDER BY s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS p99_duration_ms
    FROM logging.trace_spans s
    WHERE ${where}
  `,
  );
  const stuck = await countStuckBySource(options?.filter);
  return { ...mapStatsRow(row), stuck: [...stuck.values()].reduce((total, count) => total + count, 0) };
};

const sourceGroups = async (options?: { filter?: TraceListFilter }): Promise<TraceSourceGroup[]> => {
  const where = traceWhere(options?.filter);
  const rows = await readQuery(
    (db) => db<DbTraceSourceGroupRow[]>`
    WITH grouped AS (
      SELECT
        s.source,
        (array_remove(array_agg(DISTINCT s.app_id), NULL))[1] AS app_id,
        array_agg(DISTINCT s.category ORDER BY s.category)::text[] AS categories,
        array_agg(DISTINCT s.name ORDER BY s.name)::text[] AS names,
        COUNT(*)::int AS runs,
        COUNT(DISTINCT s.source)::int AS sources,
        COUNT(*) FILTER (WHERE s.category = 'job')::int AS job_runs,
        COUNT(*) FILTER (WHERE s.category = 'schedule')::int AS schedule_runs,
        COUNT(*) FILTER (WHERE s.category = 'ai')::int AS ai_runs,
        COUNT(*) FILTER (WHERE s.category = 'custom')::int AS custom_runs,
        COUNT(*) FILTER (WHERE s.ended_at IS NULL AND s.started_at >= now() - (${TRACE_STUCK_AFTER_MS}::bigint * INTERVAL '1 millisecond'))::int AS running,
        COUNT(*) FILTER (WHERE s.ended_at IS NULL AND s.started_at < now() - (${TRACE_STUCK_AFTER_MS}::bigint * INTERVAL '1 millisecond'))::int AS stuck,
        COUNT(*) FILTER (WHERE s.duration_ms > ${TRACE_STUCK_AFTER_MS})::int AS anomalous,
        COUNT(*) FILTER (WHERE s.status = 'ok')::int AS succeeded,
        COUNT(*) FILTER (WHERE s.status = 'error')::int AS failed,
        COALESCE(ROUND((COUNT(*) FILTER (WHERE s.status = 'error'))::numeric * 100 / NULLIF(COUNT(*), 0), 2), 0)::float AS error_rate,
        (AVG(s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS avg_duration_ms,
        (percentile_cont(0.95) WITHIN GROUP (ORDER BY s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS p95_duration_ms,
        (percentile_cont(0.99) WITHIN GROUP (ORDER BY s.duration_ms) FILTER (WHERE s.duration_ms IS NOT NULL AND s.duration_ms <= ${TRACE_STUCK_AFTER_MS}))::float AS p99_duration_ms,
        (array_agg(s.name ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_name,
        (array_agg(s.category ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_category,
        (array_agg(s.status ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_status,
        (array_agg(s.started_at ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_started_at,
        (array_agg(s.ended_at ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_ended_at,
        (array_agg(s.duration_ms ORDER BY s.started_at DESC, s.updated_at DESC))[1] AS latest_duration_ms
      FROM logging.trace_spans s
      WHERE ${where}
      GROUP BY s.source
    )
    SELECT *
    FROM grouped
    ORDER BY
      (latest_ended_at IS NULL) DESC,
      (latest_status = 'error') DESC,
      error_rate DESC,
      p99_duration_ms DESC NULLS LAST,
      runs DESC,
      source ASC
  `,
  );
  const stuckBySource = await countStuckBySource(options?.filter);
  const groups = new Map(rows.map((row) => [row.source, { ...mapSourceGroupRow(row), stuck: stuckBySource.get(row.source) ?? 0 }]));
  const successes = await readQuery(
    (db) => db<Array<{ source: string; app_id: string; categories: TraceCategory[]; names: string[]; latest: Date }>>`
    SELECT source, (array_agg(DISTINCT app_id))[1] AS app_id, array_agg(DISTINCT category)::text[] AS categories,
      array_agg(DISTINCT name)::text[] AS names, MAX(last_ended_at) AS latest
    FROM logging.run_minutes WHERE ${successMinuteWhere(options?.filter)} GROUP BY source`,
  );
  const filter = options?.filter;
  const includeMinuteOnly = !filter?.active && filter?.status !== "error" && !filter?.minDurationMs && !filter?.attributeEquals;
  for (const success of successes) {
    let group = groups.get(success.source);
    if (!group && includeMinuteOnly) {
      group = {
        ...mapStatsRow(undefined),
        source: success.source,
        appId: success.app_id || null,
        categories: success.categories,
        names: success.names,
        jobRuns: 0,
        scheduleRuns: 0,
        aiRuns: 0,
        customRuns: 0,
        latestName: success.names[0] ?? null,
        latestCategory: success.categories[0] ?? null,
        latestStatus: null,
        latestStartedAt: null,
        latestEndedAt: null,
        latestDurationMs: null,
      };
      groups.set(success.source, group);
    }
    if (group) group.latestSuccessAt = toIso(success.latest);
  }
  return [...groups.values()];
};

const events = async (params: { traceId: string; spanId?: string; limit?: number }): Promise<TraceEvent[]> => {
  const limit = normalizeLimit(params.limit);
  const rows = await readQuery(
    (db) => db<DbTraceEventRow[]>`
    SELECT id, trace_id, span_id, name, severity, attributes, body, occurred_at
    FROM logging.trace_events
    WHERE trace_id = ${params.traceId}
      AND (${params.spanId ?? null}::text IS NULL OR span_id = ${params.spanId ?? null})
    ORDER BY occurred_at ASC, id ASC
    LIMIT ${limit}
  `,
  );
  return rows.map(mapEventRow);
};

const sources = async (): Promise<string[]> => {
  const rows = await readQuery(
    (db) => db<{ source: string }[]>`
    SELECT DISTINCT source FROM logging.trace_spans WHERE started_at >= now() - INTERVAL '24 hours' ORDER BY source
  `,
  );
  return rows.map((row) => row.source);
};

const summary = async (options?: { sinceHours?: number }): Promise<TraceSummary> => {
  const sinceHours = normalizeSinceHours(options?.sinceHours) ?? 24;
  const [row] = await readQuery(
    (db) => db<
      {
        total: number;
        total_window: number;
        running: number;
        succeeded_window: number;
        failed_window: number;
        sources: number;
        avg_duration_ms: number | string | null;
        p95_duration_ms: number | string | null;
      }[]
    >`
    SELECT
      (SELECT GREATEST(reltuples, 0)::float FROM pg_class WHERE oid='logging.trace_spans'::regclass) AS total,
      (SELECT COUNT(*)::int FROM logging.trace_spans WHERE started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) AS total_window,
      (SELECT COUNT(*)::int FROM logging.trace_spans WHERE ended_at IS NULL AND started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) AS running,
      (SELECT COUNT(*)::int FROM logging.trace_spans WHERE status = 'ok' AND started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) AS succeeded_window,
      (SELECT COUNT(*)::int FROM logging.trace_spans WHERE status = 'error' AND started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) AS failed_window,
      (SELECT COUNT(*)::int FROM (SELECT DISTINCT source FROM logging.trace_spans WHERE started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) s) AS sources,
      (SELECT AVG(duration_ms)::float FROM logging.trace_spans WHERE duration_ms IS NOT NULL AND started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')) AS avg_duration_ms,
      (
        SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::float
        FROM logging.trace_spans
        WHERE duration_ms IS NOT NULL AND started_at >= now() - (${sinceHours}::int * INTERVAL '1 hour')
      ) AS p95_duration_ms
  `,
  );

  return {
    total: row?.total ?? 0,
    totalWindow: row?.total_window ?? 0,
    running: row?.running ?? 0,
    succeededWindow: row?.succeeded_window ?? 0,
    failedWindow: row?.failed_window ?? 0,
    sources: row?.sources ?? 0,
    avgDurationMs: toNumberOrNull(row?.avg_duration_ms),
    p95DurationMs: toNumberOrNull(row?.p95_duration_ms),
  };
};

export type TraceSuccessMinutes = {
  minutes: Array<{
    at: string;
    source: string;
    name: string;
    appId: string;
    category: TraceCategory;
    count: number;
    avgDurationMs: number;
    maxDurationMs: number;
    p95DurationMs: number | null;
  }>;
  total: number;
  count: number;
  avgDurationMs: number | null;
  maxDurationMs: number | null;
  p95DurationMs: number | null;
};

const successMinuteWhere = (filter: TraceListFilter | undefined) => {
  const seconds = normalizeSinceSeconds(filter) ?? 86_400;
  const pattern = filter?.search ? `%${escapeLikePattern(filter.search)}%` : null;
  const sources = filter?.sources?.length ? toPgTextArray(filter.sources) : null;
  return sql`bucket >= date_trunc('minute', now() - (${seconds}::int * INTERVAL '1 second'))
    AND (${filter?.source ?? null}::text IS NULL OR source = ${filter?.source ?? null})
    AND (${sources}::text[] IS NULL OR source = ANY(${sources}::text[]))
    AND (${filter?.appId ?? null}::text IS NULL OR app_id = ${filter?.appId ?? null})
    AND (${filter?.category ?? null}::text IS NULL OR category = ${filter?.category ?? null})
    AND (${pattern}::text IS NULL OR source ILIKE ${pattern} ESCAPE '\' OR name ILIKE ${pattern} ESCAPE '\' OR app_id ILIKE ${pattern} ESCAPE '\')`;
};

/** Successful completions, including slow runs and recovered retries. Never add these counts to trace totals. */
const successMinutes = async (pagination: PaginationParams, options?: { filter?: TraceListFilter }): Promise<TraceSuccessMinutes> => {
  const filter = options?.filter;
  const empty: TraceSuccessMinutes = { minutes: [], total: 0, count: 0, avgDurationMs: null, maxDurationMs: null, p95DurationMs: null };
  // Rollups deliberately have no run ids, attributes, or individual durations.
  if (filter?.status === "error" || filter?.active === true || filter?.attributeEquals) return empty;
  const where = successMinuteWhere(filter);
  type Row = {
    bucket: Date;
    source: string;
    name: string;
    app_id: string;
    category: TraceCategory;
    run_count: string | number;
    total_duration_ms: number;
    max_duration_ms: number;
    durations: number[];
  };
  const [rows, totals, bins] = await Promise.all([
    readQuery(
      (db) => db<Row[]>`SELECT * FROM logging.run_minutes WHERE ${where}
      ORDER BY bucket DESC, source, app_id, category, name LIMIT ${Math.min(200, Math.max(1, pagination.perPage))} OFFSET ${Math.max(0, pagination.offset)}`,
    ),
    readQuery(
      (db) => db<Array<{ total: number; count: string; duration: number | null; maximum: number | null }>>`
      SELECT COUNT(*)::int AS total, COALESCE(SUM(run_count), 0)::text AS count,
        SUM(total_duration_ms)::float8 / NULLIF(SUM(run_count), 0) AS duration, MAX(max_duration_ms)::float8 AS maximum
      FROM logging.run_minutes WHERE ${where}`,
    ),
    readQuery(
      (db) => db<Array<{ index: number; count: string }>>`SELECT bin.index::int, SUM(bin.count)::text AS count
      FROM logging.run_minutes CROSS JOIN LATERAL unnest(durations) WITH ORDINALITY AS bin(count, index)
      WHERE ${where} GROUP BY bin.index ORDER BY bin.index`,
    ),
  ]);
  return {
    minutes: rows.map((row) => ({
      at: row.bucket.toISOString(),
      source: row.source,
      name: row.name,
      appId: row.app_id,
      category: row.category,
      count: Number(row.run_count),
      avgDurationMs: row.total_duration_ms / Number(row.run_count),
      maxDurationMs: row.max_duration_ms,
      p95DurationMs: runPercentile(row.durations.map(Number), 0.95),
    })),
    total: totals[0]?.total ?? 0,
    count: Number(totals[0]?.count ?? 0),
    avgDurationMs: totals[0]?.duration ?? null,
    maxDurationMs: totals[0]?.maximum ?? null,
    p95DurationMs: runPercentile(
      RUN_DURATION_BOUNDS.map((_, i) => Number(bins.find((bin) => bin.index === i + 1)?.count ?? 0)),
      0.95,
    ),
  };
};

const cleanup = cleanupTraceStorage;

// ==========================
// Sync observe adapter
// ==========================

/** Automatic Sync run spans are deferred until failure, retry, or the
 * acknowledgement budget. Fast first-attempt successes use minute rollups.
 * Explicit domain/child traces with independent keys retain their lifecycle.
 */

type SyncRunKind = "queue" | "job" | "topic" | "scheduler" | "pump";

const SYNC_CATEGORY: Record<SyncRunKind, TraceCategory> = {
  queue: "job",
  job: "job",
  topic: "sync",
  scheduler: "schedule",
  pump: "backfill",
};

/** Span key of one Sync run. Topic handlers also pass their independent consumer name. */
const syncSpanKey = (kind: SyncRunKind, resource: string, runId: string, consumer?: string): string =>
  kind === "topic" && consumer !== undefined
    ? `sync:topic:${JSON.stringify([resource, runId, consumer])}`
    : `sync:${kind}:${resource}:${runId}`;

/** Declare once per static loop. Null summaries mean no work; failures/retries are still traced.
 * Summarize the run here; independently keyed domain/child spans are untouched.
 */
const backgroundLoop = <Context extends { attempt: number }, Result>(
  loop: BackgroundLoop,
  identity: (context: Context) => { id: string; key: string },
  run: (context: Context) => Promise<Result>,
  summarize: (result: Result) => Record<string, unknown> | null,
): ((context: Context) => Promise<void>) => {
  const deferred = registerBackgroundLoop(loop);
  return async (context) => {
    const result = await run(context);
    if (!deferred) return;
    let summary: Record<string, unknown> | null;
    try {
      summary = summarize(result);
    } catch (error) {
      // The domain work already completed; diagnostic failures must never retry it.
      console.error("[logging:trace] background summary failed:", errorText(error));
      return;
    }
    if (summary === null) return;
    const { id } = identity(context);
    const spanKey = syncSpanKey(loop.kind, loop.resource, id);
    const pending = deferredSyncRuns.get(spanKey);
    if (pending && !pending.materialized) pending.summary = { ...pending.summary, ...summary };
    else enqueueSyncTraceWrite(spanKey, () => updateSpan(newContext(spanKey), { summary }));
  };
};

const backgroundJob = <Input, Result>(
  resource: string,
  run: (context: JobContext<Input>) => Promise<Result>,
  summarize: (result: Result) => Record<string, unknown> | null,
) => backgroundLoop({ kind: "job", resource }, (context: JobContext<Input>) => ({ id: context.jobId, key: context.key }), run, summarize);

const backgroundSchedule = <Result>(
  resource: string,
  scheduleId: string,
  run: (context: ScheduleContext) => Promise<Result>,
  summarize: (result: Result) => Record<string, unknown> | null,
) =>
  backgroundLoop(
    { kind: "scheduler", resource, key: scheduleId },
    (context: ScheduleContext) => ({ id: context.runId, key: context.scheduleId }),
    run,
    summarize,
  );

const isSyncRunKind = (kind: string): kind is SyncRunKind => kind in SYNC_CATEGORY;

const TRACED_SYNC_EVENT_TYPES = new Set([
  "handler_started",
  "handler_settled",
  "dead_letter",
  "redelivery",
  "pump_run_started",
  "pump_run_settled",
]);

/** Whether the adapter observes this Sync lifecycle event. */
const isTracedSyncEvent = (event: SyncEvent): boolean => {
  if (!event.resource || !event.kind || !isSyncRunKind(event.kind) || !TRACED_SYNC_EVENT_TYPES.has(event.type)) return false;
  return event.type !== "redelivery" || event.kind !== "topic";
};

const detailString = (detail: Record<string, unknown>, key: string): string | undefined => {
  const value = detail[key];
  return typeof value === "string" ? value : undefined;
};

const detailNumber = (detail: Record<string, unknown>, key: string): number | undefined => {
  const value = detail[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
};

const detailAttributes = (detail: Record<string, unknown>): TraceAttributes => {
  const out: TraceAttributes = {};
  for (const [key, value] of Object.entries(detail)) {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[`sync.${key}`] = value;
    }
  }
  return out;
};

/** The app hosting this process; Sync events carry no app name. */
const processAppId = getProcessApplicationId;

export { SYNC_SLOW_AFTER_MS } from "./background-loop-policy";

type DeferredSyncRun = {
  params: TraceStartParams;
  summary?: Record<string, unknown>;
  materialized: boolean;
  timer: ReturnType<typeof setTimeout>;
};
const deferredSyncRuns = new Map<string, DeferredSyncRun>();
const deferredSyncContexts = new Map<string, string>();
let reportedActiveOverflow = false;
const materializeSyncRun = async (key: string): Promise<void> => {
  const run = deferredSyncRuns.get(key);
  if (!run || run.materialized) return;
  run.materialized = true;
  clearTimeout(run.timer);
  await start(run.params, true);
  if (run.summary) await updateSpan(newContext(key), { summary: run.summary });
};
const deferSyncRun = async (params: TraceStartParams & { spanKey: string }, attempt: number): Promise<void> => {
  if (deferredSyncRuns.has(params.spanKey)) {
    if (attempt > 1) await materializeSyncRun(params.spanKey);
    return;
  }
  // Missing settlement (e.g. a delivery aborted elsewhere) must never crowd
  // every subsequent run out of slow-start detection. Prefer fresh work.
  if (deferredSyncRuns.size >= SYNC_TRACE_PENDING_LIMIT) {
    if (!reportedActiveOverflow) console.error("[logging:trace] active run buffer full; evicting oldest slow-start observation");
    const oldest = deferredSyncRuns.keys().next().value;
    if (oldest) takeSyncRun(oldest);
    reportedActiveOverflow = true;
  }
  if (attempt > 1) {
    await start(params, true);
    return;
  }
  const timer = setTimeout(() => enqueueSyncTraceWrite(params.spanKey, () => materializeSyncRun(params.spanKey)), SYNC_SLOW_AFTER_MS);
  timer.unref();
  deferredSyncRuns.set(params.spanKey, { params, materialized: false, timer });
  deferredSyncContexts.set(newContext(params.spanKey).spanId, params.spanKey);
};
const takeSyncRun = (key: string): DeferredSyncRun | undefined => {
  const run = deferredSyncRuns.get(key);
  if (run) clearTimeout(run.timer);
  deferredSyncRuns.delete(key);
  if (deferredSyncRuns.size < SYNC_TRACE_PENDING_LIMIT) reportedActiveOverflow = false;
  deferredSyncContexts.delete(newContext(key).spanId);
  return run;
};

const traceSyncEvent = async (event: SyncEvent, application?: string): Promise<void> => {
  const resource = event.resource;
  const kind = event.kind;
  if (!resource || !kind || !isSyncRunKind(kind) || !isTracedSyncEvent(event)) return;
  const detail: Record<string, unknown> = event.detail ?? {};
  const appId = application ?? processAppId();
  const category = SYNC_CATEGORY[kind];
  const attributes: TraceAttributes = {
    "sync.kind": kind,
    "sync.resource": resource,
    ...detailAttributes(detail),
    ...(event.error ? { "sync.error": event.error } : {}),
  };
  // Topic dead letters carry the consumer instead of the run key.
  const key = detailString(detail, "key") ?? (kind === "topic" ? detailString(detail, "consumer") : undefined);
  const consumer = kind === "topic" ? key : undefined;
  // Per-schedule and per-consumer names stay readable; job keys are unbounded.
  const name = (kind === "scheduler" || kind === "topic") && key ? key : resource;
  const base = { name, source: resource, appId, category, kind: "consumer" as const };

  switch (event.type) {
    case "handler_started": {
      const id = detailString(detail, "id");
      if (!id) return;
      await deferSyncRun(
        { ...base, spanKey: syncSpanKey(kind, resource, id, consumer), attributes, startedAt: event.at },
        detailNumber(detail, "attempt") ?? 1,
      );
      return;
    }
    case "handler_settled": {
      const id = detailString(detail, "id");
      if (!id) return;
      const spanKey = syncSpanKey(kind, resource, id, consumer);
      const status = detailString(detail, "status");
      const attempt = detailNumber(detail, "attempt");
      const durationMs = detailNumber(detail, "durationMs") ?? 0;
      const deferred = takeSyncRun(spanKey);
      const startedAt = Math.min(normalizeDate(deferred?.params.startedAt ?? event.at).getTime(), event.at.getTime() - durationMs);
      if (status === "success") {
        runRollups.add({
          at: event.at,
          source: deferred?.params.source ?? resource,
          appId: deferred?.params.appId ?? appId ?? "",
          category: deferred?.params.category ?? category,
          name: deferred?.params.name ?? name,
          durationMs,
        });
        if ((attempt ?? 1) === 1 && durationMs < SYNC_SLOW_AFTER_MS && !deferred?.materialized) return;
      }
      const presentation = deferred?.params ?? base;
      if (status === "retry") {
        await complete(
          {
            ...presentation,
            spanKey,
            summary: deferred?.summary,
            status: "error",
            statusMessage: `Retry scheduled after ${attempt ?? "?"} attempt(s)`,
            attributes: { ...deferred?.params.attributes, ...attributes },
            startedAt,
            endedAt: event.at,
          },
          true,
        );
        await record(
          {
            ...base,
            spanKey,
            context: newContext(spanKey),
            event: "sync.retry",
            severity: "warn",
            status: "error",
            attributes,
            occurredAt: event.at,
          },
          true,
        );
        return;
      }
      await complete(
        {
          ...presentation,
          spanKey,
          summary: deferred?.summary,
          status: status === "success" ? "ok" : "error",
          statusMessage: status === "success" ? undefined : `Dead-lettered after ${attempt ?? "?"} attempt(s)`,
          attributes: { ...deferred?.params.attributes, ...attributes },
          startedAt,
          endedAt: event.at,
        },
        true,
      );
      return;
    }
    case "dead_letter": {
      const id = detailString(detail, "messageId") ?? detailString(detail, "eventId");
      if (!id) return;
      const spanKey = syncSpanKey(kind, resource, id, consumer);
      takeSyncRun(spanKey);
      const reason = detailString(detail, "reason") ?? "dead letter";
      // A message can be dead-lettered without a handler run (attempts
      // exhausted on delivery, undecodable payload): the upsert closes the
      // span either way, and the event records the reason.
      await complete(
        {
          ...base,
          spanKey,
          status: "error",
          statusMessage: reason,
          attributes,
          startedAt: event.at,
          endedAt: event.at,
        },
        true,
      );
      await record({ context: newContext(spanKey), event: "sync.dead_letter", severity: "error", attributes, occurredAt: event.at });
      return;
    }
    case "redelivery": {
      // Carries no run id: recorded as its own zero-length span next to the runs.
      await record({ ...base, category: "sync", event: "sync.redelivery", severity: "warn", attributes, occurredAt: event.at });
      return;
    }
    case "pump_run_started": {
      if (!key) return;
      await deferSyncRun({ ...base, spanKey: syncSpanKey("pump", resource, key), attributes, startedAt: event.at }, 1);
      return;
    }
    case "pump_run_settled": {
      if (!key) return;
      const status = detailString(detail, "status");
      const durationMs = detailNumber(detail, "durationMs") ?? 0;
      const deferred = takeSyncRun(syncSpanKey("pump", resource, key));
      const startedAt = Math.min(normalizeDate(deferred?.params.startedAt ?? event.at).getTime(), event.at.getTime() - durationMs);
      if (status === "completed") {
        runRollups.add({ at: event.at, source: resource, appId: appId ?? "", category, name, durationMs });
        if ((detailNumber(detail, "failureCount") ?? 0) === 0 && durationMs < SYNC_SLOW_AFTER_MS && !deferred?.materialized) return;
      }
      await complete(
        {
          ...(deferred?.params ?? base),
          spanKey: syncSpanKey("pump", resource, key),
          status: status === "failed" ? "error" : "ok",
          statusMessage: detailString(detail, "error"),
          attributes: { ...deferred?.params.attributes, ...attributes },
          summary: {
            ...deferred?.summary,
            status,
            dispatched: detailNumber(detail, "dispatched"),
            failureCount: detailNumber(detail, "failureCount"),
          },
          startedAt,
          endedAt: event.at,
        },
        true,
      );
      return;
    }
    default:
      return;
  }
};

// Match Sync's event subscription buffer budget. Observer overload drops
// diagnostics rather than retaining unbounded SQL promises or delaying jobs.
const SYNC_TRACE_PENDING_LIMIT = 1024;
const pendingSyncWrites = new Map<string, Promise<void>>();
let pendingSyncWriteCount = 0;
let reportedSyncOverflow = false;

/** Shared budget and ordering for automatic events and deferred background summaries. */
const enqueueSyncTraceWrite = (key: string, writeTrace: () => Promise<unknown>): void => {
  if (pendingSyncWriteCount >= SYNC_TRACE_PENDING_LIMIT) {
    if (!reportedSyncOverflow) console.error("[logging:trace] sync trace buffer full; dropping diagnostics");
    reportedSyncOverflow = true;
    return;
  }
  pendingSyncWriteCount++;
  const write = (pendingSyncWrites.get(key) ?? Promise.resolve())
    .then(async () => {
      await withoutRequestSql(writeTrace);
    })
    .catch((error: unknown) => {
      console.error("[logging:trace] sync event failed:", errorText(error));
    })
    .finally(() => {
      pendingSyncWriteCount--;
      if (pendingSyncWrites.get(key) === write) pendingSyncWrites.delete(key);
      if (pendingSyncWriteCount === 0) reportedSyncOverflow = false;
    });
  pendingSyncWrites.set(key, write);
};

/** Ordered per-run, bounded, non-blocking adapter for createSync({ observe }). */
export const observeSyncEvent = (event: SyncEvent, application?: string): void => {
  if (!event.resource || !event.kind || !isSyncRunKind(event.kind) || !isTracedSyncEvent(event)) return;
  const detail = event.detail ?? {};
  // Sync invokes the observer before the handler. Register a first attempt
  // synchronously, so an immediate withSpan/end enriches the deferred run
  // instead of racing the queued observer into a successful database insert.
  if ((event.type === "handler_started" && (detailNumber(detail, "attempt") ?? 1) === 1) || event.type === "pump_run_started") {
    void traceSyncEvent(event, application).catch((error: unknown) =>
      console.error("[logging:trace] sync start failed:", errorText(error)),
    );
    return;
  }
  const id =
    detailString(detail, "id") ?? detailString(detail, "messageId") ?? detailString(detail, "eventId") ?? detailString(detail, "key") ?? "";
  const consumer = event.kind === "topic" ? (detailString(detail, "key") ?? detailString(detail, "consumer")) : undefined;
  const key = syncSpanKey(event.kind, event.resource, id, consumer);
  enqueueSyncTraceWrite(key, () => traceSyncEvent(event, application));
};

/** Flush diagnostics after Sync workers stop producing events during shutdown. */
export const flushSyncTraceEvents = async (options?: { stopping?: boolean }): Promise<void> => {
  while (pendingSyncWrites.size > 0) await Promise.all(pendingSyncWrites.values());
  if (options?.stopping) {
    for (const key of deferredSyncRuns.keys()) {
      await materializeSyncRun(key);
      await updateSpan(newContext(key), { statusMessage: "Process stopped before observed run settlement" });
      takeSyncRun(key);
    }
  }
  await runRollups.flush().catch(reportRunRollupError);
};

/** Awaitable form of {@link observeSyncEvent} for tests. */
export { traceSyncEvent };

export const trace = {
  start,
  complete,
  record,
  end,
  withSpan,
  list,
  getSpan,
  stats,
  sourceGroups,
  events,
  sources,
  summary,
  successMinutes,
  cleanup,
  syncSpanKey,
  backgroundJob,
  backgroundSchedule,
};
