import type { ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import type { StorageBucketSummary } from "./storage-buckets";

export const RoleSchema = z.enum([
  "admin",
  "ipa",
  "guest",
  "group-manager",
  "local",
  "user",
  "ipa/user",
  "ipa/guest",
  "local/user",
  "local/guest",
]);
export type Role = z.infer<typeof RoleSchema>;

export const UserProviderSchema = z.enum(["ipa", "local"]);
export type UserProvider = z.infer<typeof UserProviderSchema>;

/** Creation text: reject controls before trimming, then canonicalize visible whitespace and Unicode. */
export const GroupNameInputSchema = z
  .string()
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), "Group names cannot contain control or format characters.")
  .transform((value) => value.normalize("NFC").replace(/\s+/gu, " ").trim())
  .pipe(z.string().min(1).max(120));

export const UserProfileSchema = z.enum(["user", "guest"]);
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const SpecialRoleSchema = z.enum(["*", "authenticated", "anonymous"]);
export type SpecialRole = z.infer<typeof SpecialRoleSchema>;
export type RoleOrSpecial = Role | SpecialRole;

export const hasRole = (user: { roles: Role[] }, ...roles: Role[]): boolean => roles.some((role) => user.roles.includes(role));

export const BaseUserSchema = z.object({
  id: z.string(),
  uid: z.string(),
  roles: z.array(RoleSchema),
  provider: UserProviderSchema,
  profile: UserProfileSchema,
  givenname: z.string(),
  sn: z.string(),
  displayName: z.string(),
  mail: z.string().nullable(),
  avatarHash: z.string().nullable(),
});
export type BaseUser = z.infer<typeof BaseUserSchema>;

/** Where an account stands: it signed in, it was created and never signed in, or its validity ran out. */
export const UserDirectoryStatusSchema = z.enum(["active", "invited", "expired"]);
export type UserDirectoryStatus = z.infer<typeof UserDirectoryStatusSchema>;

/** A role as the user list names it: administrators, other full accounts, and guests. */
export const UserDirectoryRoleSchema = z.enum(["admin", "member", "guest"]);
export type UserDirectoryRole = z.infer<typeof UserDirectoryRoleSchema>;

/** One account of the administration's user list, with what the list shows and filters by. */
export const UserDirectoryEntrySchema = BaseUserSchema.extend({
  role: UserDirectoryRoleSchema,
  status: UserDirectoryStatusSchema,
  /** The last Cloud sign-in, or null when the account never signed in. */
  lastLogin: z.string().nullable(),
  accountExpires: z.string().nullable(),
  /** Whether the account has at least one passkey. */
  passkey: z.boolean(),
  /** Its direct groups by name, personal Linux groups left out; at most `USER_DIRECTORY_GROUPS_MAX`. */
  groups: z.array(z.object({ id: z.string(), name: z.string() })),
  /** How many such groups it has in all. */
  groupCount: z.number().int().nonnegative(),
});
export type UserDirectoryEntry = z.infer<typeof UserDirectoryEntrySchema>;

/**
 * The kinds of the administration's account list: people, service accounts of the organization, and service accounts of
 * an object of an application. The accounts of a person belong to that person, and accounts of Code are not listed.
 */
export const AccountDirectoryKindSchema = z.enum(["person", "organization", "object"]);
export type AccountDirectoryKind = z.infer<typeof AccountDirectoryKindSchema>;

/**
 * `waiting`: an account at an object from before the changeover to one account for each API key. It opens nothing until
 * its app takes it over, and an administrator cannot make it active by hand.
 */
export const ServiceAccountStatusSchema = z.enum(["active", "disabled", "waiting"]);
export type ServiceAccountStatus = z.infer<typeof ServiceAccountStatusSchema>;

/** Where an account stands: a person is active, invited or expired; a service account is active, disabled or waiting. */
export const AccountDirectoryStatusSchema = z.enum(["active", "invited", "expired", "disabled", "waiting"]);
export type AccountDirectoryStatus = z.infer<typeof AccountDirectoryStatusSchema>;

