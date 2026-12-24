import { AccessMemberSchema, PermissionLevelSchema, PrincipalSchema, ServiceAccountCredentialSchema } from "@k2b/cloud/contracts";
import { z } from "zod";
import { BaseColorSchema, BaseIconSchema, BaseTimezoneSchema } from "../base-settings";
import {
  ATTENTION_SOURCES,
  BASE_PAGE_MAX,
  METRIC_TYPES,
  SOURCE_HOUR_MINUTES,
  SOURCE_HOURS,
  SOURCE_KINDS,
  SOURCE_PAGE_MAX,
} from "../contracts";

export { SOURCE_ALERTS_MAX } from "../service/source-alerts";
export { SOURCE_HISTORY_MAX } from "../service/source-history";
export { SOURCE_HOUR_MINUTES, SOURCE_PAGE_MAX };

import { PULSE_EXTERNAL_INGEST_BATCH_LIMIT, PULSE_EXTERNAL_INGEST_COLLECTION_LIMIT } from "../ingest-limits";
import { MetricFiltersSchema } from "../metric-filters";
import { BaseStoreStatusSchema } from "../store/admin-schemas";
import {
  jsonBytes,
  PULSE_EXTERNAL_INGEST_MAX_BYTES,
  validateDimensions,
  validateEventAttributes,
  validateEventPayload,
  validateEventSensitive,
  validateResourceIdentity,
} from "../telemetry-contract";

export const PulseShortIdSchema = z.string().regex(/^[0-9A-Za-z]{6}$/);

const DimensionValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const DimensionsSchema = z
  .record(z.string(), DimensionValueSchema)
  .superRefine((value, context) => {
    const message = validateDimensions(value);
    if (message) context.addIssue({ code: "custom", message });
  })
  .optional();

const EventAttributesSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    const message = validateEventAttributes(value);
    if (message) context.addIssue({ code: "custom", message });
  })
  .optional();

const EventPayloadSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    const message = validateEventPayload(value);
    if (message) context.addIssue({ code: "custom", message });
  })
  .optional();

const EventSensitiveSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    const message = validateEventSensitive(value);
    if (message) context.addIssue({ code: "custom", message });
  })
  .optional();

const ResourceSchema = z
  .strictObject({
    type: z.string().trim().min(1).max(80).describe("Resource type; without a colon."),
    id: z.string().trim().min(1).max(500).describe("Stable resource identifier."),
    label: z.string().trim().min(1).max(240).nullable().optional().describe("Optional display label."),
  })
  .superRefine((resource, context) => {
    const message = validateResourceIdentity(resource.type, resource.id);
    if (message) context.addIssue({ code: "custom", message });
  })
  .nullable()
  .optional();

const MetricSchema = z.strictObject({
  name: z.string().trim().min(1).describe("Metric name."),
  value: z.number().finite().describe("Measured or current value."),
  ts: z.string().datetime().optional().describe("Observation timestamp in ISO 8601; defaults to receipt time."),
  unit: z.string().trim().min(1).nullable().optional().describe("Optional metric unit."),
  type: z.enum(METRIC_TYPES).optional().describe("Metric type; defaults to gauge."),
  sourceId: z.never().optional().describe("Forbidden; the enclosing source supplies this identity."),
  resource: ResourceSchema.describe("Optional resource that produced the observation."),
  dimensions: DimensionsSchema.describe("Indexed dimensions with scalar values."),
});

const EventSchema = z.strictObject({
  kind: z.string().trim().min(1).describe("Event kind such as page_view."),
  ts: z.string().datetime().optional().describe("Observation timestamp in ISO 8601; defaults to receipt time."),
  value: z.number().finite().nullable().optional().describe("Measured or current value."),
  sourceId: z.never().optional().describe("Forbidden; the enclosing source supplies this identity."),
  actorId: z.string().trim().min(1).nullable().optional().describe("Optional pseudonymous actor identifier."),
  sessionId: z.string().trim().min(1).nullable().optional().describe("Optional pseudonymous session identifier."),
  correlationId: z.string().trim().min(1).nullable().optional().describe("Optional correlation identifier."),
  resource: ResourceSchema.describe("Optional resource that produced the observation."),
  dimensions: DimensionsSchema.describe("Indexed dimensions with scalar values."),
  attributes: EventAttributesSchema.describe("Indexed event attributes."),
  sensitive: EventSensitiveSchema.describe("Sensitive fields governed by shorter retention."),
  payload: EventPayloadSchema.describe("Non-indexed event payload."),
});

const StateSchema = z.strictObject({
  key: z.string().trim().min(1).describe("State key."),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).describe("Measured or current value."),
  ts: z.string().datetime().optional().describe("Observation timestamp in ISO 8601; defaults to receipt time."),
  sourceId: z.never().optional().describe("Forbidden; the enclosing source supplies this identity."),
  resource: ResourceSchema.describe("Optional resource that produced the observation."),
  dimensions: DimensionsSchema.describe("Indexed dimensions with scalar values."),
});

