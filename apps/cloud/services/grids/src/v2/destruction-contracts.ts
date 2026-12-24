import { err, fail, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { AuditErasureInputSchema } from "../engine/audit-erasure";
import type { DestructionFence } from "../engine/destruction-fence";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";
import { ReviewedRecordSchema } from "./retention-contracts";

// Two independently bounded purge transactions, plus one statement budget for admission and completion.
export const DESTRUCTION_LEASE_MS = 3 * GRIDS_RSQL_BUDGETS.statementMs;
export const DESTRUCTION_MAX_RECOVERIES = 3;
export const AuditDestructionTargetSchema = z.object({ kind: z.literal("audit_images"), selection: AuditErasureInputSchema }).strict();
export const CopyDestructionTargetSchema = z
  .object({
    kind: z.literal("copy"),
    jobId: z.uuid(),
    object: z.string().min(1).max(512),
    createdAt: z.iso.datetime(),
  })
  .strict();
export const DestructionTargetSchema = z.union([ReviewedRecordSchema, AuditDestructionTargetSchema, CopyDestructionTargetSchema]);
export type DestructionTarget = z.infer<typeof DestructionTargetSchema>;
export const DestructionInputSchema = z
  .object({
    id: z.uuid(),
    generation: z.number().int().nonnegative(),
    items: z.array(DestructionTargetSchema).min(1).max(20),
  })
  .strict()
  .refine(({ items }) => {
    const keys = items.map((item) =>
      "kind" in item
        ? `content:${item.kind === "copy" ? item.jobId : item.selection.jobId}`.toLowerCase()
        : `record:${item.tableId.toLowerCase()}:${item.recordId}`,
    );
    const copies = items.flatMap((item) => ("kind" in item && item.kind === "copy" ? [item.object] : []));
    return new Set(keys).size === keys.length && new Set(copies).size === copies.length;
  }, "Select each target and content job ID once.");
export type DestructionInput = z.infer<typeof DestructionInputSchema>;
export const DestructionItemSchema = DestructionTargetSchema.and(
  z.object({
    state: z.enum(["pending", "running", "done", "failed", "unknown"]),
    error: z.object({ code: z.string(), message: z.string(), status: z.number() }).nullable(),
  }),
);
export const DestructionSchema = z.object({
  id: z.uuid(),
  baseId: z.uuid(),
  generation: z.number().int().nonnegative(),
  status: z.enum(["queued", "running", "cancelling", "done", "failed", "cancelled"]),
  attempt: z.number().int().positive(),
  items: z.array(DestructionItemSchema).min(1).max(20),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Destruction = z.infer<typeof DestructionSchema>;
export type DestructionClaim = DestructionFence & { attempt: number; item: number };

/** Called under the same base lock as both purge transactions. A stored selection never grants permission. */
export async function checkDestructionClaim(tx: SQL, baseId: string, claim: DestructionClaim) {
  const [row] = await tx`SELECT 1 FROM grids.destruction_jobs WHERE id=${claim.id}::uuid AND base_id=${baseId}::uuid
    AND status='running' AND attempt=${claim.attempt} AND fence=${claim.fence}
    AND heartbeat_at>clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond'
    AND results->(${claim.item}::int)->>'state' IN ('running','unknown')`;
  return row ? ok() : fail(err.conflict("This destruction claim stopped. Read the job result before retrying."));
}