/** A person on the account list: the user list's entry, and whether another account shares its email address. */
export const AccountDirectoryPersonSchema = UserDirectoryEntrySchema.extend({
  kind: z.literal("person"),
  duplicateMail: z.boolean(),
});
export type AccountDirectoryPerson = z.infer<typeof AccountDirectoryPersonSchema>;

/** A service account of the organization or of an object on the account list. */
export const AccountDirectoryServiceAccountSchema = z.object({
  kind: z.enum(["organization", "object"]),
  id: z.string(),
  name: z.string(),
  /** The kind and ID of the object it belongs to; null for one of the organization. */
  object: z.object({ type: z.string(), id: z.string() }).nullable(),
  status: ServiceAccountStatusSchema,
  /** Its app has not taken it over yet, also while an administrator has disabled it. */
  waitsForApp: z.boolean(),
  avatarHash: z.string().nullable(),
  /** When one of its API keys was used last, or null when none was used. */
  lastUsed: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * What matters today on the account list, over all accounts and independent of its filters: sign-ins since the start
 * of the day, people who never signed in, expired people, active people without a passkey, and the email addresses
 * more than one account uses.
 */
export const AccountDirectorySummarySchema = z.object({
  signedInToday: z.number().int().nonnegative(),
  invited: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
  withoutPasskey: z.number().int().nonnegative(),
  sharedAddresses: z.number().int().nonnegative(),
});
export type AccountDirectorySummary = z.infer<typeof AccountDirectorySummarySchema>;

/** One account of the administration's account list. */
export const AccountDirectoryEntrySchema = z.discriminatedUnion("kind", [
  AccountDirectoryPersonSchema,
  AccountDirectoryServiceAccountSchema,
]);
export type AccountDirectoryEntry = z.infer<typeof AccountDirectoryEntrySchema>;

export const IpaUserDataSchema = z.object({
  uidNumber: z.number().nullable(),
  phone: z.string().nullable(),
  employeeType: z.string().nullable(),
  mobile: z.string().nullable(),
  address: z.object({
    street: z.string().nullable(),
    postalCode: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
  }),
  passwordExpires: z.string().nullable(),
  lastLoginIpa: z.string().nullable(),
  syncedAt: z.string().nullable(),
  sshPublicKeys: z.array(z.string()),
  sshFingerprints: z.array(z.string()),
});
export type IpaUserData = z.infer<typeof IpaUserDataSchema>;

const RichUserFields = {
  accountExpires: z.string().nullable(),
  lastLoginLocal: z.string().nullable(),
  memberofGroup: z.array(z.string()),
  memberofGroupIds: z.array(z.uuid()),
  manages: z.array(z.string()),
  managesGroupIds: z.array(z.uuid()),
} satisfies z.ZodRawShape;

export const IpaUserSchema = BaseUserSchema.extend({
  provider: z.literal("ipa"),
  ipa: IpaUserDataSchema,
  ...RichUserFields,
});
export type IpaUser = z.infer<typeof IpaUserSchema>;

export const LocalUserSchema = BaseUserSchema.extend({
  provider: z.literal("local"),
  ipa: z.null(),
  ...RichUserFields,
});
export type LocalUser = z.infer<typeof LocalUserSchema>;

export const UserSchema = z.discriminatedUnion("provider", [IpaUserSchema, LocalUserSchema]);
export type User = z.infer<typeof UserSchema>;

/** The user whose personal Linux group (user private group) this is. */
export const PersonalGroupOwnerSchema = z.object({
  id: z.uuid(),
  uid: z.string(),
  displayName: z.string(),
});
export type PersonalGroupOwner = z.infer<typeof PersonalGroupOwnerSchema>;

export const BaseGroupSchema = z.object({
  id: z.uuid(),
  provider: UserProviderSchema,
  name: z.string(),
  /** Person-chosen display text. Absent for older groups; `name` remains the identifier. */
  label: z.string().optional(),
  description: z.string().nullable(),
  gidnumber: z.number().nullable(),
  /** Set when the group is a user's personal Linux group; `null` for ordinary groups. */
  personalOwner: PersonalGroupOwnerSchema.nullable(),
});
export type BaseGroup = z.infer<typeof BaseGroupSchema>;

/** How many levels the relations view walks out from its focus group, in each direction. */
export const GroupRelationDepthSchema = z.coerce.number().int().min(1).max(4);
/**
 * A budgeted part of the relations view: a column (`u` for groups that contain the focus, `d` for groups it contains,
 * then the level), or `roots`, the top groups of the list.
 */
export const GroupRelationColumnKeySchema = z.string().regex(/^([ud][1-4]|roots)$/);

const GroupRelationListSchema = z.object({
  /** The first groups of the list, ordered by name. */
  ids: z.array(z.uuid()),
  total: z.number().int().nonnegative(),
});

const GroupRelationCycleSchema = z.object({
  /** One real cycle through the group, as `[group, …, group]`. */
  path: z.array(z.uuid()),
  /** Groups in the same strongly connected component. */
  size: z.number().int().positive(),
});

export const GroupRelationsSchema = z.object({
  /** The group in the middle; `null` when no group contains another. */
  focus: z.uuid().nullable(),
  depth: z.number().int().min(1).max(4),
  managers: z.boolean(),
  /** Every group that is not a personal Linux group. */
  groupCount: z.number().int().nonnegative(),
  /** Groups the response refers to. Never lists members. */
  nodes: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      provider: UserProviderSchema,
      /** Direct user and service-account members. */
      members: z.number().int().nonnegative(),
      /** Groups this group contains directly. */
      contains: z.number().int().nonnegative(),
      /** Set when the group is part of a membership cycle. */
      inCycle: z.boolean(),
    }),
  ),
  /** Containing groups by level, nearest first; then contained groups by level, nearest first. */
  columns: z.array(
    z.object({
      key: GroupRelationColumnKeySchema,
      items: z.array(z.object({ id: z.uuid(), via: z.uuid() })),
      /** Edges to groups that are already in the picture. `closesCycle` when both ends share a cycle. */
      backs: z.array(z.object({ from: z.uuid(), to: z.uuid(), closesCycle: z.boolean() })),
      /** Items and back edges left out by the column budget. */
      hidden: z.number().int().nonnegative(),
    }),
  ),
  /**
   * For the list view: groups that contain others and are contained in none, plus one group per cycle without an
   * outside parent. 10 unless `roots` is expanded; `hidden` counts the rest.
   */
  roots: z.object({ ids: z.array(z.uuid()), hidden: z.number().int().nonnegative() }).nullable(),
  /** Details of the selected group, or of the focus. */
  selected: z
    .object({
      id: z.uuid(),
      parents: GroupRelationListSchema,
      children: GroupRelationListSchema,
      manages: GroupRelationListSchema.nullable(),
      managedBy: GroupRelationListSchema.nullable(),
      cycle: GroupRelationCycleSchema.nullable(),
      managerCycle: GroupRelationCycleSchema.nullable(),
    })
    .nullable(),
  cycles: z.object({
    count: z.number().int().nonnegative(),
    /** A group in the first cycle, to jump to. */
    first: z.uuid().nullable(),
  }),
  /** The read of membership edges stopped at its limit. Levels may miss groups. */
  truncated: z.boolean(),
  /** `false` when `truncated`: membership cycles were searched only in the edges that were read. */
  cyclesComplete: z.boolean(),
  /** `false` when the read of management edges stopped at its own limit. `true` without `managers`. */
  managerCyclesComplete: z.boolean(),
});
export type GroupRelations = z.infer<typeof GroupRelationsSchema>;

