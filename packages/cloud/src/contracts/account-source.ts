import { z } from "zod";
import type { CapabilityActionManifest, CapabilityManifest } from "./capabilities";
import { type CapabilityContract, type CapabilityContractIssue, capabilityContractIssues } from "./capability-compatibility";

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

/** A snapshot above a limit names the limit, not only the array's size. */
const tooMany = (kind: keyof typeof ACCOUNT_SOURCE_LIMITS) =>
  `The directory has more ${kind} than one account source snapshot carries (at most ${ACCOUNT_SOURCE_LIMITS[kind]}).`;

/** Account usernames and group handles: no whitespace, slash or colon (Core reserves `x:y` names). */
export const SourceHandleSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\s:/\p{Cc}]+$/u, "Handles contain no whitespace, slash, colon or control characters");
const externalId = z.string().min(1).max(255);
const instant = z.iso.datetime({ offset: true });
const text = z.string().max(500);

/** A numeric user or group ID as Core stores it; 0 is root's and never a directory account's. */
const posixId = z
  .int()
  .min(1)
  .max(2 ** 31 - 1);

/** A path as Linux takes it: no control characters and no lone halves of a UTF-16 pair. */
const posixPath = z
  .string()
  .max(1024)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u, "Paths contain no control characters");

/**
 * The account's Unix identity as the source holds it. Core keeps it for applications that read Linux identities,
 * such as Files for network drives; a value the source does not have is null.
 */
export const SourcePosixSchema = z
  .object({
    uidNumber: posixId.nullable(),
    primaryGidNumber: posixId.nullable(),
    homeDirectory: posixPath.nullable(),
    loginShell: posixPath.nullable(),
  })
  .strict();
export type SourcePosix = z.infer<typeof SourcePosixSchema>;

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
    /** The Unix identity; left out, Core keeps the one it has. */
    posix: SourcePosixSchema.optional(),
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
    /** The group's numeric ID, null when it has none; left out, Core keeps the one it has. */
    gidNumber: posixId.nullable().optional(),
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
    accounts: z.array(SourceAccountSchema).max(ACCOUNT_SOURCE_LIMITS.accounts, tooMany("accounts")),
    groups: z.array(SourceGroupSchema).max(ACCOUNT_SOURCE_LIMITS.groups, tooMany("groups")),
    /** Flat and effective: every (group, account) pair of the accounts in this snapshot. */
    memberships: z.array(SourceMembershipSchema).max(ACCOUNT_SOURCE_LIMITS.memberships, tooMany("memberships")),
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

/** Only the complete flat memberships of an existing source account; account fields never change. */
export const SourceMembershipsInputSchema = z
  .object({
    observedAt: instant,
    externalId,
    groups: z
      .array(externalId)
      .max(ACCOUNT_SOURCE_LIMITS.groups)
      .transform((groups) => [...new Set(groups)]),
  })
  .strict();
export type SourceMembershipsInput = z.infer<typeof SourceMembershipsInputSchema>;

/**
 * One group created or changed in the source. A group already written from a later observation stays as it is, and a
 * group removed at a later observation is not created again.
 */
export const SourceGroupUpsertInputSchema = z.object({ observedAt: instant, group: SourceGroupSchema }).strict();
export type SourceGroupUpsertInput = z.infer<typeof SourceGroupUpsertInputSchema>;

/**
 * One group removed in the source, with its memberships and access grants. Until a later final snapshot, an older
 * observation does not bring the group back.
 */
export const SourceGroupRemoveInputSchema = z.object({ observedAt: instant, externalId }).strict();
export type SourceGroupRemoveInput = z.infer<typeof SourceGroupRemoveInputSchema>;

export const SourceGroupRefSchema = z.object({ externalId }).strict();

/** What a source group opens in Cloud: its access grants, and the applications they open (`manages`: as admin). */
export type SourceGroupAccess = { grants: number; apps: { id: string; manages: boolean }[] };

/** Accounts of the source a change would take a membership or its scope from. */
export const SourceAdminGuardInputSchema = z.object({ externalIds: z.array(externalId).max(ACCOUNT_SOURCE_LIMITS.accounts) }).strict();
export type SourceAdminGuardInput = z.infer<typeof SourceAdminGuardInputSchema>;

/**
 * `remove_admin_first`: some of the accounts are usable Cloud administrators; their administrator authority has to be
 * removed through its owner before the change. An answer holds only for the moment it was given.
 */
