import { z } from "zod";

/** An artifact chunk has the same ceiling as an ordinary rsql response. Uploads and downloads never buffer a base. */
export const TRANSFER_CHUNK_BYTES = 1_048_576;
/** Promotion must reach its final update within 30 s. GC also covers its bounded update, idle and commit windows. */
export const IMPORT_PUBLISH_MS = 30_000;
export const IMPORT_GC_GRACE_MS = 4 * IMPORT_PUBLISH_MS;
/** Transfers keep their files for seven days, matching the job queue's recovery window. */
export const TRANSFER_KEEP_MS = 7 * 24 * 60 * 60_000;
/** One upload and one download slot, each reserving at most one base budget per owner. */
export const TRANSFER_OWNER_SLOTS = 2;
export const TRANSFER_MAX_RECOVERIES = 3;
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
  checks: z.array(
    z.object({ code: z.enum(["is-base", "readable", "sums", "search", "foreign-triggers"]), state: z.enum(["running", "done", "failed"]) }),
  ),
  baseId: z.string().uuid().nullable(),
  error: z.string().nullable(),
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