export const ServiceAccountKindSchema = z.enum(["user_delegated", "resource_bound", "standalone", "agent", "code"]);
export type ServiceAccountKind = z.infer<typeof ServiceAccountKindSchema>;
/**
 * Whose account it is, in the one word that a list shows beside the name: of the organization, of a person, of an object
 * or an app, or of a Code. That of a shared agent is shown as one of the organization. The word is for reading and gives
 * nobody access. One rule asks it: `isManagerEntry()`, for the last manager, where an entry has no facts.
 * `serviceAccountOwnerWord()` and `serviceAccountOwnerWordSql()` compute it.
 */
export const ServiceAccountOwnerWordSchema = z.enum(["organization", "person", "object", "code"]);
export type ServiceAccountOwnerWord = z.infer<typeof ServiceAccountOwnerWordSchema>;
/** `own`: only what was shared with this account. `owner`: all current rights of the person who owns it. */
export const ServiceAccountAccessSchema = z.enum(["own", "owner"]);
export type ServiceAccountAccess = z.infer<typeof ServiceAccountAccessSchema>;
export { isAgentServiceAccountKind } from "./service-account-kinds";

/** Minimal server-verified identity of the credential presented to Core. */
export const RequestIdentitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), id: z.uuid(), name: z.string() }),
  z.object({
    kind: z.literal("service_account"),
    id: z.uuid(),
    name: z.string(),
    /** Whose account it is. */
    serviceAccountOwner: ServiceAccountOwnerWordSchema,
    /** `owner`: it acts with all rights of its person. `own`: it has only the access it was given. */
    serviceAccountAccess: ServiceAccountAccessSchema,
  }),
]);
export type RequestIdentity = z.infer<typeof RequestIdentitySchema>;

