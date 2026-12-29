import { z } from "zod";

/** Someone in a group: directly, through groups it contains, or both. */
export const GroupMemberEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["person", "guest", "service_account"]),
  name: z.string(),
  avatarHash: z.string().nullable(),
  direct: z.boolean(),
  /** The contained groups they stand in themselves, by name; FreeIPA's nesting stays with FreeIPA. */
  via: z.array(z.string()),
  /** Manages this group themselves. */
  manages: z.boolean(),
});
export type GroupMemberEntry = z.infer<typeof GroupMemberEntrySchema>;

export const GroupMembersPageSchema = z.object({
  items: z.array(GroupMemberEntrySchema),
  /** With the first page only: everyone, those who are in it directly, and how many the search found. */
  totals: z.object({ all: z.number().int(), direct: z.number().int(), found: z.number().int() }).nullable(),
  next: z.string().nullable(),
});
export type GroupMembersPage = z.infer<typeof GroupMembersPageSchema>;