export type SourceAdminGuardResult =
  | { outcome: "allowed" }
  | { outcome: "remove_admin_first"; accounts: { externalId: string; handle: string; displayName: string | null }[] };

/** The accounts, groups and flat memberships of one complete snapshot, for `preview`. */
export const SourcePreviewInputSchema = z
  .object({
    accounts: z.array(SourceAccountSchema).max(ACCOUNT_SOURCE_LIMITS.accounts, tooMany("accounts")),
    groups: z.array(SourceGroupSchema).max(ACCOUNT_SOURCE_LIMITS.groups, tooMany("groups")),
    memberships: z.array(SourceMembershipSchema).max(ACCOUNT_SOURCE_LIMITS.memberships, tooMany("memberships")),
  })
  .strict();
export type SourcePreviewInput = z.infer<typeof SourcePreviewInputSchema>;

/** A Core account of the source, by Core's account ID and its current username. */
export type SourcePreviewAccount = { account: string; handle: string };
/** One account whose groups would change, by group handle; `account` is null for an account the snapshot creates. */
export type SourcePreviewChange = { account: string | null; handle: string; added: string[]; removed: string[] };
/** One account field that would change, from Core's value to the snapshot's. */
export type SourcePreviewField<T extends string | null> = SourcePreviewAccount & { from: T; to: T };

/**
 * What Core would change if it applied the snapshot as a final one now and every write took effect. Only differences
 * are listed; an empty list means no change of that kind. An answer holds only for the moment it was given.
 */
export type SourcePreview = {
  /**
   * `compared`: Core accounts of the source the snapshot matches or would remove. `removed`: they lose sign-in.
   * `profile`, `status` (to `active` or `locked`, also from `removed`) and `expiry` (an instant or null; Core's value
   * may also be `infinity` or `-infinity`): matched accounts whose profile, sign-in or expiry would change.
   */
  accounts: {
    compared: number;
    created: string[];
    removed: SourcePreviewAccount[];
    profile: SourcePreviewField<"user" | "guest">[];
    status: SourcePreviewField<string>[];
    expiry: SourcePreviewField<string | null>[];
  };
  /**
   * FreeIPA only: Core accounts whose email sign-in would end, because an account of the source would get the same
   * address. Empty for other sources.
   */
  coreEmailSignIn: { ends: SourcePreviewAccount[] };
  /**
   * `deleted` groups lose their access grants; `portable` is false for a name the contract cannot carry. Source groups
   * are flat, so `managed` groups lose the managers Core holds for them, also when they stay.
   */
  groups: {
    created: string[];
    deleted: { handle: string; grants: number; portable: boolean }[];
    managed: { handle: string; managers: number }[];
  };
  /** Groups that grant access: an account's groups and every group above them through Core's nesting. */
  access: SourcePreviewChange[];
  /**
   * FreeIPA only: groups the code policy counts, an account's groups and the effective FreeIPA groups Core stores.
   * Empty for other sources.
   */
  codePolicy: SourcePreviewChange[];
  /** SHA-256 of `codePolicy`, so a confirmation of the list fits only this list. */
  codePolicyFingerprint: string;
  /**
   * SHA-256 of what a takeover may change without refusing: `codePolicy`, `accounts.removed`, `groups.deleted`,
   * `coreEmailSignIn.ends` and the accounts that become guests. An administrator confirms a takeover for exactly this
   * value; `takeOverSource` refuses when the snapshot then gives another one.
   */
  fingerprint: string;
  /**
   * The size of a takeover of this snapshot: the `accounts` it writes (matched, created and removed), the `groups` it
   * writes (the snapshot's and the deleted ones), the budget one attempt of this size needs, and the most one attempt
   * may hold Core's administrator lock (`maxBudgetMs`). Above `maxBudgetMs` a takeover refuses with
   * `too_large_for_one_attempt` before it locks anything.
   */
  takeover: SourceTakeoverSize;
  /**
   * FreeIPA only: Core's open account requests, which ask for a directory account. A takeover refuses with
   * `pending_requests` while any are open; an administrator decides them in Core first. Zero for other sources.
   */
  pendingRequests: number;
  /**
   * Accounts that would gain or lose administrator rights they can use: an active, unexpired user with the right. The
   * source's claims count while it may set administrators. `account` is null for an account the snapshot creates.
   * Core's protection of the last administrator is not applied, so `revoked` may name one Core would keep.
   * `usableCoreAdmins`: Core accounts that are usable administrators now, before the snapshot.
   */
  admins: {
    granted: { account: string | null; handle: string }[];
    revoked: SourcePreviewAccount[];
    usableCoreAdmins: number;
  };
  /** Memberships that name an account or a group the snapshot does not carry. */
  conflicts: SourceConflict[];
};