/**
 * The identifier of a Code service account, as its code page shows it: `code-` and 10 characters. Only this exact
 * form finds the account, and only together with a target the searcher manages.
 */
export const CODE_ACCOUNT_HANDLE_PATTERN = /^code-[0123456789abcdefghjkmnpqrstvwxyz]{10}$/;

export const EntityKindSchema = z.enum(["user", "group", "service_account"]);
export type EntityKind = z.infer<typeof EntityKindSchema>;

export const EntityRelationSchema = z.object({
  direct: z.boolean().optional(),
});
export type EntityRelation = z.infer<typeof EntityRelationSchema>;

export const EntityListItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("user"),
    user: BaseUserSchema,
    relation: EntityRelationSchema.optional(),
  }),
  z.object({
    kind: z.literal("group"),
    group: BaseGroupSchema,
    relation: EntityRelationSchema.optional(),
  }),
  z.object({
    kind: z.literal("service_account"),
    serviceAccount: z.object({
      handle: z.string().optional(),
      description: z.string().optional(),
      id: z.uuid(),
      name: z.string(),
      /**
       * Whose account it is. A person finds only their own accounts with rights of their own, never those of others. Of the
       * agents, a person finds only the shared ones that they manage.
       */
      serviceAccountOwner: ServiceAccountOwnerWordSchema,
      /** `owner`: it acts with all rights of its person. `own`: it has only the access it was given. */
      serviceAccountAccess: ServiceAccountAccessSchema,
      /** An app looks after the account, such as that of an agent. Nobody can give it "Manage". */
      managedByApp: z.literal(true).optional(),
      status: ServiceAccountStatusSchema,
      appId: z.string().nullable(),
      resourceType: z.string().nullable(),
      resourceId: z.string().nullable(),
      createdBy: z.uuid().nullable(),
      createdAt: z.string(),
    }),
    relation: EntityRelationSchema.optional(),
  }),
]);
export type EntityListItem = z.infer<typeof EntityListItemSchema>;

