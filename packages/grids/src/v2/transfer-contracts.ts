import { slugify } from "@k2b/stdlib";
import { z } from "zod";

/** The export's creation day in UTC; retries keep the stored filename. */
export const exportFileName = (name: string, createdAt: string | Date): string =>
  `${slugify(name) || "base"}-${new Date(createdAt).toISOString().slice(0, 10)}.sqlite`;

/** An artifact chunk has the same ceiling as an ordinary rsql response. Uploads and downloads never buffer a base. */
export const TRANSFER_CHUNK_BYTES = 1_048_576;
/** Export snapshot timeout, shared by the connection and one browser progress-check window. */
export const TRANSFER_EXPORT_MS = 120_000;
/** Promotion must reach its final update within 30 s. GC also covers its bounded update, idle and commit windows. */
export const IMPORT_PUBLISH_MS = 30_000;
export const IMPORT_GC_GRACE_MS = 4 * IMPORT_PUBLISH_MS;
/** Transfers keep their files for seven days, matching the job queue's recovery window. */
export const TRANSFER_KEEP_MS = 7 * 24 * 60 * 60_000;
/** Two open slots and a shared retained-artifact budget of two base budgets per owner. */
export const TRANSFER_OWNER_SLOTS = 2;
export const TRANSFER_MAX_RECOVERIES = 3;
/** Public failure reasons. Diagnostic messages, storage errors and subprocess output stay on the server. */
export const TransferErrorCodeSchema = z.enum([
  "import",
  "schema",
  "export",
  "not_found",
  "access_revoked",
  "source_deleted",
  "too_large",
  "upload_incomplete",
  "sum_mismatch",
  "foreign_triggers",
  "import_too_large",
  "import_cleanup_pending",
  "rebuild_timeout",
  "rebuild_killed",
  "fts_residue",
  "fts_protection_unavailable",
  "unavailable",
  "rsql_unavailable",
  "rsql_timeout",
  "queue_unavailable",
  "artifact_missing",
  "artifact_expired",
  "claim_lost",
  "stalled",
  "worker_stopped",
  "transfer_failed",
]);
export type TransferErrorCode = z.infer<typeof TransferErrorCodeSchema>;
export const transferErrorCode = (code: unknown): TransferErrorCode => {
  if (code === "rsql_limit") return "too_large";
  if (code === "fts_purge_disabled") return "fts_protection_unavailable";
  const parsed = TransferErrorCodeSchema.safeParse(code);
  return parsed.success ? parsed.data : "transfer_failed";
};
const checkState = z.enum(["running", "done", "failed"]);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Counters are optional only for retained results written before this contract extension. */
export const TransferCheckSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("is-base"), state: checkState }),
  z.object({ code: z.literal("readable"), state: checkState, tables: count.optional(), records: count.optional() }),
  z.object({ code: z.literal("sums"), state: checkState }),
  z.object({ code: z.literal("search"), state: checkState, done: count.optional(), total: count.optional() }),
  z.object({ code: z.literal("foreign-triggers"), state: z.literal("failed") }),
  z.object({ code: z.literal("sum-mismatch"), state: z.literal("failed"), record: z.string(), field: z.string(), list: z.string() }),
]);
export const TransferSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["export", "import"]),
  status: z.enum(["uploading", "queued", "running", "ready", "failed", "cancelled", "expired"]),
  stage: z.enum(["upload", "snapshot", "validate", "install", "publish", "done"]),
  attempt: z.number().int(),
  fileName: z.string(),
  bytes: z.number(),
  maxBytes: z.number(),
  expectedBytes: z.number().nullable(),
  nextPart: z.number().int(),
  checks: z.array(TransferCheckSchema),
  baseId: z.string().uuid().nullable(),
  error: TransferErrorCodeSchema.nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type Transfer = z.infer<typeof TransferSchema>;
export type TransferCheck = Transfer["checks"][number];
export const TransferInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("export"), key: z.string().uuid(), baseId: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal("import"),
      key: z.string().uuid(),
      name: z.string().trim().min(1).max(200),
      fileName: z.string().min(1).max(255),
      bytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
]);
export type TransferInput = z.infer<typeof TransferInputSchema>;
