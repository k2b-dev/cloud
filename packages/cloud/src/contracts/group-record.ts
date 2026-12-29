import { z } from "zod";

/** The first of a list that has no bound, and how many it holds. */
const listOf = <T extends z.ZodType>(item: T) => z.object({ count: z.number().int().nonnegative(), items: z.array(item) });

/** One group of Administration › Sign-in › Groups, as its record shows it; its members come as their own list. */
export const GroupRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  label: z.string().optional(),
  description: z.string().nullable(),
  source: z.enum(["core", "freeipa"]),
  /** Core's own groups only: what stands directly inside it, who manages it, and what contains it. */
  inside: listOf(z.object({ id: z.string(), name: z.string(), label: z.string().optional(), members: z.number().int().nonnegative() })),
  managers: listOf(
    z.object({
      id: z.string(),
      kind: z.enum(["person", "guest", "service_account", "group"]),
      name: z.string(),
      label: z.string().optional(),
      avatarHash: z.string().nullable(),
    }),
  ),
  /** `grants`: what its members inherit from it; null for anyone but an administrator. */
  parents: listOf(
    z.object({ id: z.string(), name: z.string(), label: z.string().optional(), grants: z.number().int().nonnegative().nullable() }),
  ),
  /** What it opens; null for anyone but an administrator. */
  opens: z
    .object({
      apps: z.array(z.object({ id: z.string(), manages: z.boolean() })),
      /** Single mailboxes, stores and spaces shared with it. */
      grants: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type GroupRecord = z.infer<typeof GroupRecordSchema>;