export const GroupMemberSchema = z.object({
  type: z.enum(["user", "group", "service_account"]),
  id: z.string(),
  displayName: z.string().nullable(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const SearchQuerySchema = z.object({
  search: z.string().optional(),
});

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().min(1).max(100).optional().default(20),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const PaginationResponseSchema = z.object({
  page: z.number(),
  per_page: z.number(),
  total: z.number(),
  total_pages: z.number(),
  has_next: z.boolean(),
});
export type PaginationResponse = z.infer<typeof PaginationResponseSchema>;

export type PaginationParams = {
  page: number;
  perPage: number;
  offset: number;
};

export const parsePagination = (query: { page?: number; per_page?: number }): PaginationParams => {
  const page = query.page ?? 1;
  const perPage = query.per_page ?? 20;
  const offset = (page - 1) * perPage;
  return { page, perPage, offset };
};

export const createPagination = (params: PaginationParams, total: number): PaginationResponse => {
  const totalPages = Math.ceil(total / params.perPage);
  return {
    page: params.page,
    per_page: params.perPage,
    total,
    total_pages: totalPages,
    has_next: params.page < totalPages,
  };
};

export const ErrorResponseSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export const MessageResponseSchema = z.object({
  message: z.string(),
});
export type MessageResponse = z.infer<typeof MessageResponseSchema>;

export const SignOutOthersResponseSchema = MessageResponseSchema.extend({ signInAgain: z.boolean() });
export type SignOutOthersResponse = z.infer<typeof SignOutOthersResponseSchema>;

export type MutationResult<T = void> = { ok: true; data: T } | { ok: false; error: string; status: ServiceError["status"]; code?: string };

export const PermissionLevelSchema = z.enum(["none", "read", "write", "admin"]);
export type PermissionLevel = z.infer<typeof PermissionLevelSchema>;

/**
 * A thing in Cloud by type and id, like `CloudResourceRef`. For an account that its app has not taken over yet, the type
 * is only `<appId>.<resourceType>` and the id the stored `resourceId`, so neither follows the rules for public names.
 */
const ServiceAccountThingSchema = z.object({ type: z.string(), id: z.string() });

/** Who a service account belongs to. An app itself is the resource `{ type: "cloud.app", id: appId }`. */
export const ServiceAccountOwnerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), userId: z.uuid() }),
  z.object({ kind: z.literal("resource"), ref: ServiceAccountThingSchema }),
  z.object({ kind: z.literal("organization") }),
]);
export type ServiceAccountOwner = z.infer<typeof ServiceAccountOwnerSchema>;

/** The app that looks after an account, and the thing the account exists for. */
export const ServiceAccountManagerSchema = z.object({ appId: z.string(), for: ServiceAccountThingSchema.nullable() });
export type ServiceAccountManager = z.infer<typeof ServiceAccountManagerSchema>;

export const ServiceAccountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /**
   * The older description. Null for an account of a person with rights of its own and for the account of a personal agent,
   * which fit none of the kinds; ask `owner` and `access` instead.
   */
  kind: ServiceAccountKindSchema.nullable(),
  status: ServiceAccountStatusSchema,
  delegatedUserId: z.uuid().nullable(),
  appId: z.string().nullable(),
  resourceType: z.string().nullable(),
  resourceId: z.string().nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
  // Cloud always fills these three. They are optional for code that builds an account itself, as before they existed.
  owner: ServiceAccountOwnerSchema.optional(),
  access: ServiceAccountAccessSchema.optional(),
  /** `null` for an account created by hand. */
  managedBy: ServiceAccountManagerSchema.nullable().optional(),
  /** Only a sign-in with an account of a person that has rights of its own fills it. It grants nothing. */
  ownerPerson: z.object({ name: z.string(), guest: z.boolean(), expiresAt: z.string().nullable(), epoch: z.string() }).optional(),
});
export type ServiceAccount = z.infer<typeof ServiceAccountSchema>;

export const ServiceAccountCredentialStatusSchema = z.enum(["active", "revoked"]);
export type ServiceAccountCredentialStatus = z.infer<typeof ServiceAccountCredentialStatusSchema>;

/**
 * Whether a key works, and what stops it: the key itself, then its account, then the person who owns the account. The
 * server says it, because `status` and `expiresAt` of a key know nothing of the last two.
 */
export const ApiKeyStateSchema = z.enum([
  "active",
  "revoked",
  "expired",
  "account_disabled",
  "account_waiting",
  "owner_locked",
  "owner_expired",
]);
export type ApiKeyState = z.infer<typeof ApiKeyStateSchema>;

export const ServiceAccountCredentialSchema = z.object({
  id: z.uuid(),
  serviceAccountId: z.uuid(),
  name: z.string(),
  kind: z.literal("api_token"),
  /** Only whether the key was revoked. Show `state`. */
  status: ServiceAccountCredentialStatusSchema,
  /** Every key that Cloud reads has it. Only code that builds a key itself may leave it out. */
  state: ApiKeyStateSchema.optional(),
  tokenPrefix: z.string(),
  scopes: z.array(z.string()),
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  revokedBy: z.uuid().nullable(),
});
export type ServiceAccountCredential = z.infer<typeof ServiceAccountCredentialSchema>;

