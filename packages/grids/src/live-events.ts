import { z } from "zod";
import { ShortIdSchema } from "./contracts";
import type { PublicWorkflowRunEvent } from "./frontend/_components/workflows/workflow-run-public-event";

/**
 * A record change that open views of a table apply, on the live channel
 * `records`. `grids.enqueue_record_event()` writes it in SQL, so its shape is
 * fixed there too.
 */
export const GridsRecordLiveEventSchema = z
  .object({
    type: z.enum(["record.created", "record.updated", "record.deleted", "record.restored", "record.finalized"]),
    tableId: ShortIdSchema,
    recordId: ShortIdSchema,
    version: z.number().int().positive().nullable(),
  })
  .strict();

/** A change of a Base's structure or access, on the live channel `metadata`. Open pages check the workspace revision. */
export const GridsMetadataLiveEventSchema = z
  .object({
    type: z.enum([
      "base.updated",
      "base.deleted",
      "base.restored",
      "table.created",
      "table.updated",
      "table.deleted",
      "table.restored",
      "field.created",
      "field.updated",
      "field.deleted",
      "field.restored",
      "field.reordered",
      "view.created",
      "view.updated",
      "view.deleted",
      "view.restored",
      "form.created",
      "form.updated",
      "form.deleted",
      "form.restored",
      "workflow.created",
      "workflow.updated",
      "workflow.deleted",
      "workflow.restored",
      "access.changed",
    ]),
  })
  .strict();

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks what readers of a run update rely on; the summary's remaining fields are the run API's. */
const isRunLiveEvent = (value: unknown): value is PublicWorkflowRunEvent =>
  isRecord(value) &&
  value.v === 1 &&
  ShortIdSchema.safeParse(value.workflowId).success &&
  isRecord(value.run) &&
  ShortIdSchema.safeParse(value.run.id).success &&
  value.run.workflowId === value.workflowId &&
  typeof value.run.status === "string" &&
  Array.isArray(value.steps) &&
  value.steps.every((step) => isRecord(step) && typeof step.key === "string");

/** A transition of a workflow run with its changed steps, on the live channel `runs`. */
export const GridsRunLiveEventSchema = z.custom<PublicWorkflowRunEvent>(isRunLiveEvent, "Invalid workflow run update");

/**
 * A change of a Grids v2 base, on the live channel `v2`: a record saved or deleted (its table, id and revision), or
 * a schema change (the new version). Open screens of the base apply it or read again; a missed one is made good by
 * the snapshot a reconnect reads.
 */
export const GridsV2LiveEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.enum(["v2.record.saved", "v2.record.deleted"]),
      action: z.enum(["trash", "restore", "purge"]).optional(),
      table: z.string().min(1).max(128),
      record: z.number().int().positive(),
      revision: z.number().int().nonnegative().nullable(),
    })
    .strict(),
  z.object({ type: z.enum(["v2.schema.changed", "v2.base.restored"]), version: z.number().int().positive() }).strict(),
  z.object({ type: z.literal("v2.retention.changed") }).strict(),
  z
    .object({ type: z.literal("v2.trash.changed"), action: z.enum(["trash", "restore", "purge_started", "purge"]), deletionId: z.uuid() })
    .strict(),
]);

export const GridsLiveEventSchema = z.union([
  GridsRecordLiveEventSchema,
  GridsMetadataLiveEventSchema,
  GridsRunLiveEventSchema,
  GridsV2LiveEventSchema,
]);

export type GridsRecordLiveEvent = z.infer<typeof GridsRecordLiveEventSchema>;
export type GridsMetadataLiveEvent = z.infer<typeof GridsMetadataLiveEventSchema>;
export type GridsV2LiveEvent = z.infer<typeof GridsV2LiveEventSchema>;
