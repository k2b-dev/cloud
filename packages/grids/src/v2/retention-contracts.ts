import { z } from "zod";

/** Same day range as Grids' existing retention contract; no default period. */
export const RetentionDaysSchema = z.number().int().min(1).max(36_500);
export const RetentionTableSchema = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const Reason = z.string().trim().min(1).max(1000);
const Revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Stamp = z.string().datetime({ offset: true });

/** null disables destruction eligibility; it never means zero days. */
export const RetentionPolicyInputSchema = z
  .object({ tableId: z.string().uuid(), revision: Revision, minimumDays: RetentionDaysSchema.nullable() })
  .strict();
export type RetentionPolicyInput = z.infer<typeof RetentionPolicyInputSchema>;
export const RetentionPolicySchema = z
  .object({
    baseId: z.string().uuid(),
    tableId: z.string().uuid(),
    table: RetentionTableSchema,
    minimumDays: RetentionDaysSchema.nullable(),
    revision: Revision,
    updatedAt: Stamp,
    updatedBy: z.string(),
  })
  .strict();
export type RetentionPolicy = z.infer<typeof RetentionPolicySchema>;

/** Display snapshot without a row lock; writes verify the current table identity and policy revision under lock. */
export const TableRetentionSchema = z.object({
  tableId: z.string().uuid(),
  schemaVersion: z.number().int().nonnegative(),
  policy: RetentionPolicySchema.nullable(),
  /** Current caller has Manage; a display hint, rechecked on every write. */
  editable: z.boolean(),
});
export type TableRetention = z.infer<typeof TableRetentionSchema>;

export const HoldScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("base") }).strict(),
  z.object({ type: z.literal("table"), table: RetentionTableSchema, tableId: z.string().uuid() }).strict(),
]);
/** Caller-chosen UUID makes a lost create response safely replayable. Scope and reason never change. */
export const HoldInputSchema = z.object({ id: z.string().uuid(), scope: HoldScopeSchema, reason: Reason }).strict();
export type HoldInput = z.infer<typeof HoldInputSchema>;
export const ReleaseHoldInputSchema = z.object({ reason: Reason }).strict();
export type ReleaseHoldInput = z.infer<typeof ReleaseHoldInputSchema>;
export const HoldSchema = z
  .object({
    id: z.string().uuid(),
    baseId: z.string().uuid(),
    scope: HoldScopeSchema,
    reason: Reason,
    createdAt: Stamp,
    createdBy: z.string(),
    releasedAt: Stamp.nullable(),
    releasedBy: z.string().nullable(),
    releaseReason: Reason.nullable(),
  })
  .strict();
export type Hold = z.infer<typeof HoldSchema>;

/** Match the base/trash pagination budget: default 100, at most 1,000 entries. */
export const RetentionPageInputSchema = z
  .object({ after: z.string().min(1).max(512).optional(), limit: z.number().int().min(1).max(1000).default(100) })
  .strict();
export type RetentionPageInput = z.input<typeof RetentionPageInputSchema>;
export const HoldPageInputSchema = RetentionPageInputSchema.extend({
  status: z.enum(["all", "active", "released"]).default("active"),
  tableId: z.string().uuid().optional(),
});
export type HoldPageInput = z.input<typeof HoldPageInputSchema>;
export type RetentionPage<T> = { entries: T[]; next: string | null };
/**
 * Where the review's counts stop: the API's page maximum (`RetentionPageInputSchema`). A count of one more means "more than
 * 1,000", so a large trash is never counted whole.
 */
export const EXPIRED_COUNT_CAP = 1000;

/** What a base keeps and what holds it, as sentences of its settings (`retentionSummary`). */
export const RetentionSummarySchema = z.object({
  /** The tables with a period, by their labels, grouped by period, the longest first. */
  periods: z.array(z.object({ days: z.number().int().positive(), tables: z.array(z.string()) })),
  /** How many tables keep their records without a period. */
  without: z.number().int().nonnegative(),
  /** The holds in force, the oldest first; `table` is absent for a hold on the whole base. */
  holds: z.array(z.object({ id: z.string(), reason: z.string(), table: z.string().optional(), since: z.string(), by: z.string() })),
  /** More holds apply than the summary names. */
  more: z.boolean(),
});
export type RetentionSummary = z.infer<typeof RetentionSummarySchema>;

/** The count of a base's review as its settings name it: drafts past their period and the held ones, up to the cap + 1. */
export const ExpiredCountSchema = z.object({
  records: z
    .number()
    .int()
    .nonnegative()
    .max(EXPIRED_COUNT_CAP + 1),
  held: z
    .number()
    .int()
    .nonnegative()
    .max(EXPIRED_COUNT_CAP + 1),
});
export type ExpiredCount = z.infer<typeof ExpiredCountSchema>;

/** What a base's settings show of its retention, read together; each part `null` while it cannot be read. */
export const SettingsRetentionSchema = z.object({
  summary: RetentionSummarySchema.nullable(),
  expired: ExpiredCountSchema.nullable(),
});
export type SettingsRetention = z.infer<typeof SettingsRetentionSchema>;

const RecordId = z.string().regex(/^[1-9][0-9]{0,15}$/);
export const ReviewedRecordSchema = z
  .object({
    table: RetentionTableSchema,
    tableId: z.string().uuid(),
    recordId: RecordId,
    revision: Revision,
    deletionId: z.string().uuid(),
  })
  .strict();
export const ExpiredRecordSchema = ReviewedRecordSchema.extend({
  deletedAt: Stamp,
  eligibleAt: Stamp,
  held: z.boolean(),
  /** The table's label and the draft's name: its title field (cut as titles are), else the table's word for one record and its number. */
  tableLabel: z.string(),
  title: z.string(),
});
export type ExpiredRecord = z.infer<typeof ExpiredRecordSchema>;
/** Same maximum selection as physical purge/backup cleanup; each item still rechecks its guard. */
export const DestroyRecordsInputSchema = z
  .object({
    generation: Revision,
    items: z.array(ReviewedRecordSchema).min(1).max(20),
  })
  .strict();
export type DestroyRecordsInput = z.infer<typeof DestroyRecordsInputSchema>;
