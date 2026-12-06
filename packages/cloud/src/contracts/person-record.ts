import { z } from "zod";
import { PeopleEntrySchema } from "./people";

/** One account of Administration › Sign-in › People, as its record shows it; devices and API keys come beside it. */
export const PersonRecordSchema = PeopleEntrySchema.omit({ group: true, groupCount: true }).extend({
  /** The names an account is made of; an agent has none. */
  givenname: z.string().nullable(),
  sn: z.string().nullable(),
  createdAt: z.string(),
  /** Since when it is locked, where that is known. */
  lockedAt: z.string().nullable(),
  /** The groups it stands in itself, personal Linux groups left out; and those it stands in only through these. */
  groups: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      label: z.string().nullish(),
      description: z.string().nullable(),
      source: z.enum(["core", "freeipa"]),
      /** Manages this group itself. */
      manages: z.boolean(),
    }),
  ),
  inherited: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      label: z.string().nullish(),
      /** Direct groups leading here. Resolve display names and collisions in the reader's locale. */
      via: z.array(z.object({ name: z.string(), label: z.string().nullish() })),
    }),
  ),
  passkeys: z.object({ count: z.number().int().nonnegative(), lastUsedAt: z.string().nullable() }),
});
export type PersonRecord = z.infer<typeof PersonRecordSchema>;
