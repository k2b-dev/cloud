import { z } from "zod";

/** What an account of the administration's people list is: a person of the house, a guest from outside, or a service account of the organization. */
export const PeopleKindSchema = z.enum(["person", "guest", "service_account"]);
export type PeopleKind = z.infer<typeof PeopleKindSchema>;

/** Why an account needs an administrator; the list shows these first, in this order. */
export const PeopleNeedSchema = z.object({
  reason: z.enum([
    /** A Core account whose validity ends within 14 days; Cloud deletes it then. */
    "ends",
    /** A service account whose next API key ends within 14 days. */
    "key",
    /** An administrator who has not signed in for 90 days. */
    "admin",
    /** An invitation nobody has used for 30 days. */
    "invited",
  ]),
  /** When it ends, when the administrator was last here, or when the account was invited. */
  at: z.string(),
});
export type PeopleNeed = z.infer<typeof PeopleNeedSchema>;

export const PeopleEntrySchema = z.object({
  id: z.string(),
  kind: PeopleKindSchema,
  name: z.string(),
  /** The account's handle; a service account has none. */
  handle: z.string().nullable(),
  mail: z.string().nullable(),
  avatarHash: z.string().nullable(),
  source: z.enum(["core", "freeipa"]),
  admin: z.boolean(),
  locked: z.boolean(),
  /** The last day of the account; its calendar day is read in UTC, as it is stored. */
  expires: z.string().nullable(),
  /** The last sign-in, or the last use of a service account's API key. */
  lastSeen: z.string().nullable(),
  /** The first direct group by name, personal Linux groups left out, and how many there are. */
  group: z.object({ id: z.string(), name: z.string(), label: z.string().nullish() }).nullable(),
  groupCount: z.number().int().nonnegative(),
  need: PeopleNeedSchema.nullable(),
});
export type PeopleEntry = z.infer<typeof PeopleEntrySchema>;

/** One page of the list; `total` counts the whole list and comes with the first page only. */
export const PeoplePageSchema = z.object({
  items: z.array(PeopleEntrySchema),
  total: z.number().int().nonnegative().nullable(),
  /** Where the next page starts; null at the end. */
  next: z.string().nullable(),
});
export type PeoplePage = z.infer<typeof PeoplePageSchema>;

const PeopleCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  needs: z.number().int().nonnegative(),
  /** Core accounts that end on each of the next 30 days, from today on. */
  ends: z.array(z.number().int().nonnegative()),
});
/** The figures over the list, for each kind of account, whatever its filters. */
export const PeopleOverviewSchema = z.object({
  person: PeopleCountsSchema,
  guest: PeopleCountsSchema,
  service_account: PeopleCountsSchema,
});
export type PeopleOverview = z.infer<typeof PeopleOverviewSchema>;