export const AI_INFERENCE_SCOPE = "ai:inference" as const;

/** `scopes: null` is a key without scopes of its own. Only the access of its account limits it. */
export const isModelsOnlyApiKey = (credential: { scopes: readonly string[] | null }): boolean =>
  credential.scopes?.includes(AI_INFERENCE_SCOPE) ?? false;

/**
 * A key of an account of the organization from before keys acted as their account: its scopes leave out part of
 * `read write admin`. It keeps that limit; replacing it means issuing a new key and revoking this one.
 */
export const isLegacyLimitedApiKey = ({ scopes }: { scopes: readonly string[] | null }): boolean =>
  scopes !== null && !isModelsOnlyApiKey({ scopes }) && !["read", "write", "admin"].every((scope) => scopes.includes(scope));

/**
 * A key as an API answers it. Installed versions of `cld` expect a list of scopes, so a key without scopes answers the
 * list that a key with the same rights had before: empty for the key of a person, otherwise all three levels. Only for
 * people to read; whoever decides about access uses the key itself. A new route leaves the scopes out instead.
 */
export const apiKeyAnswer = <T extends { scopes: string[] | null }>(
  key: T,
  access: ServiceAccountAccess | undefined,
): Omit<T, "scopes"> & { scopes: string[] } => ({ ...key, scopes: key.scopes ?? (access === "owner" ? [] : ["read", "write", "admin"]) });

/** The API key of a service account, as everyone reads it who may look after the account. */
export const ServiceAccountKeySchema = z.object({
  id: z.uuid(),
  state: ApiKeyStateSchema.describe("Whether the key works, and what stops it. Show this and do not work it out from the other fields."),
  createdAt: z.string(),
  expiresAt: z.string().nullable().describe("When the key ends, also in the past. Null for a key without an end."),
  lastUsedAt: z.string().nullable(),
});
export type ServiceAccountKey = z.infer<typeof ServiceAccountKeySchema>;

/** The answer to creating or replacing the API key of a service account. */
export const NewServiceAccountKeySchema = z.object({
  id: z.uuid(),
  expiresAt: z.string().nullable(),
  token: z.string().describe("The API key itself. This is the only answer that contains it."),
});

export const WebAuthnPasskeySchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  name: z.string(),
  transports: z.array(z.string()),
  deviceType: z.string().nullable(),
  backedUp: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type WebAuthnPasskey = z.infer<typeof WebAuthnPasskeySchema>;

export const CreateWebAuthnPasskeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  response: z.unknown(),
});
export type CreateWebAuthnPasskey = z.infer<typeof CreateWebAuthnPasskeySchema>;

export const ListWebAuthnPasskeysResponseSchema = z.object({
  items: z.array(WebAuthnPasskeySchema),
});
export type ListWebAuthnPasskeysResponse = z.infer<typeof ListWebAuthnPasskeysResponseSchema>;

export const AccountActivitySchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  action: z.string(),
  label: z.string(),
  outcome: z.enum(["allowed", "denied", "failed"]),
  context: z.string().nullable(),
  account: z
    .object({ kind: z.enum(["person", "service_account"]), id: z.string() })
    .optional()
    .describe("The service account that acted for the person, such as an API key."),
  actor: z.string().optional().describe("Who acted, as one sentence, such as `Anna via Backup script`. Present together with `account`."),
});
export type AccountActivity = z.infer<typeof AccountActivitySchema>;

export const AccountActivityListResponseSchema = z.object({
  items: z.array(AccountActivitySchema),
});
export type AccountActivityListResponse = z.infer<typeof AccountActivityListResponseSchema>;

/** An ID counts the same in capital and small letters, so it is read in small letters, as PostgreSQL returns it. */
export const AuthenticatedPrincipalSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("user").describe("One user account."),
    userId: z.uuid().toLowerCase().describe("Exact user ID returned by the Accounts directory."),
  }),
  z.object({
    type: z.literal("group").describe("Members of one group."),
    groupId: z.uuid().toLowerCase().describe("Exact group ID returned by the Accounts directory."),
  }),
  z.object({
    type: z.literal("service_account").describe("One service account."),
    serviceAccountId: z.uuid().toLowerCase().describe("Exact service account ID returned by the Accounts directory."),
  }),
  z.object({ type: z.literal("authenticated").describe("Every authenticated identity; no directory ID is needed.") }),
]);

