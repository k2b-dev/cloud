import { z } from "zod";

/**
 * Upper bounds of one call, from the write cost measured on the test VM while the call holds its source's write lock:
 * at these bounds a first snapshot took 30 s and a complete snapshot 38-44 s; at 10,000 accounts it took 3 and 11
 * minutes. The largest measured installation had 290 directory accounts and 188 groups; ~7x headroom.
 */
export const ACCOUNT_SOURCE_LIMITS = {
  accounts: 2_000,
  groups: 1_000,
  memberships: 20_000,
  knownNames: 4_000,
  idRanges: 32,
} as const;

/** Account usernames and group handles: no whitespace, slash or colon (Core reserves `x:y` names). */
export const SourceHandleSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\s:/\p{Cc}]+$/u, "Handles contain no whitespace, slash, colon or control characters");
const externalId = z.string().min(1).max(255);
const instant = z.iso.datetime({ offset: true });
const text = z.string().max(500);

/** One account as its source sees it. The source decides scope; Core never selects an account by email. */
export const SourceAccountSchema = z
  .object({
    externalId,
    handle: SourceHandleSchema,
    profile: z.enum(["user", "guest"]),
    givenName: text,
    familyName: text,
    displayName: text,
    email: z.email().max(320).nullable(),
    expiresAt: instant.nullable(),
    /** Locked in the source: Core signs the account out everywhere and refuses sign-in. */
    locked: z.boolean(),
    /** The source's administrator claim; it applies only while the source may set administrators. */
    admin: z.boolean(),
  })
  .strict();
export type SourceAccount = z.infer<typeof SourceAccountSchema>;

/** Groups are flat: no nesting, no managers. The source resolves its own nesting into memberships. */
export const SourceGroupSchema = z
  .object({
    externalId,
    handle: SourceHandleSchema,
    label: text.nullable(),
    description: z.string().max(2000).nullable(),
  })
  .strict();
export type SourceGroup = z.infer<typeof SourceGroupSchema>;

export const SourceMembershipSchema = z.object({ group: externalId, account: externalId }).strict();
export type SourceMembership = z.infer<typeof SourceMembershipSchema>;

/** Numeric user and group IDs the source owns; Core assigns local Linux IDs outside them. */
export const SourceIdRangeSchema = z
  .object({
    first: z
      .int()
      .min(0)
      .max(2 ** 32 - 1),
    last: z
      .int()
      .min(0)
      .max(2 ** 32 - 1),
  })
  .strict()
  .refine((range) => range.last >= range.first, "last must not be below first");
export type SourceIdRange = z.infer<typeof SourceIdRangeSchema>;

/**
 * One snapshot. `generation` increases with every snapshot of the source; Core refuses an older one.
 * Only a `final` snapshot is complete: accounts it omits become removed and groups it omits are deleted,
 * within Core's destruction limits, and its `knownNames` and `idRanges` replace the stored ones.
 * A snapshot that is not final adds and updates only what it carries.
 */
export const SourceSyncInputSchema = z
  .object({
    generation: z.int().positive(),
    observedAt: instant,
    final: z.boolean(),
    accounts: z.array(SourceAccountSchema).max(ACCOUNT_SOURCE_LIMITS.accounts),
    groups: z.array(SourceGroupSchema).max(ACCOUNT_SOURCE_LIMITS.groups),
    /** Flat and effective: every (group, account) pair of the accounts in this snapshot. */
    memberships: z.array(SourceMembershipSchema).max(ACCOUNT_SOURCE_LIMITS.memberships),
    /** Every name the source knows, also locked, retained and out-of-scope ones. Required when final. */
    knownNames: z.array(SourceHandleSchema).max(ACCOUNT_SOURCE_LIMITS.knownNames).optional(),
    idRanges: z.array(SourceIdRangeSchema).max(ACCOUNT_SOURCE_LIMITS.idRanges).optional(),
  })
  .strict()
  .refine((input) => !input.final || input.knownNames !== undefined, {
    message: "A final snapshot reports knownNames",
    path: ["knownNames"],
  });
export type SourceSyncInput = z.infer<typeof SourceSyncInputSchema>;

/** One account changed in the source. `groups` is the account's complete flat list of group external IDs. */
export const SourceUpsertInputSchema = z
  .object({
    observedAt: instant,
    account: SourceAccountSchema,
    groups: z.array(externalId).max(ACCOUNT_SOURCE_LIMITS.groups).optional(),
  })
  .strict();
export type SourceUpsertInput = z.infer<typeof SourceUpsertInputSchema>;

export const ReserveHandleInputSchema = z
  .object({
    kind: z.enum(["account", "group"]),
    handle: SourceHandleSchema,
    /** Confirms an existing account's own username for this source, before it changes source. */
    account: z.uuid().optional(),
  })
  .strict()
  .refine((input) => input.kind === "account" || input.account === undefined, {
    message: "Only account handles belong to an account",
    path: ["account"],
  });
export type ReserveHandleInput = z.infer<typeof ReserveHandleInputSchema>;

export const SourceAccountRefSchema = z.object({ externalId }).strict();
export const SourceRemoveInputSchema = z.object({ externalId, purge: z.boolean() }).strict();
export type SourceRemoveInput = z.infer<typeof SourceRemoveInputSchema>;

/** Entries Core did not apply. The source shows them to its administrators; nothing is public. */
export type SourceConflict = {
  kind: "account" | "group" | "membership";
  externalId: string;
  code: "handle_taken" | "email_taken" | "external_id_taken" | "unknown_group" | "unknown_account";
};

export type SourceSyncResult = {
  accounts: { created: number; updated: number; removed: number; skipped: number };
  groups: { created: number; updated: number; deleted: number };
  memberships: number;
  conflicts: SourceConflict[];
  /** Accounts that keep administrator rights because no usable administrator would remain. */
  protectedAdmins: string[];
};

export type AccountSourceErrorCode =
  | "account_source_unavailable"
  | "account_source_not_declared"
  | "account_source_not_owner"
  | "invalid_input"
  | "stale_generation"
  | "destruction_limit"
  | "handle_taken"
  | "not_found";

export type AccountSourceError = {
  code: AccountSourceErrorCode;
  message: string;
  status: 400 | 403 | 404 | 409 | 500;
  /** A free handle near the requested one, for `handle_taken`. */
  suggestion?: string;
};