export const IngestBatchSchema = z
  .strictObject({
    metrics: z.array(MetricSchema).max(PULSE_EXTERNAL_INGEST_COLLECTION_LIMIT).optional().describe("Metric samples, at most 500."),
    events: z.array(EventSchema).max(PULSE_EXTERNAL_INGEST_COLLECTION_LIMIT).optional().describe("Events, at most 500."),
    states: z
      .array(StateSchema)
      .max(PULSE_EXTERNAL_INGEST_COLLECTION_LIMIT)
      .optional()
      .describe("Current state observations, at most 500."),
  })
  .refine(
    (batch) =>
      (batch.metrics?.length ?? 0) + (batch.events?.length ?? 0) + (batch.states?.length ?? 0) <= PULSE_EXTERNAL_INGEST_BATCH_LIMIT,
    { message: `Ingest batch exceeds ${PULSE_EXTERNAL_INGEST_BATCH_LIMIT} total items` },
  )
  .superRefine((batch, context) => {
    const bytes = jsonBytes(batch);
    if (bytes === null) context.addIssue({ code: "custom", message: "Ingest batch must be valid JSON" });
    else if (bytes > PULSE_EXTERNAL_INGEST_MAX_BYTES)
      context.addIssue({ code: "custom", message: `Ingest batch cannot exceed ${PULSE_EXTERNAL_INGEST_MAX_BYTES} bytes` });
  });

export const CreateBaseSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_000).nullable().optional(),
});

export const UpdateBaseSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1_000).nullable().optional(),
    icon: BaseIconSchema.optional(),
    color: BaseColorSchema.optional(),
    timezone: BaseTimezoneSchema.optional(),
    rawRetentionDays: z.number().int().min(1).max(3650).optional(),
    rollupRetentionDays: z.number().int().min(1).max(3650).optional(),
    sensitiveRetentionHours: z.number().int().min(1).max(8760).optional(),
    confirmShorterRetention: z.boolean().optional(),
    expectedRetention: z
      .object({
        rawRetentionDays: z.number().int().min(1).max(3650),
        rollupRetentionDays: z.number().int().min(1).max(3650),
        sensitiveRetentionHours: z.number().int().min(1).max(8760),
      })
      .optional(),
  })
  .strict();

export const GrantBaseAccessSchema = z.object({
  principal: PrincipalSchema,
  permission: PermissionLevelSchema.exclude(["none"]),
});

export const UpdateBaseAccessSchema = z.object({
  permission: PermissionLevelSchema.exclude(["none"]),
});

export const SourceStatusSchema = z.object({
  newestDataAt: z.string().nullable(),
  throttled: z.boolean(),
  throttledAt: z.string().nullable(),
  refusedHistograms: z.array(z.object({ family: z.string(), reason: z.string() })).max(20),
  skippedSummaries: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
  rejected: z
    .object({
      last24h: z.number().int().nonnegative(),
      lastReason: z.string().max(300).nullable(),
      lastAt: z.string().nullable(),
    })
    .optional(),
});

export const CreateSourceSchema = z.strictObject({
  kind: z.enum(SOURCE_KINDS),
  name: z.string().trim().min(1).max(120),
  endpointUrl: z.string().trim().min(1).max(2_000).nullable().optional(),
  bearerToken: z.string().trim().min(1).nullable().optional(),
  scrapeIntervalSeconds: z.number().int().min(60).max(86_400).multipleOf(60).nullable().optional(),
  metricFilters: MetricFiltersSchema.optional(),
  expectEverySeconds: z.number().int().positive().max(2_147_483_647).nullable().optional(),
  expectDailyBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
});

export const CreateSourceApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime().nullable().optional(),
  permission: z.literal("write").default("write"),
});

export const UpdateSourceSchema = z.strictObject({
  expectedRevision: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  endpointUrl: z.string().trim().min(1).max(2_000).nullable().optional(),
  bearerToken: z.string().trim().min(1).nullable().optional(),
  scrapeIntervalSeconds: z.number().int().min(60).max(86_400).multipleOf(60).nullable().optional(),
  metricFilters: MetricFiltersSchema.optional(),
  expectEverySeconds: z.number().int().positive().max(2_147_483_647).nullable().optional(),
  expectDailyBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
});

export const MessageSchema = z.object({ message: z.string() });