export const PrincipalSchema = z.discriminatedUnion("type", [
  ...AuthenticatedPrincipalSchema.options,
  z.object({ type: z.literal("public").describe("Public access where supported by the resource; no directory ID is needed.") }),
]);
export type Principal = z.infer<typeof PrincipalSchema>;

export const AccessEntrySchema = z.object({
  id: z.uuid(),
  principal: PrincipalSchema,
  permission: PermissionLevelSchema,
  createdAt: z.string(),
  /**
   * The grant does not count now: its account belongs to a person who does not manage the resource any more, or an app
   * itself signs in with it.
   */
  atRest: z.literal(true).optional(),
  displayName: z.string().optional(),
  /** Explicit group label, kept verbatim in every locale. */
  groupLabel: z.string().optional(),
  avatarHash: z.string().nullable().optional(),
  /** Whose account a `service_account` principal is; presentation only, never authorization. */
  serviceAccountOwner: ServiceAccountOwnerWordSchema.optional(),
  /** `owner`: the account of a `service_account` principal acts with all rights of its person. Presentation only, too. */
  serviceAccountAccess: ServiceAccountAccessSchema.optional(),
  serviceAccountHandle: z.string().optional(),
  serviceAccountDescription: z.string().optional(),
  serviceAccountHref: z.string().optional(),
  /** An app looks after the account, such as that of an agent. Nobody can give it "Manage". */
  serviceAccountManagedByApp: z.literal(true).optional(),
  /** The person who owns the account of a `service_account` principal. Only for people who manage the access of the object. */
  serviceAccountOwnerName: z.string().optional(),
  /**
   * A narrower part of the resource the grant covers, defined by the application, such as Mail's
   * `assigned` conversations. Absent for a grant on the whole resource.
   */
  scope: z.string().min(1).max(64).optional(),
});
export type AccessEntry = z.infer<typeof AccessEntrySchema>;

/**
 * Who has access to a resource and with which role, as everyone with member access may read it: names and roles
 * only, without grant IDs, dates, or scopes. An entry that gives no access now says so, but not why. Nobody can change a
 * grant from it.
 */
export const AccessMemberSchema = AccessEntrySchema.pick({
  principal: true,
  permission: true,
  displayName: true,
  groupLabel: true,
  avatarHash: true,
  serviceAccountOwner: true,
  serviceAccountAccess: true,
  serviceAccountDescription: true,
  atRest: true,
});
export type AccessMember = z.infer<typeof AccessMemberSchema>;

/** The read-only member view of a grant. */
export const toAccessMember = (entry: AccessEntry): AccessMember => ({
  principal: entry.principal,
  permission: entry.permission,
  ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
  ...(entry.groupLabel === undefined ? {} : { groupLabel: entry.groupLabel }),
  ...(entry.avatarHash === undefined ? {} : { avatarHash: entry.avatarHash }),
  ...(entry.serviceAccountOwner === undefined ? {} : { serviceAccountOwner: entry.serviceAccountOwner }),
  ...(entry.serviceAccountAccess === undefined ? {} : { serviceAccountAccess: entry.serviceAccountAccess }),
  ...(entry.serviceAccountDescription === undefined ? {} : { serviceAccountDescription: entry.serviceAccountDescription }),
  ...(entry.atRest ? { atRest: true } : {}),
});

export const NotebookPresenceParticipantSchema = z.object({
  userId: z.uuid(),
  displayName: z.string(),
  avatarHash: z.string().nullable().optional(),
  color: z.string(),
  peerCount: z.number().int().positive(),
  joinedAt: z.string(),
});
export type NotebookPresenceParticipant = z.infer<typeof NotebookPresenceParticipantSchema>;