export const ReserveHandleInputSchema = z
  .object({
    kind: z.enum(["account", "group"]),
    handle: SourceHandleSchema,
    /** Confirms an existing account's own username for this source, before it changes source. */
    account: z.uuid().optional(),
    /** Refuse an existing reservation, including one held by this source, for a new creation attempt. */
    exclusive: z.literal(true).optional(),
  })
  .strict()
  .refine((input) => input.kind === "account" || input.account === undefined, {
    message: "Only account handles belong to an account",
    path: ["account"],
  });
export type ReserveHandleInput = z.infer<typeof ReserveHandleInputSchema>;

/** Releases exactly the unused reservation returned by an exclusive creation attempt. */
export const ReleaseHandleInputSchema = z
  .object({
    kind: z.enum(["account", "group"]),
    handle: SourceHandleSchema,
    reservation: instant,
  })
  .strict();
export type ReleaseHandleInput = z.infer<typeof ReleaseHandleInputSchema>;

/** An email to check against every Cloud account before a source creates one for a person without an account. */
export const SourceEmailQuerySchema = z.object({ email: z.email().max(254) }).strict();

export const SourceAccountRefSchema = z.object({ externalId }).strict();
/** A Core account, by its ID. */
export const SourceCoreAccountRefSchema = z.object({ account: z.uuid() }).strict();

/**
 * What Core knows of one Core account for the calling source. `externalId`: the source's entry the account holds; null
 * for an account of Core or of another source, which then has no `profile` and is not `usable`. `usable`: the account
 * may act now, as for a sign-in: active, not expired, and its account category enabled. `owned`: the source owns its
 * accounts now. `generation`: the last snapshot Core applied; facts the source keeps of its own by entry are current
 * only while they come from this generation.
 */
export type SourceAccountBinding = {
  externalId: string | null;
  profile: "user" | "guest" | null;
  usable: boolean;
  owned: boolean;
  generation: number;
};

/**
 * Moves an account between Core and the calling source. Taking over a Core account needs Core's one-time ticket,
 * issued to an administrator after a fresh sign-in or to the person for their own request; returning an account of
 * the source to Core needs none. Either way Core ends every session of the account in the same transaction.
 */
export const SourceChangeInputSchema = z.discriminatedUnion("direction", [
  z
    .object({
      direction: z.literal("takeover"),
      ticket: z.uuid(),
      observedAt: instant,
      /** The directory entry the source created for the account, under the account's own username. */
      account: SourceAccountSchema,
      /** The account's complete flat list of group external IDs. */
      groups: z.array(externalId).max(ACCOUNT_SOURCE_LIMITS.groups).optional(),
    })
    .strict(),
  z
    .object({
      direction: z.literal("return"),
      externalId,
      /** The account's profile as a Core account. */
      profile: z.enum(["user", "guest"]),
      reason: z.enum(["administrator", "expired", "out_of_scope"]),
    })
    .strict(),
]);
export type SourceChangeInput = z.infer<typeof SourceChangeInputSchema>;

/** A ticket for the signed-in person's own request; `request` is the source's ID of that request. */
export const SourceRequestTicketInputSchema = z.object({ request: z.string().min(1).max(255) }).strict();
export const SourceTicketRefSchema = z.object({ ticket: z.uuid() }).strict();
export const SourceRemoveInputSchema = z.object({ externalId, purge: z.boolean() }).strict();
export type SourceRemoveInput = z.infer<typeof SourceRemoveInputSchema>;

/** One page of the source's removed accounts, after the account ID `after` of the previous page. */
export const SourceRemovedQuerySchema = z.object({ after: z.uuid().optional() }).strict();

/**
 * An account of the source that a final snapshot left out or `remove` ended. `account` is Core's account ID, which
 * also names an account Core never bound to an entry of the source (`externalId` null); such an account matches its
 * entry by `handle`.
 */
export type SourceRemovedAccount = { account: string; externalId: string | null; handle: string; profile: "user" | "guest" };

const settled = {
  account: z.uuid(),
  /** The generation of the final snapshot that left the account out; a newer applied snapshot refuses the settlement. */
  generation: z.int().positive(),
  reason: z.enum(["expired", "out_of_scope"]),
};

/**
 * Settles a removed account by the source's rule: return it to Core with `profile`, or purge it. Core applies it only
 * while the account is still removed and no snapshot newer than `generation` was applied.
 */
