import { z } from "zod";

const FirstOfSchema = z.object({
  /** How many there are. */
  count: z.number().int().nonnegative(),
  /** The first by name; a list that holds one names it, a longer one counts. */
  first: z.string().nullable(),
  /** Verbatim label when the summary names a single group. */
  label: z.string().optional(),
});

/** A group of Administration › Sign-in › Groups, as its list shows it. */
export const GroupDirectoryEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  label: z.string().optional(),
  description: z.string().nullable(),
  source: z.enum(["core", "freeipa"]),
  /** Everyone in it, also through the groups it contains. */
  members: z.number().int().nonnegative(),
  /** The groups directly inside it, and who manages it: Core's own groups only. */
  inside: FirstOfSchema,
  managers: FirstOfSchema,
  /** The apps it opens, by id; empty for anyone but an administrator. */
  apps: z.array(z.string()),
});
export type GroupDirectoryEntry = z.infer<typeof GroupDirectoryEntrySchema>;

export const GroupDirectoryPageSchema = z.object({
  items: z.array(GroupDirectoryEntrySchema),
  /** How many groups of each source the whole list holds; with the first page only. */
  totals: z.object({ core: z.number().int().nonnegative(), freeipa: z.number().int().nonnegative() }).nullable(),
  /** Where the next page starts; null at the end. */
  next: z.string().nullable(),
});
export type GroupDirectoryPage = z.infer<typeof GroupDirectoryPageSchema>;

/** Who administers this Cloud: how many, and the first by name. */
export const AdministratorsSchema = z.object({
  total: z.number().int().nonnegative(),
  first: z.array(z.object({ id: z.string(), name: z.string(), avatarHash: z.string().nullable() })),
});
export type Administrators = z.infer<typeof AdministratorsSchema>;