export const GrantAccessSchema = z.object({
  principal: PrincipalSchema,
  permission: PermissionLevelSchema,
});
export type GrantAccess = z.infer<typeof GrantAccessSchema>;

export const UpdateAccessSchema = z.object({
  permission: PermissionLevelSchema,
});
export type UpdateAccess = z.infer<typeof UpdateAccessSchema>;

// ── Settings (browser-safe types) ────────────────────────────────────

export type SettingKind =
  | "string"
  | "text"
  | "email"
  | "url"
  | "secret"
  | "image"
  | "boolean"
  | "number"
  | "enum"
  | "string_list"
  | "number_list"
  | "storage_bucket"
  | "cron"
  | "timezone"
  | "template";

export type SettingOption = {
  value: string;
  label: string;
};

export type SettingValueSource = "custom" | "env" | "default";

export type SettingEntry = {
  updatedAt?: string | null;
  updatedBy?: { id: string; name: string } | null;
  key: string;
  label: string;
  kind: SettingKind;
  description: string;
  placeholder?: string;
  group: string;
  value: unknown;
  default: unknown;
  resetValue: unknown;
  valueSource: SettingValueSource;
  resetValueSource: Exclude<SettingValueSource, "custom">;
  isCustom: boolean;
  /** A stored row exists but this application cannot decrypt or validate it; `value` is the fallback in use. */
  unreadable: boolean;
  templateVars?: string[];
  options?: SettingOption[];
  storageBuckets?: StorageBucketSummary[];
  min?: number;
  max?: number;
};

// ── Request model ───────────────────────────────────────────────────────────
// `RequestActor` answers "which credential acted?", `AccessSubject` answers
// "whose grants should be checked?". They differ for a user-bound credential:
// the actor is a service account, the subject is its user.

/**
 * How much a sign-in allows that is itself no longer part of the call: a program (`oauth`) or a key (`api_key`) gave an
 * order that goes on later under a mandate. An empty list allows nothing. Every scope check of Cloud applies it.
 */
export type SignInLimit = { kind: "oauth" | "api_key"; scopes: string[] };

export type InvocationProvenance = {
  kind: "invocation";
  callingAppId: string;
  credentialKind: "session" | "oauth" | "api_key" | "mandate";
  invocationId: string;
  parentInvocationId?: string;
  requestId?: string | null;
  /** The OAuth client of the original sign-in, also for a person. */
  oauthClientId?: string;
  /** The end of the original sign-in, never that of this invocation. */
  credentialExpiresAt?: string;
  /** The limit of the sign-in from which the order under this mandate came. Absent when it has none. */
  signInLimit?: SignInLimit;
  mandateId?: string;
  mandateRevision?: number;
  workloadType?: string;
  workloadId?: string;
  /** One concrete run of this workload, when its owner tracks runs. */
  workloadRun?: string;
  /** Signed Code attempt fence; absent on nested queries. */
  workloadGeneration?: number;
};

export type UserRequestActor = {
  kind: "user";
  user: User;
  /** Present only for OAuth, including forwarded calls and actor-only permission checks. */
  oauthScopes?: readonly string[];
  delegation?: InvocationProvenance;
  /** `"app"` when the person acts through the mobile app's session; see the server's `UserRequestActor`. */
  sessionKind?: "app";
};

export type ServiceAccountRequestActor = {
  kind: "service_account";
  serviceAccount: ServiceAccount;
  delegatedUser: User | null;
  scopes: string[];
  /** An API key without scopes of its own, or a mandate for an account with all rights of its person; see the server's `ServiceAccountRequestActor`. */
  unscoped?: true;
  credentialId?: string | null;
  /** Public OAuth client identifier, never the bearer token. */
  oauthClientId?: string | null;
  credentialExpiresAt?: string | null;
  delegation?: InvocationProvenance;
  /** `"app"` when the account acts beside the mobile app's session of its person; see the server's `ServiceAccountRequestActor`. */
  sessionKind?: "app";
};

export type RequestActor = UserRequestActor | ServiceAccountRequestActor;

export type AccessSubject =
  | { type: "user"; userId: string; delegatedByServiceAccountId?: string | null }
  | { type: "service_account"; serviceAccountId: string };