export const SourceSettleInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("return"), ...settled, profile: z.enum(["user", "guest"]) }).strict(),
  z.object({ action: z.literal("purge"), ...settled }).strict(),
]);
export type SourceSettleInput = z.infer<typeof SourceSettleInputSchema>;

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

/**
 * Whether Core accepts the source's writes now, and the generation of the last snapshot it applied. While the source is
 * owned, `next` is reserved by Core for this caller alone: a snapshot read after this call sends `next.generation` and
 * `next.observedAt`, so overlapping readers on any replica are ordered by when they asked Core, never by their clocks.
 */
export type SourceStatus = {
  owned: boolean;
  generation: number;
  next: { generation: number; observedAt: string } | null;
};

export type AccountSourceErrorCode =
  | "account_source_unavailable"
  | "account_source_not_declared"
  | "account_source_not_owner"
  | "invalid_input"
  | "stale_generation"
  | "destruction_limit"
  | "handle_taken"
  | "email_taken"
  | "not_found"
  | "ticket_invalid"
  | "account_conflict"
  | "local_linux_identity"
  | "reauthenticate";

export type AccountSourceError = {
  code: AccountSourceErrorCode;
  message: string;
  /**
   * 503 with `account_source_unavailable`: another write of the source held a lock too long, or PostgreSQL ended the
   * transaction to resolve a deadlock; try again.
   */
  status: 400 | 403 | 404 | 409 | 500 | 503;
  /** A free handle near the requested one, for `handle_taken`. */
  suggestion?: string;
};

/**
 * The generation and observation time Core reserves for the snapshot of a takeover, before the source owns its
 * accounts; `switched` when it already does, so the takeover committed earlier.
 */
export type SourceTakeoverReservation = { switched: true } | { switched: false; generation: number; observedAt: string };

/**
 * A takeover of the whole source: the complete snapshot read after `reserveTakeover`, with its reserved generation and
 * observation time, and the administrator's one-time ticket from Core's confirmation page. The ticket never appears in
 * a log, a report or an answer.
 */
export const SourceTakeoverInputSchema = z
  .object({
    generation: z.int().positive(),
    observedAt: instant,
    accounts: z.array(SourceAccountSchema).max(ACCOUNT_SOURCE_LIMITS.accounts, tooMany("accounts")),
    groups: z.array(SourceGroupSchema).max(ACCOUNT_SOURCE_LIMITS.groups, tooMany("groups")),
    memberships: z.array(SourceMembershipSchema).max(ACCOUNT_SOURCE_LIMITS.memberships, tooMany("memberships")),
    knownNames: z.array(SourceHandleSchema).max(ACCOUNT_SOURCE_LIMITS.knownNames),
    idRanges: z.array(SourceIdRangeSchema).max(ACCOUNT_SOURCE_LIMITS.idRanges).optional(),
    ticket: z.string().min(16).max(128),
  })
  .strict();
export type SourceTakeoverInput = z.infer<typeof SourceTakeoverInputSchema>;

export type SourceTakeoverResult = { outcome: "switched"; result: SourceSyncResult; fingerprint: string } | { outcome: "already_switched" };

/** What one takeover attempt writes, the budget it needs, and the most it may take. */
export type SourceTakeoverSize = { accounts: number; groups: number; budgetMs: number; maxBudgetMs: number };

/**
 * Who started a takeover, for the audit records: the Core account, and the service account when an agent acted, for
 * itself or for that account.
 */
export type SourceTakeoverStarter = { userId: string | null; serviceAccountId: string | null };

/**
 * A takeover's refusal. Beyond the codes of every call:
 * - `changed_after_read` (409): an account of the source changed after the snapshot's observation time, so the
 *   difference may be that change; read again and retry with the same ticket.
 * - `too_large_for_one_attempt` (409): one attempt would need longer than it may hold Core's administrator lock;
 *   final, a retry ends the same. `size` names the numbers.
 * - `pending_requests` (409): Core has open account requests (`pendingRequests`); decide them in Core, then retry.
 * These keep the ticket, as do `account_source_unavailable` (503 when Core was busy, 500 when it failed) and
 * `invalid_input`, which Core answers before it reads the ticket. Every other refusal is final: it uses up the ticket.
 * Should using it up fail, the ticket stays valid until it expires, and the refusal is still final.
 */
export type AccountSourceTakeoverError = Omit<AccountSourceError, "code"> & {
  code: AccountSourceErrorCode | "changed_after_read" | "too_large_for_one_attempt" | "pending_requests";
  size?: SourceTakeoverSize;
  pendingRequests?: number;
};