export const BaseSchema = z.object({
  memberCount: z.number().int().nonnegative(),
  members: z.array(AccessMemberSchema).max(3).optional(),
  store: BaseStoreStatusSchema,
  shortId: PulseShortIdSchema,
  icon: BaseIconSchema,
  color: BaseColorSchema,
  timezone: BaseTimezoneSchema,
  id: PulseShortIdSchema,
  name: z.string(),
  description: z.string().nullable(),
  rawRetentionDays: z.number(),
  rollupRetentionDays: z.number(),
  sensitiveRetentionHours: z.number(),
  createdBy: z.string().nullable(),
  deletionStartedAt: z.string().nullable(),
  deletionFailedAt: z.string().nullable(),
  deletionError: z.string().nullable(),
  dataClearStartedAt: z.string().nullable(),
  dataClearCompletedAt: z.string().nullable(),
  dataClearFailedAt: z.string().nullable(),
  dataClearError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const StoreOutageSchema = z.object({ unavailable: z.boolean(), since: z.string().nullable() });

/** One base as its read route returns it: the list fields plus the live store outage the Sources tab re-checks. */
export const BaseReadSchema = BaseSchema.extend({ outage: StoreOutageSchema });

export const BasePageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(BASE_PAGE_MAX).optional().describe(`Bases per page, ${BASE_PAGE_MAX} at most and by default`),
  offset: z.coerce.number().int().min(0).optional().describe("Bases to skip, for the next page"),
  q: z.string().trim().max(200).optional().describe("Only bases whose name or description contains these words"),
});
export const SourcePageQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SOURCE_PAGE_MAX)
    .optional()
    .describe(`Sources per page, ${SOURCE_PAGE_MAX} at most and by default`),
  offset: z.coerce.number().int().min(0).optional().describe("Sources to skip, for the next page"),
  q: z.string().trim().max(200).optional().describe("Only sources whose name contains these words"),
});
export const SourceFiguresSchema = z.object({
  total: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  failingCount: z.number().int().nonnegative(),
  staleCount: z.number().int().nonnegative().describe("Enabled sources that do not fail but missed their expected delivery"),
  waiting: z.number().int().nonnegative().describe("Enabled sources that have never delivered"),
  attention: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(SOURCE_KINDS),
        state: z.enum(["error", "stale"]),
        since: z.string().nullable(),
        error: z.string().nullable(),
        lastDataAt: z.string().nullable(),
        expectEverySeconds: z.number().int().nullable(),
        expectDailyBy: z.string().nullable(),
      }),
    )
    .max(ATTENTION_SOURCES)
    .describe(`The first ${ATTENTION_SOURCES} sources that need attention: failing ones first, newest failure first, then stale ones`),
  newestAt: z.string().nullable().describe("When the newest values of any source came; null before the first"),
  readAt: z.string().describe("The server's time of this answer, the reference for overdue sources"),
  today: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe("Values delivered today in the base's zone; null while the store cannot answer"),
});

export const SourceSchema = z.object({
  seriesCount: z.number().int().nonnegative().optional(),
  todayCount: z.number().int().nonnegative().nullable().optional(),
  hourly: z
    .array(z.number().int().nonnegative())
    .length(SOURCE_HOURS)
    .optional()
    .describe(`In a page of the list (up to 100 sources): values in each of the last ${SOURCE_HOURS} hours, oldest first`),
  id: PulseShortIdSchema,
  baseId: PulseShortIdSchema,
  kind: z.enum(SOURCE_KINDS),
  name: z.string(),
  enabled: z.boolean(),
  endpointUrl: z.string().nullable(),
  bearerTokenConfigured: z.boolean(),
  scrapeIntervalSeconds: z.number().nullable(),
  metricFilters: MetricFiltersSchema,
  revision: z.number().int().positive(),
  expectEverySeconds: z.number().int().nullable(),
  expectDailyBy: z.string().nullable(),
  staleSince: z.string().nullable(),
  status: SourceStatusSchema,
  lastSeenAt: z.string().nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SourceEventSchema = z.object({
  at: z.string(),
  kind: z.enum(["created", "updated", "stale", "fresh"]),
  actor: z.object({ kind: z.enum(["user", "service_account"]), name: z.string() }).nullable(),
});

export const SourceAlertSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(["ok", "pending", "firing", "no_data", "error"]),
  severity: z.enum(["warn", "critical"]).nullable(),
  since: z.string().nullable(),
});

export const FetchMinuteSchema = z.object({
  slot: z.enum(["ok", "bad", "none"]).describe("ok: every fetch of the minute worked; bad: one failed; none: none ran"),
  values: z.number().int().nonnegative().describe("Values the minute's fetches brought"),
});

export const SourceScrapeSchema = z.object({
  id: z.string(),
  sourceId: PulseShortIdSchema,
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number(),
  success: z.boolean(),
  metrics: z.number(),
  events: z.number(),
  states: z.number(),
  errorMessage: z.string().nullable(),
});

export const SourceApiKeySchema = ServiceAccountCredentialSchema.extend({
  permission: PermissionLevelSchema,
});
