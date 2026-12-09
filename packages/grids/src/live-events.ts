import { z } from "zod";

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

export type GridsV2LiveEvent = z.infer<typeof GridsV2LiveEventSchema>;
