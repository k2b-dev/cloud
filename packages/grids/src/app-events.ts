import { z } from "zod";

export const gridsEvents = {
  "v2_base.restored": {
    version: 1,
    title: "Base restored",
    description: "A backup became the current generation. Reload the base; earlier writes precede this event.",
    subject: "v2_base",
    place: "v2_base",
    schema: z.strictObject({ version: z.number().int().positive() }),
  },

  "v2_base.trash_changed": {
    version: 1,
    title: "Base trash changed",
    description:
      "A whole base entered or left the trash, or its permanent removal started or completed. A purge intent remains visible and retryable after a storage failure.",
    subject: "v2_base",
    place: "v2_base",
    schema: z.strictObject({ action: z.enum(["trash", "restore", "purge_started", "purge"]), deletionId: z.uuid() }),
  },

  "v2_record.saved": {
    version: 1,
    title: "Record saved",
    description:
      "A record of a Grids base was created or changed. `change` increases monotonically per base, including across restores; a repeat of the same change has the same number.",
    subject: "v2_base",
    place: "v2_base",
    schema: z.strictObject({
      table: z.string().min(1).max(128),
      record: z.number().int().positive(),
      revision: z.number().int().nonnegative(),
      created: z.boolean(),
      action: z.enum(["trash", "restore", "purge"]).optional(),
      change: z.number().int().positive(),
    }),
  },

  "v2_record.finalized": {
    version: 1,
    title: "Record finalised",
    description: "A record became immutable. Follows the saved event for the same change; retries retain the same event ID.",
    subject: "v2_base",
    place: "v2_base",
    schema: z.strictObject({
      table: z.string().min(1).max(128),
      record: z.number().int().positive(),
      revision: z.number().int().nonnegative(),
      change: z.number().int().positive(),
    }),
  },

  "v2_record.deleted": {
    version: 1,
    title: "Record deleted",
    description:
      "A record of a Grids base was deleted. `change` increases monotonically per base, including across restores; a repeat of the same change has the same number.",
    subject: "v2_base",
    place: "v2_base",
    schema: z.strictObject({
      table: z.string().min(1).max(128),
      record: z.number().int().positive(),
      action: z.enum(["trash", "restore", "purge"]).optional(),
      change: z.number().int().positive(),
    }),
  },
} as const;
