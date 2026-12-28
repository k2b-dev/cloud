import { sql } from "@k2b/cloud";
import type { RequestActor, ServiceAccount, ServiceAccountCredential } from "@k2b/cloud/contracts";
import { err, fail, ok, type PermissionLevel, type Result } from "@k2b/cloud/server";
import { encryptSecret, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { SQL } from "bun";
import {
  ATTENTION_SOURCES,
  type PulseSource,
  type PulseSourceScrape,
  SOURCE_HOURS_MAX_SOURCES,
  type SourceFigures,
  type SourceKind,
} from "../contracts";
import { withShortId } from "../lib/short-id";
import { SourceConfigSchema } from "../metric-filters";
import { type AccessScope, authorizeBase, baseIdFor, requireBaseActive, type UserScope } from "./access-control";
import { recordBaseActivity } from "./base-activity";
import { checkScrapeTarget } from "./scrape-target";
import { sourceCounts } from "./source-counts";
import { tryMirrorSource } from "./source-mirror";
import { EMPTY_SOURCE_REJECTIONS, sourceRejectionSummaries } from "./source-rejections";
import { SourceExpectationSchema } from "./source-staleness";
import { iso, isoNullable } from "./telemetry-values";

/**
 * A source update or removal locks the source FOR UPDATE and waits for running ingest writes (KEY SHARE). New ingest
 * lockers do not queue behind it, so under sustained ingest it gets the ingest transactions' lock budget, then a
 * retryable error instead of an open-ended wait.
 */
const changeSource = <T>(run: (tx: typeof sql) => Promise<Result<T>>): Promise<Result<T>> =>
  sql
    .begin(async (tx) => {
      await tx`SET LOCAL lock_timeout='30s'`.simple();
      return run(tx);
    })
    .catch((error: unknown) => {
      if (error instanceof SQL.PostgresError && error.errno === "55P03")
        return fail(err.unavailable("The Pulse source is busy receiving data. Retry the change in a moment."));
      throw error;
    });

export const PULSE_APP_ID = "pulse";
export const PULSE_SOURCE_RESOURCE_TYPE = "pulse_source";
export const PULSE_INGEST_SCOPE = "pulse:ingest";

type SourceRow = {
  id: string;
  short_id: string;
  base_id: string;
  kind: SourceKind;
  name: string;
  enabled: boolean;
  endpoint_url: string | null;
  bearer_token_encrypted: string | null;
  scrape_interval_seconds: number | null;
  revision: number;
  expect_every_seconds: number | null;
  expect_daily_by: string | null;
  stale_since: Date | string | null;
  config: { metricFilters?: string[] };
  last_data_at: Date | string | null;
  throttled_at: Date | string | null;
  refused_histograms: PulseSource["status"]["refusedHistograms"];
  skipped_summaries: number;
  last_seen_at: Date | string | null;
  last_error: string | null;
  last_error_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type SourceScrapeRow = {
  id: string;
  source_id: string;
  started_at: Date | string;
  finished_at: Date | string;
  duration_ms: number;
  success: boolean;
  metrics_count: number;
  events_count: number;
  states_count: number;
  error_message: string | null;
};

type PulseSourceApiKey = ServiceAccountCredential & { permission: PermissionLevel };

type UpdateSourceParams = {
  baseId: string;
  sourceId: string;
  user: AccessScope;
  name?: string;
  enabled?: boolean;
  endpointUrl?: string | null;
  bearerToken?: string | null;
  scrapeIntervalSeconds?: number | null;
  metricFilters?: string[];
  actor?: RequestActor;
  requestId?: string;
  expectEverySeconds?: number | null;
  expectDailyBy?: string | null;
  expectedRevision?: number;
};

type SourceUpdateValues = {
  name: string;
  enabled: boolean;
  endpointUrl: string | null;
  bearerTokenEncrypted: string | null;
  scrapeIntervalSeconds: number | null;
  config: { metricFilters?: string[] };
  expectEverySeconds: number | null;
  expectDailyBy: string | null;
};

const mapSource = (row: SourceRow, now = new Date()): PulseSource => ({
  id: row.id,
  baseId: row.base_id,
  kind: row.kind,
  name: row.name,
  enabled: row.enabled,
  endpointUrl: row.endpoint_url,
  bearerTokenConfigured: Boolean(row.bearer_token_encrypted),
  scrapeIntervalSeconds: row.scrape_interval_seconds,
  metricFilters: row.config.metricFilters ?? [],
  revision: row.revision,
  expectEverySeconds: row.expect_every_seconds,
  expectDailyBy: row.expect_daily_by,
  staleSince: isoNullable(row.stale_since),
  status: {
    newestDataAt: isoNullable(row.last_data_at),
    throttled:
      row.throttled_at !== null &&
      new Date(row.throttled_at).getTime() > now.getTime() - 5 * 60_000 &&
      new Date(row.throttled_at).getTime() <= now.getTime(),
    throttledAt: isoNullable(row.throttled_at),
    refusedHistograms: row.refused_histograms,
    skippedSummaries: row.skipped_summaries,
    lastError: row.last_error,
    lastErrorAt: isoNullable(row.last_error_at),
  },
  lastSeenAt: isoNullable(row.last_seen_at),
  lastError: row.last_error,
  lastErrorAt: isoNullable(row.last_error_at),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

/** Read responses carry the flushed refusal summary; write responses omit it rather than report zero. */
const withRejections = (source: PulseSource, rejections: Map<string, NonNullable<PulseSource["status"]["rejected"]>>): PulseSource => ({
  ...source,
  status: { ...source.status, rejected: rejections.get(source.id) ?? EMPTY_SOURCE_REJECTIONS },
});

const mapSourceScrape = (row: SourceScrapeRow): PulseSourceScrape => ({
  id: row.id,
  sourceId: row.source_id,
  startedAt: iso(row.started_at),
  finishedAt: iso(row.finished_at),
  durationMs: row.duration_ms,
  success: row.success,
  metrics: row.metrics_count,
  events: row.events_count,
  states: row.states_count,
  errorMessage: row.error_message,
});

const normalizeEndpointUrl = (input: string | null | undefined): string | null => {
  const value = input?.trim();
  if (!value) return null;
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withProtocol);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
};

const sourceApiKeyPermission = (scopes: string[]): PermissionLevel => {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write") || scopes.includes(PULSE_INGEST_SCOPE)) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

type HttpIngestSource = { source: PulseSource; shortId: string };

const ensureHttpIngestSource = async (
  params: { baseId: string; sourceId: string },
  db: typeof sql = sql,
): Promise<Result<HttpIngestSource>> => {
  const [source] = await db<SourceRow[]>`
    SELECT *
    FROM pulse.sources
    WHERE NOT deleted AND id = ${params.sourceId}::uuid
      AND base_id = ${params.baseId}::uuid
      AND kind = 'http_ingest'::pulse.source_kind
    FOR SHARE
  `;
  return source ? ok({ source: mapSource(source), shortId: source.short_id }) : fail(err.notFound("Ingest source"));
};

export const listSources = async (
  baseId: string,
  user: AccessScope,
  params: { query?: string | null; limit?: number; offset?: number; now?: Date; signal?: AbortSignal } = {},
): Promise<Result<PulseSource[]>> => {
  const access = await authorizeBase(baseId, user, "read");
  if (!access.ok) return fail(access.error);
  const query = params.query?.trim() || null;
  const pattern = query ? `%${query.replace(/([\\%_])/g, "\\$1")}%` : null;
  const limit = params.limit === undefined ? null : Math.min(500, Math.max(1, params.limit));
  const offset = Math.max(0, params.offset ?? 0);
  const rows = await sql<SourceRow[]>`
    SELECT *
    FROM pulse.sources
    WHERE NOT deleted AND base_id = ${baseIdFor(access.data, "read")}::uuid
      AND (${pattern}::text IS NULL OR name ILIKE ${pattern} ESCAPE '\\')
    -- a stable order for paging: the scraper writes a source's state on every fetch, so the state never orders pages;
    -- the sources that need attention are named in the figures above the list
    ORDER BY created_at DESC, id ASC
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  const now = params.now ?? new Date();
  // a page of the list also draws each source's input per hour, in one aggregate for the page
  const counts = await sourceCounts(
    baseIdFor(access.data, "read"),
    now,
    params.signal,
    rows.length <= SOURCE_HOURS_MAX_SOURCES ? rows.map((row) => row.id) : [],
  );
  const rejections = await sourceRejectionSummaries(
    rows.map((row) => row.id),
    now,
  );
  return ok(
    rows.map((row) => ({
      ...withRejections(mapSource(row, now), rejections),
      seriesCount: counts.get(row.id)?.seriesCount ?? 0,
      todayCount: counts.get(row.id)?.todayCount ?? (counts.has("") ? 0 : null),
      ...(counts.get(row.id)?.hourly ? { hourly: counts.get(row.id)?.hourly } : {}),
    })),
  );
};

/** How many sources a base has, for the count on its tab: one count, without the store figures a list reads. */
export const countSources = async (baseId: string, user: AccessScope): Promise<Result<number>> => {
  const access = await authorizeBase(baseId, user, "read");
  if (!access.ok) return fail(access.error);
  const [row] = await sql<
    { count: number }[]
  >`SELECT count(*)::int AS count FROM pulse.sources WHERE NOT deleted AND base_id = ${baseIdFor(access.data, "read")}::uuid`;
  return ok(row?.count ?? 0);
};

/**
 * The figures of all of a base's sources, while a list shows one page of them: how many, how many run, which fail
 * (the first three by name, the newest failure first), their series and the values they delivered today. One aggregate
 * over the sources and the base's cached count of today's values (null while the store cannot answer).
 */
export const sourceFigures = async (
  baseId: string,
  user: AccessScope,
  now = new Date(),
  signal?: AbortSignal,
): Promise<Result<SourceFigures>> => {
  const access = await authorizeBase(baseId, user, "read");
  if (!access.ok) return fail(access.error);
  const [totals, attention, counts] = await Promise.all([
    sql<{ total: number; active: number; failing: number; stale: number; waiting: number; newest: Date | null; ids: string[] }[]>`
      SELECT count(s.id)::int AS total,
        count(s.id) FILTER (WHERE s.enabled)::int AS active,
        count(s.id) FILTER (WHERE s.enabled AND s.last_error IS NOT NULL)::int AS failing,
        count(s.id) FILTER (WHERE s.enabled AND s.last_error IS NULL AND s.stale_since IS NOT NULL)::int AS stale,
        max(COALESCE(s.last_data_at, s.last_seen_at)) AS newest,
        count(s.id) FILTER (
          WHERE s.enabled AND s.last_error IS NULL AND s.last_data_at IS NULL AND s.last_seen_at IS NULL
        )::int AS waiting,
        COALESCE(array_agg(s.id::text) FILTER (WHERE s.id IS NOT NULL), '{}') AS ids
      FROM pulse.bases b
      LEFT JOIN pulse.sources s ON s.base_id = b.id AND NOT s.deleted
      WHERE b.id = ${baseIdFor(access.data, "read")}::uuid
      GROUP BY b.id`,
    // the sources that need attention: failing ones first (newest failure first), then the ones overdue
    sql<
      {
        id: string;
        name: string;
        kind: SourceKind;
        last_error: string | null;
        last_error_at: Date | null;
        stale_since: Date | null;
        last_data: Date | null;
        expect_every_seconds: number | null;
        expect_daily_by: string | null;
      }[]
    >`
      SELECT short_id AS id, name, kind, last_error, last_error_at, stale_since,
        COALESCE(last_data_at, last_seen_at) AS last_data, expect_every_seconds, expect_daily_by
      FROM pulse.sources
      WHERE NOT deleted AND enabled AND base_id = ${baseIdFor(access.data, "read")}::uuid AND (last_error IS NOT NULL OR stale_since IS NOT NULL)
      ORDER BY (last_error IS NULL), COALESCE(last_error_at, stale_since) DESC NULLS LAST, name
      LIMIT ${ATTENTION_SOURCES}`,
    // the base's cached aggregate, the same one the page's list reads in this request
    sourceCounts(baseIdFor(access.data, "read"), now, signal),
  ]);
  const ids = totals[0]?.ids ?? [];
  const known = counts.has("");
  return ok({
    total: totals[0]?.total ?? 0,
    active: totals[0]?.active ?? 0,
    failingCount: totals[0]?.failing ?? 0,
    staleCount: totals[0]?.stale ?? 0,
    waiting: totals[0]?.waiting ?? 0,
    attention: attention.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.kind,
      state: source.last_error ? ("error" as const) : ("stale" as const),
      since: isoNullable(source.last_error ? source.last_error_at : source.stale_since),
      error: source.last_error,
      lastDataAt: isoNullable(source.last_data),
      expectEverySeconds: source.expect_every_seconds,
      expectDailyBy: source.expect_daily_by,
    })),
    newestAt: isoNullable(totals[0]?.newest ?? null),
    readAt: now.toISOString(),
    today: known ? ids.reduce((sum, id) => sum + (counts.get(id)?.todayCount ?? 0), 0) : null,
  });
};

export const getSource = async (sourceId: string, user: AccessScope, now = new Date()): Promise<Result<PulseSource>> => {
  const [row] = await sql<SourceRow[]>`SELECT * FROM pulse.sources WHERE NOT deleted AND id = ${sourceId}::uuid`;
  if (!row) return fail(err.notFound("Source"));
  const access = await authorizeBase(row.base_id, user, "read");
  if (!access.ok) return fail(access.error);
  return ok(withRejections(mapSource(row, now), await sourceRejectionSummaries([row.id], now)));
};

export const listSourceScrapes = async (params: {
  baseId: string;
  sourceId: string;
  user: AccessScope;
}): Promise<Result<PulseSourceScrape[]>> => {
  const access = await authorizeBase(params.baseId, params.user, "read");
  if (!access.ok) return fail(access.error);
  const rows = await sql<SourceScrapeRow[]>`
    SELECT id, source_id, started_at, finished_at, duration_ms, success, metrics_count, events_count, states_count, error_message
    FROM pulse.source_scrapes
    WHERE base_id = ${baseIdFor(access.data, "read")}::uuid
      AND source_id = ${params.sourceId}::uuid
    ORDER BY started_at DESC
    LIMIT 10
  `;
  return ok(rows.map(mapSourceScrape));
};

// Grant changes lock the same base. Wait for that lock before reading current authority.
async function activeSourceBase(params: { baseId: string; user: AccessScope }, minimum: "write" | "admin", db: typeof sql) {
  const active = await requireBaseActive(params.baseId, db);
  const access = await authorizeBase(params.baseId, params.user, minimum, db);
  if (!access.ok) return access;
  return active.ok ? ok(baseIdFor(access.data, minimum)) : active;
}

export const createSource = async (params: {
  baseId: string;
  user: AccessScope;
  kind: SourceKind;
  name: string;
  endpointUrl?: string | null;
  bearerToken?: string | null;
  scrapeIntervalSeconds?: number | null;
  metricFilters?: string[];
  actor?: RequestActor;
  requestId?: string;
  expectEverySeconds?: number | null;
  expectDailyBy?: string | null;
}): Promise<Result<PulseSource>> => {
  if (
    params.scrapeIntervalSeconds != null &&
    (!Number.isInteger(params.scrapeIntervalSeconds) ||
      params.scrapeIntervalSeconds < 60 ||
      params.scrapeIntervalSeconds % 60 !== 0 ||
      params.scrapeIntervalSeconds > 86_400)
  ) {
    return fail(err.badInput("Scrape interval must be a multiple of 60 between 60 and 86400 seconds"));
  }
  const result = await sql.begin(async (db) => {
    const access = await activeSourceBase(params, "write", db);
    if (!access.ok) return access;
    const target = access.data;

    const expectation = SourceExpectationSchema.safeParse({
      expectEverySeconds: params.expectEverySeconds ?? null,
      expectDailyBy: params.expectDailyBy ?? null,
    });
    if (!expectation.success) return fail(err.badInput("Choose a positive interval or a daily HH:MM expectation"));
    if (params.kind !== "http_ingest" && (expectation.data.expectEverySeconds !== null || expectation.data.expectDailyBy !== null))
      return fail(err.badInput("Push expectations are only supported for HTTP ingest sources"));
    if (params.metricFilters !== undefined && params.kind !== "metrics")
      return fail(err.badInput("Metric filters are only supported for metrics sources"));
    const config = SourceConfigSchema.safeParse({ ...(params.metricFilters === undefined ? {} : { metricFilters: params.metricFilters }) });
    if (!config.success) return fail(err.badInput("Invalid metric filters or source config exceeds 16 KiB"));
    const encryptedBearer = params.bearerToken?.trim() ? await encryptSecret(params.bearerToken.trim()) : null;
    const endpointUrl = normalizeEndpointUrl(params.endpointUrl);
    if (params.kind === "metrics" && !endpointUrl) return fail(err.badInput("A valid metrics endpoint URL is required"));

    if (params.kind === "metrics" && endpointUrl) {
      const checked = await checkScrapeTarget(endpointUrl, target, undefined, undefined, db);
      if (!checked.ok) return checked;
    }

    const row = await withShortId("source", async (shortId) =>
      db.savepoint(async (insert) => {
        const [created] = await insert<SourceRow[]>`
    INSERT INTO pulse.sources (
      short_id,
      base_id,
      kind,
      name,
      endpoint_url,
      bearer_token_encrypted,
      scrape_interval_seconds, config, expect_every_seconds, expect_daily_by, created_by_subject
    )
    VALUES (
      ${shortId},
      ${target}::uuid,
      ${params.kind}::pulse.source_kind,
      ${params.name.trim()},
      ${endpointUrl},
      ${encryptedBearer},
      ${params.scrapeIntervalSeconds ?? null}, (${JSON.stringify(config.data)}::jsonb #>> '{}')::jsonb,
      ${expectation.data.expectEverySeconds}, ${expectation.data.expectDailyBy},
      ${"subject" in params.user ? `service_account:${params.user.subject.serviceAccountId}` : `user:${params.user.id}`}
    )
    RETURNING *
  `;
        return created;
      }),
    );
    if (!row) return fail(err.internal("Failed to create Pulse source"));
    await recordBaseActivity(db, {
      baseId: target,
      actor: params.actor,
      requestId: params.requestId,
      kind: "source.created",
      data: { sourceId: row.short_id, name: row.name },
    });
    return ok(mapSource(row));
  });
  if (result.ok) await tryMirrorSource(params.baseId, result.data.id);
  return result;
};

export const removeSource = async (params: {
  baseId: string;
  sourceId: string;
  user: AccessScope;
  actor?: RequestActor;
  requestId?: string;
}): Promise<Result<void>> => {
  const result = await changeSource(async (tx): Promise<Result<number>> => {
    const access = await activeSourceBase(params, "write", tx);
    if (!access.ok) return access;
    const target = access.data;
    // Ingest holds KEY SHARE while it writes; removal waits for those writes as updates do.
    await tx`SELECT 1 FROM pulse.sources WHERE id=${params.sourceId}::uuid AND base_id=${target}::uuid FOR UPDATE`;
    await tx`
      DELETE FROM auth.service_accounts account
      USING pulse.sources source
      WHERE source.id = ${params.sourceId}::uuid
        AND source.base_id = ${target}::uuid
        AND account.kind = 'resource_bound'
        AND account.app_id = ${PULSE_APP_ID}
        AND account.resource_type = ${PULSE_SOURCE_RESOURCE_TYPE}
        AND account.resource_id = source.short_id
    `;
    const deleted = await tx<{ short_id: string; name: string }[]>`
      UPDATE pulse.sources SET deleted=true,enabled=false,mirror_pending=true,updated_at=greatest(clock_timestamp(),updated_at+interval '1 microsecond')
      WHERE NOT deleted AND id = ${params.sourceId}::uuid
        AND base_id = ${target}::uuid RETURNING short_id,name
    `;
    if (deleted[0])
      await recordBaseActivity(tx, {
        baseId: target,
        actor: params.actor,
        requestId: params.requestId,
        kind: "source.removed",
        data: { sourceId: deleted[0].short_id, name: deleted[0].name },
      });
    return ok(deleted.length);
  });
  if (!result.ok) return result;
  if (result.data === 0) return fail(err.notFound("Pulse source"));
  await tryMirrorSource(params.baseId, params.sourceId);
  return ok();
};

const sourceUpdateName = (existing: SourceRow, name: string | undefined): string => name?.trim() || existing.name;

const sourceUpdateEndpointUrl = (existing: SourceRow, endpointUrl: string | null | undefined): string | null =>
  endpointUrl === undefined ? existing.endpoint_url : normalizeEndpointUrl(endpointUrl);

const sourceUpdateBearerToken = async (existing: SourceRow, bearerToken: string | null | undefined): Promise<string | null> => {
  if (bearerToken === undefined) return existing.bearer_token_encrypted;
  const trimmed = bearerToken?.trim();
  return trimmed ? encryptSecret(trimmed) : null;
};

const normalizeSourceUpdateValues = async (
  params: UpdateSourceParams,
  existing: SourceRow,
  db: typeof sql,
): Promise<Result<SourceUpdateValues>> => {
  const endpointUrl = sourceUpdateEndpointUrl(existing, params.endpointUrl);
  if (existing.kind === "metrics" && !endpointUrl) return fail(err.badInput("A valid metrics endpoint URL is required"));
  // A changed address is checked against the base's internal targets; every scrape checks again anyway.
  if (existing.kind === "metrics" && endpointUrl && endpointUrl !== existing.endpoint_url) {
    const target = await checkScrapeTarget(endpointUrl, params.baseId, undefined, undefined, db);
    if (!target.ok) return target;
  }
  if (params.metricFilters !== undefined && existing.kind !== "metrics")
    return fail(err.badInput("Metric filters are only supported for metrics sources"));
  const config = SourceConfigSchema.safeParse({
    ...existing.config,
    ...(params.metricFilters === undefined ? {} : { metricFilters: params.metricFilters }),
  });
  if (!config.success) return fail(err.badInput("Invalid metric filters or source config exceeds 16 KiB"));
  const expectation = SourceExpectationSchema.safeParse({
    expectEverySeconds: params.expectEverySeconds === undefined ? existing.expect_every_seconds : params.expectEverySeconds,
    expectDailyBy: params.expectDailyBy === undefined ? existing.expect_daily_by : params.expectDailyBy,
  });
  if (!expectation.success) return fail(err.badInput("Choose a positive interval or a daily HH:MM expectation"));
  if (existing.kind !== "http_ingest" && (expectation.data.expectEverySeconds !== null || expectation.data.expectDailyBy !== null))
    return fail(err.badInput("Push expectations are only supported for HTTP ingest sources"));
  return ok({
    ...expectation.data,
    config: config.data,
    name: sourceUpdateName(existing, params.name),
    enabled: params.enabled ?? existing.enabled,
    endpointUrl,
    bearerTokenEncrypted: await sourceUpdateBearerToken(
      existing,
      endpointUrl &&
        existing.endpoint_url &&
        new URL(endpointUrl).origin !== new URL(existing.endpoint_url).origin &&
        params.bearerToken === undefined
        ? null
        : params.bearerToken,
    ),
    scrapeIntervalSeconds: params.scrapeIntervalSeconds === undefined ? existing.scrape_interval_seconds : params.scrapeIntervalSeconds,
  });
};

export const updateSource = async (params: UpdateSourceParams): Promise<Result<PulseSource>> => {
  if (
    params.scrapeIntervalSeconds != null &&
    (!Number.isInteger(params.scrapeIntervalSeconds) ||
      params.scrapeIntervalSeconds < 60 ||
      params.scrapeIntervalSeconds % 60 !== 0 ||
      params.scrapeIntervalSeconds > 86_400)
  ) {
    return fail(err.badInput("Scrape interval must be a multiple of 60 between 60 and 86400 seconds"));
  }
  const result = await changeSource(async (db) => {
    const access = await activeSourceBase(params, "write", db);
    if (!access.ok) return access;
    const target = access.data;
    const [existing] = await db<SourceRow[]>`
    SELECT *
    FROM pulse.sources
    WHERE NOT deleted AND id = ${params.sourceId}::uuid
      AND base_id = ${target}::uuid FOR UPDATE
  `;
    if (!existing) return fail(err.notFound("Pulse source"));
    if (params.expectedRevision !== undefined && params.expectedRevision !== existing.revision)
      return fail(err.conflict("Source changed; read it again before updating"));

    const values = await normalizeSourceUpdateValues(params, existing, db);
    if (!values.ok) return fail(values.error);

    const [row] = await db<SourceRow[]>`
    UPDATE pulse.sources
    SET
      name = ${values.data.name},
      revision = revision + 1,
      enabled = ${values.data.enabled},
      endpoint_url = ${values.data.endpointUrl},
      bearer_token_encrypted = ${values.data.bearerTokenEncrypted},
      scrape_interval_seconds = ${values.data.scrapeIntervalSeconds},
      expect_every_seconds = ${values.data.expectEverySeconds},
      expect_daily_by = ${values.data.expectDailyBy},
      next_freshness_check_at = now(),
      config = (${JSON.stringify(values.data.config)}::jsonb #>> '{}')::jsonb,
      mirror_pending = true,
      updated_at = greatest(clock_timestamp(),updated_at+interval '1 microsecond')
    WHERE NOT deleted AND id = ${params.sourceId}::uuid
      AND base_id = ${target}::uuid
    RETURNING *
  `;
    if (!row) return fail(err.internal("Failed to update Pulse source"));
    await recordBaseActivity(db, {
      baseId: target,
      actor: params.actor,
      requestId: params.requestId,
      kind: "source.updated",
      data: { sourceId: row.short_id, name: row.name },
    });
    return ok(mapSource(row));
  });
  if (result.ok) await tryMirrorSource(params.baseId, result.data.id);
  return result;
};

export const listSourceApiKeys = async (params: {
  baseId: string;
  sourceId: string;
  user: UserScope;
}): Promise<Result<PulseSourceApiKey[]>> => {
  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);
  const source = await ensureHttpIngestSource({ baseId: baseIdFor(access.data, "admin"), sourceId: params.sourceId });
  if (!source.ok) return fail(source.error);

  const keys = await serviceAccountCredentials.listOverview({
    pagination: { page: 1, perPage: 500 },
    filter: {
      serviceAccountKind: "resource_bound",
      credentialStatus: "active",
      appId: PULSE_APP_ID,
      resourceType: PULSE_SOURCE_RESOURCE_TYPE,
      resourceId: source.data.shortId,
    },
  });

  return ok(
    keys.items.map((item) => {
      const { serviceAccount: _serviceAccount, owner: _owner, ...credential } = item;
      // Pulse compares scopes by name, so a key without scopes sends nothing here yet.
      const scopes = credential.scopes ?? [];
      return { ...credential, scopes, permission: sourceApiKeyPermission(scopes) };
    }),
  );
};

export const createSourceApiKey = async (params: {
  baseId: string;
  sourceId: string;
  user: UserScope;
  name: string;
  expiresAt?: string | null;
  permission: Exclude<PermissionLevel, "none">;
}): Promise<Result<{ credential: PulseSourceApiKey; token: string }>> => {
  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);
  const active = await requireBaseActive(baseIdFor(access.data, "admin"));
  if (!active.ok) return fail(active.error);
  const source = await ensureHttpIngestSource({ baseId: baseIdFor(access.data, "admin"), sourceId: params.sourceId });
  if (!source.ok) return fail(source.error);
  const name = params.name.trim();
  if (!name) return fail(err.badInput("API key name is required"));
  if (params.permission !== "write") return fail(err.badInput("Source API keys can only use ingest permission"));

  const serviceAccount = await serviceAccounts.getOrCreateResourceBound({
    name: `${source.data.source.name} ingest API keys`,
    appId: PULSE_APP_ID,
    resourceType: PULSE_SOURCE_RESOURCE_TYPE,
    resourceId: source.data.shortId,
    createdBy: params.user.id,
  });
  if (!serviceAccount.ok) return fail(serviceAccount.error);

  const created = await serviceAccountCredentials.createResourceApiToken({
    serviceAccountId: serviceAccount.data.id,
    actor: params.user.user,
    name,
    expiresAt: params.expiresAt ?? null,
    scopes: [PULSE_INGEST_SCOPE, "write"],
  });
  if (!created.ok) return fail(created.error);

  // Deletion changes the base state before removing source accounts: this check sees it, or deletion removes the token later.
  const checked = await sql.begin(async (db) => {
    const fresh = await activeSourceBase(params, "admin", db);
    const source = fresh.ok ? await ensureHttpIngestSource({ baseId: fresh.data, sourceId: params.sourceId }, db) : fresh;
    if (!source.ok) await serviceAccountCredentials.revoke({ credentialId: created.data.credential.id, actor: params.user.user }, { db });
    return source;
  });
  if (!checked.ok) return fail(checked.error);

  return ok({
    credential: {
      ...created.data.credential,
      permission: sourceApiKeyPermission(created.data.credential.scopes),
    },
    token: created.data.token,
  });
};

export const removeSourceApiKey = async (params: {
  baseId: string;
  sourceId: string;
  credentialId: string;
  user: UserScope;
}): Promise<Result<void>> => {
  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);
  const active = await requireBaseActive(baseIdFor(access.data, "admin"));
  if (!active.ok) return fail(active.error);
  const keys = await listSourceApiKeys(params);
  if (!keys.ok) return fail(keys.error);
  if (!keys.data.some((key) => key.id === params.credentialId)) return fail(err.notFound("API key"));
  return sql.begin(async (db) => {
    const fresh = await activeSourceBase(params, "admin", db);
    if (!fresh.ok) return fresh;
    const source = await ensureHttpIngestSource({ baseId: fresh.data, sourceId: params.sourceId }, db);
    if (!source.ok) return source;
    return serviceAccountCredentials.revoke({ credentialId: params.credentialId, actor: params.user.user }, { db });
  });
};

export const resolveIngestSourceForServiceAccount = async (
  serviceAccount: ServiceAccount,
): Promise<Result<{ id: string; baseId: string }>> => {
  if (
    serviceAccount.kind !== "resource_bound" ||
    serviceAccount.appId !== PULSE_APP_ID ||
    serviceAccount.resourceType !== PULSE_SOURCE_RESOURCE_TYPE ||
    !serviceAccount.resourceId
  ) {
    return fail(err.forbidden("API key is not bound to a Pulse ingest source"));
  }
  const [source] = await sql<{ id: string; base_id: string; enabled: boolean; writable: boolean }[]>`
    SELECT s.id, s.base_id, s.enabled,
      (EXISTS(SELECT 1 FROM pulse.base_stores store WHERE store.base_id=b.id AND store.state='active')
        AND (b.data_clear_started_at IS NULL OR b.data_clear_completed_at IS NOT NULL)) AS writable
    FROM pulse.sources s
    JOIN pulse.bases b ON b.id = s.base_id
    WHERE s.short_id = ${serviceAccount.resourceId}
      AND s.kind = 'http_ingest'::pulse.source_kind
      AND NOT s.deleted AND b.deletion_started_at IS NULL
  `;
  if (!source) return fail(err.notFound("Ingest source"));
  if (!source.enabled) return fail({ code: "PULSE_SOURCE_DISABLED", status: 409, message: "Pulse source is disabled" });
  if (!source.writable)
    return fail({
      code: "PULSE_BASE_NOT_WRITABLE",
      status: 409,
      message: "Pulse base is not writable. Wait for its operation or retry the failed operation.",
    });
  return ok({ id: source.id, baseId: source.base_id });
};
