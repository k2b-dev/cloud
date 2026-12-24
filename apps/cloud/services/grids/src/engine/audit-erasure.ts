import { z } from "zod";
import { auditErasureDdl, auditNoUpdate } from "./audit-erasure-ddl";
import { AUDIT_EVENT_METADATA_SQL } from "./audit-event";
import { type AuditImageEntry, auditImageInventory } from "./audit-images";
import { type DestructionFence, destructionFenceGuard } from "./destruction-fence";
import { checkSchemaTransaction, writeEnvelope } from "./schema-sql";
import { type BaseStore, GRIDS_QUERY_BYTES, GridsDbError } from "./store";

/** Matches the existing explicit destruction batch budget: at most twenty independent targets. */
export const AuditErasureInputSchema = z
  .object({
    jobId: z.uuid(),
    schemaVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    throughAuditId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    binding: z.string().max(GRIDS_QUERY_BYTES),
    items: z
      .array(
        z
          .object({
            auditId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            tableId: z.uuid(),
            before: z.boolean(),
            after: z.boolean(),
          })
          .strict()
          .refine((item) => item.before || item.after),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .refine((input) => new Set(input.items.map((item) => item.auditId)).size === input.items.length);
export type AuditErasureInput = z.infer<typeof AuditErasureInputSchema>;
export type AuditErasureTarget = AuditErasureInput["items"][number] & { event: AuditImageEntry };

/** Receipt metadata only; the longest Cloud request actor is service_account: followed by a UUID. */
export const AuditErasureReceiptSchema = z.object({
  job_id: z.uuid(),
  audit_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  table_id: z.uuid(),
  actor: z
    .string()
    .min(1)
    .max("service_account:".length + 36),
  at: z.iso.datetime(),
  erase_before: z.union([z.literal(0), z.literal(1)]),
  erase_after: z.union([z.literal(0), z.literal(1)]),
});

/**
 * Trusted engine entry, never caller SQL. The service holds its base lock through this call and rechecks current
 * authority, Holds and expiry in authorize. That callback receives engine evidence, never request timestamps.
 * This clears only images in this object; backups, files and physical storage completion are separate targets.
 */
export async function eraseAuditImages(
  store: BaseStore,
  input: AuditErasureInput,
  context: {
    actor: string;
    now: string;
    authorize: (targets: AuditErasureTarget[]) => Promise<void>;
    claim?: DestructionFence;
    beforeWrite?: () => void;
  },
): Promise<void> {
  const parsed = AuditErasureInputSchema.safeParse(input);
  if (
    !parsed.success ||
    !AuditErasureReceiptSchema.shape.actor.safeParse(context.actor).success ||
    !AuditErasureReceiptSchema.shape.at.safeParse(context.now).success
  )
    throw new GridsDbError("invalid audit-image erasure", "range");
  const selection = parsed.data;
  const page = await auditImageInventory(store, {
    throughAuditId: selection.throughAuditId,
    binding: selection.binding,
    auditIds: selection.items.map((item) => item.auditId),
    limit: selection.items.length,
  });
  if (!page.complete || page.entries.length !== selection.items.length)
    throw new GridsDbError("unresolved audit provenance", "table_identity");
  const targets = selection.items.map((item) => {
    const event = page.entries.find((entry) => entry.auditId === item.auditId)!;
    if (event.tableId !== item.tableId.toLowerCase()) throw new GridsDbError("audit incarnation changed", "table_identity");
    return { ...item, event };
  });
  // A replay still requires live authorization, including after a later policy extension or Hold.
  await context.authorize(targets);
  const statements = writeEnvelope(selection.schemaVersion, context.actor, context.now, [
    ...(context.claim ? [destructionFenceGuard(context.claim)] : []),
    ...auditErasureDdl.map((sql) => ({ sql })),
    // Atomically upgrade an older object's unconditional guard. No unguarded commit is possible.
    { sql: "DROP TRIGGER grids_audit_no_update" },
    { sql: auditNoUpdate },
    { sql: "INSERT INTO grids_meta(key,value) VALUES ('audit_erasure',?)", params: [selection.jobId] },
    ...selection.items.flatMap((item) => [
      {
        sql: `INSERT INTO grids_audit_erasures(job_id,audit_id,table_id,actor,at,erase_before,erase_after)
          SELECT ?,?,?,?,?,?,? FROM grids_audit WHERE id=? AND (NOT ? OR typeof(before)<>'null') AND (NOT ? OR typeof(after)<>'null')
            AND NOT EXISTS (SELECT 1 FROM grids_audit_erasures WHERE job_id=? AND audit_id=?)`,
        params: [
          selection.jobId,
          item.auditId,
          item.tableId.toLowerCase(),
          context.actor,
          context.now,
          Number(item.before),
          Number(item.after),
          item.auditId,
          Number(item.before),
          Number(item.after),
          selection.jobId,
          item.auditId,
        ],
      },
      {
        // A changed replay aborts the whole batch. Never reuse a job receipt for a different selection or actor.
        sql: `INSERT INTO grids_meta(key,value) SELECT NULL,'invalid replay' WHERE NOT EXISTS (
          SELECT 1 FROM grids_audit_erasures WHERE job_id=? AND audit_id=? AND table_id=? AND actor=? AND erase_before=? AND erase_after=?)`,
        params: [selection.jobId, item.auditId, item.tableId.toLowerCase(), context.actor, Number(item.before), Number(item.after)],
      },
      {
        sql: `INSERT INTO grids_meta(key,value) SELECT 'audit_event:'||id,${AUDIT_EVENT_METADATA_SQL} FROM grids_audit
          WHERE id=? AND NOT EXISTS (SELECT 1 FROM grids_meta WHERE key='audit_event:'||grids_audit.id)`,
        params: [item.auditId],
      },
      {
        sql: `UPDATE grids_audit SET before=CASE WHEN ? THEN NULL ELSE before END, after=CASE WHEN ? THEN NULL ELSE after END
          WHERE id=? AND EXISTS (SELECT 1 FROM grids_audit_erasures WHERE job_id=? AND audit_id=? AND at=?)`,
        params: [Number(item.before), Number(item.after), item.auditId, selection.jobId, item.auditId, context.now],
      },
    ]),
    { sql: "DELETE FROM grids_meta WHERE key='audit_erasure'" },
  ]);
  checkSchemaTransaction(statements);
  context.beforeWrite?.();
  await store.transaction(statements);
}