// Sign-in checks Core asks the source for. Passwords cross only Core's signed app-to-app channel: execution
// history keeps input keys, never values, and `attempt` keeps the token's input hash from being a password hash.
const attempt = z.uuid().describe("One sign-in attempt, chosen by Core; it also salts the invocation's input binding.");
const password = z.string().min(1).max(1024);
const signInAccount = {
  attempt,
  handle: SourceHandleSchema.describe("The username the person typed, as Core stores it."),
  externalId: externalId
    .nullable()
    .describe("The account's stored external ID; the source refuses a different directory entry. Null while unbound."),
};

/** A complete check, not only the password: identity, lock and expiry, then the account refreshed via `upsert`. */
export const AccountSourceVerifyInputSchema = z
  .object({ ...signInAccount, password: password.describe("The password the person typed.") })
  .strict();
/** One branch per outcome group, so the published JSON Schema itself requires the external ID with ok. */
export const AccountSourceVerifyDataSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("ok").describe("The password is right and the entry may sign in."),
      externalId: externalId.describe("The verified directory entry; Core compares it before it signs in."),
    })
    .strict(),
  z
    .object({
      outcome: z
        .enum(["invalid", "password_expired", "locked", "expired", "unavailable"])
        .describe("Fixed codes only; nothing tells a person whether an account exists."),
    })
    .strict(),
]);
export const AccountSourceChangeExpiredInputSchema = z
  .object({
    ...signInAccount,
    password: password.describe("The expired password the person typed."),
    newPassword: password.describe("The new password the person chose; the source applies its own policy."),
  })
  .strict();
export const AccountSourceChangeExpiredDataSchema = z
  .object({
    outcome: z
      .enum(["ok", "invalid", "rejected", "locked", "unavailable"])
      .describe("Fixed codes; rejected means the source's password policy refused the new password."),
  })
  .strict();
export type AccountSourceVerifyInput = z.infer<typeof AccountSourceVerifyInputSchema>;
export type AccountSourceVerifyData = z.infer<typeof AccountSourceVerifyDataSchema>;
export type AccountSourceChangeExpiredInput = z.infer<typeof AccountSourceChangeExpiredInputSchema>;
export type AccountSourceChangeExpiredData = z.infer<typeof AccountSourceChangeExpiredDataSchema>;

/** Only Core calls sign-in checks, with app authority; retries are new attempts. */
export const accountSourceSignIn = {
  verify: { kind: "action", input: AccountSourceVerifyInputSchema, data: AccountSourceVerifyDataSchema },
  changeExpired: { kind: "action", input: AccountSourceChangeExpiredInputSchema, data: AccountSourceChangeExpiredDataSchema },
} as const satisfies Record<string, CapabilityContract>;
export type AccountSourceSignInFunction = keyof typeof accountSourceSignIn;
export type AccountSourceIssue = CapabilityContractIssue & { function: AccountSourceSignInFunction; localId: string };

const signInAuthority = (action: CapabilityActionManifest): string | null => {
  if (action.appPermission !== "accounts:sign-in") return 'Sign-in Actions declare app.permission "accounts:sign-in"';
  if (action.appCallers?.length !== 1 || action.appCallers[0] !== "core") return 'Sign-in Actions declare app.callers ["core"]';
  if (action.stream) return "Sign-in Actions have no stream";
  if (action.destructive) return "Sign-in Actions are not destructive";
  // Every call is a new attempt; a stored result must never answer a later password check.
  if (action.idempotency === "required") return 'Sign-in Actions declare idempotency "none"';
  return null;
};

/** Each named sign-in Action exists, matches its schemas, and only Core may call it. */
export const accountSourceIssues = (manifest: CapabilityManifest): AccountSourceIssue[] => {
  const declaration = manifest.accountSource;
  if (!declaration) return [];
  return (["verify", "changeExpired"] as const).flatMap((name) => {
    const localId = declaration.signIn[name];
    if (localId === undefined) return [];
    const action = manifest.actions.find((operation) => operation.localId === localId);
    const issues: CapabilityContractIssue[] = action
      ? capabilityContractIssues(accountSourceSignIn[name], { kind: "action", operation: action })
      : [{ code: "kind", path: "$", message: `No Action named ${localId}` }];
    const authority = action && signInAuthority(action);
    if (authority) issues.push({ code: "kind", path: "$", message: authority });
    return issues.map((issue) => ({ ...issue, function: name, localId }));
  });
};
