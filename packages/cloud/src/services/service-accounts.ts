import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { getProcessApplicationId } from "../_internal/process-identity";
import { withTransaction } from "../_internal/sql-transaction";
import { isCodeAccount, isOwnAccountOfPerson } from "../access/service-account-facts";
import { AGENT_ACCOUNT_ENDED_CONSTRAINT } from "../ai/agents/contracts";
import type { AdminServiceAccount, AdminServiceAccountOwner } from "../contracts/admin-service-accounts";
import type { ServiceAccountAccess, ServiceAccountManager, ServiceAccountOwner } from "../contracts/shared";
import { wakeIdentityAccessChanged } from "../events/app-access";
import { sql } from "../runtime/clients";
import { AccessMutationBusyError } from "../server/services/access";
import { decodeAccountCategoryEnabled } from "./account-category-policy";
import { isAccountExpired } from "./account-model";
import { organizationAccountSql } from "./accounts/group-sql";
import { hasReservedEmergencyUid } from "./accounts/identity";
import { isUniqueViolation, violatedConstraint } from "./postgres";
import { isLockConflict, isObjectEndedError } from "./resource-end";

export type ServiceAccountKind = "user_delegated" | "resource_bound" | "standalone" | "agent" | "code";
/** `waiting`: the account belongs to an object since before the changeover, and its app has not taken it over yet. */
export type ServiceAccountStatus = "active" | "disabled" | "waiting";

/**
 * The two stored kinds of an account of the organization. New accounts are stored as `agent`, because Chat already
 * treats these as it will treat both later. Everything in the administration of accounts and groups treats them alike.
 */
export type StandaloneServiceAccountKind = Extract<ServiceAccountKind, "standalone" | "agent">;
export const STANDALONE_SERVICE_ACCOUNT_KINDS = ["standalone", "agent"] as const satisfies readonly StandaloneServiceAccountKind[];

/** Accounts that resolve their own resource grants instead of a user or resource binding.
 * Code uses its own grant and reads what is public; groups and all signed-in people never include it.
 */
export const serviceAccountUsesOwnGrants = (kind: ServiceAccountKind | null): kind is StandaloneServiceAccountKind | "code" =>
  kind === "standalone" || kind === "agent" || kind === "code";

/** Whether this account may hold a credential of any kind. Code accounts never do,
 * including API tokens, OAuth clients and app keys. Each credential also checks
 * its own binding (app keys belong only to resource-bound cloud.app accounts).
 * An account without a kind belongs to a person. One with rights of its own holds API keys only, and only the functions
 * for API keys accept it. One that Core keeps for an agent of the person holds none.
 */
export const serviceAccountMayHoldCredentials = (kind: string | null): kind is Exclude<ServiceAccountKind, "code"> =>
  kind === "user_delegated" || kind === "resource_bound" || kind === "standalone" || kind === "agent";

/**
 * Whose rights an account uses: those of the person who owns it, or its own. The one place that answers this from an
 * account; new code asks here, never for the kind. An account that code built without `access` has no person's rights.
 */
export const serviceAccountAccess = (account: Pick<ServiceAccount, "access">): ServiceAccountAccess => account.access ?? "own";

export type ServiceAccount = {
  id: string;
  name: string;
  /** What people see instead of the technical `name` of a Code account. Only a sign-in fills this and `avatarHash`. */
  title?: string | null;
  avatarHash?: string | null;
  /** The older description. Null for an account of a person with rights of its own or for a personal agent: neither fits a kind. */
  kind: ServiceAccountKind | null;
  status: ServiceAccountStatus;
  delegatedUserId: string | null;
  appId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  createdBy: string | null;
  createdAt: string;
  /** Only a sign-in with an account of a person that has rights of its own fills it. */
  ownerPerson?: ServiceAccountOwnerPerson;
} & Partial<ServiceAccountFacts>;

/**
 * What a request with an account of a person that has rights of its own knows about this person. It is not the person's
 * identity: nothing of theirs is loaded, and it never says whose rights apply.
 */
export type ServiceAccountOwnerPerson = {
  name: string;
  /** An app without guests stays closed for the account of a guest. */
  guest: boolean;
  expiresAt: string | null;
  /** Changes when the person signs out everywhere, which ends the live connections of the account, too. */
  epoch: string;
};

/**
 * Who owns an account, whose rights it uses, and which app looks after it. Every account that Cloud reads has all three;
 * `ServiceAccount` leaves them optional for code that builds an account itself.
 */
export type ServiceAccountFacts = {
  owner: ServiceAccountOwner;
  /** `own`: only what was shared with this account. `owner`: all current rights of the person who owns it. */
  access: ServiceAccountAccess;
  /** `null` for an account created by hand. */
  managedBy: ServiceAccountManager | null;
};

export type ServiceAccountFactsRow = {
  owned_by_user_id: string | null;
  owned_by_type: string | null;
  owned_by_id: string | null;
  account_access: ServiceAccountAccess;
  managed_by_app: string | null;
  managed_for_type: string | null;
  managed_for_id: string | null;
};

/** The columns behind {@link ServiceAccountFacts}, for a query that calls `auth.service_accounts` `sa`. */
export const serviceAccountFactsSql = () =>
  sql`sa.owned_by_user_id, sa.owned_by_type, sa.owned_by_id, sa.account_access, sa.managed_by_app, sa.managed_for_type, sa.managed_for_id`;

export const serviceAccountFacts = (row: ServiceAccountFactsRow): ServiceAccountFacts => ({
  owner:
    row.owned_by_user_id !== null
      ? { kind: "person", userId: row.owned_by_user_id }
      : row.owned_by_type !== null && row.owned_by_id !== null
        ? { kind: "resource", ref: { type: row.owned_by_type, id: row.owned_by_id } }
        : { kind: "organization" },
  access: row.account_access,
  managedBy:
    row.managed_by_app === null
      ? null
      : {
          appId: row.managed_by_app,
          for: row.managed_for_type !== null && row.managed_for_id !== null ? { type: row.managed_for_type, id: row.managed_for_id } : null,
        },
});

/**
 * An app looks after this account `sa`, so it gets no API key. Exempt is only the account with which an app itself
 * signs in. The database refuses such a key too (`refuse_key_of_managed_account`).
 */
export const managedWithoutApiKeysSql = () =>
  sql`(sa.managed_by_app IS NOT NULL AND (sa.owned_by_type = 'cloud.app' AND sa.owned_by_id = sa.managed_by_app
    AND sa.managed_for_type IS NULL) IS NOT TRUE)`;

/** Joins as `u` the person whose current rights the account `sa` uses. An account with access of its own has none. */
export const serviceAccountPersonJoin = () => sql`LEFT JOIN auth.users u ON sa.account_access = 'owner' AND u.id = sa.owned_by_user_id`;

/** Joins as `account_owner` the person behind an account `sa` with rights of its own; `serviceAccountOwnerSql()` reads it. */
export const serviceAccountOwnerJoin = () =>
  sql`LEFT JOIN auth.users account_owner ON sa.account_access = 'own' AND account_owner.id = sa.owned_by_user_id`;

/** What {@link currentOwnerPerson} asks, in the query that already loads the account. */
export const serviceAccountOwnerSql = () => sql`CASE WHEN account_owner.id IS NOT NULL THEN jsonb_build_object(
    'uid', account_owner.uid, 'name', COALESCE(NULLIF(account_owner.display_name, ''), account_owner.uid),
    'provider', account_owner.provider, 'profile', account_owner.profile, 'active', account_owner.status = 'active',
    'expiresAt', to_char(account_owner.account_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'epoch', account_owner.auth_epoch::text,
    'category', (SELECT value FROM settings.entries WHERE key = 'user.category.' ||
      CASE WHEN account_owner.provider = 'ipa' THEN 'freeipa' WHEN account_owner.profile = 'guest' THEN 'guest' ELSE 'login' END || '.enabled')
  )::text END AS account_owner`;

export type ServiceAccountOwnerRow = { account_owner: string | null };
type StoredOwnerPerson = {
  uid: string;
  name: string;
  provider: "local" | "ipa";
  profile: "guest" | "user";
  active: boolean;
  expiresAt: string | null;
  epoch: string;
  category: string | null;
};

/**
 * The person behind an account with rights of its own, or null while that person may not sign in: locked, expired, their
 * kind of account disabled, or the reserved emergency administrator. The account then does not sign in either.
 */
export const currentOwnerPerson = async (row: ServiceAccountOwnerRow): Promise<ServiceAccountOwnerPerson | null> => {
  if (row.account_owner === null) return null;
  const person = JSON.parse(row.account_owner) as StoredOwnerPerson;
  if (!person.active || isAccountExpired(person.expiresAt) || hasReservedEmergencyUid(person)) return null;
  if (!(await decodeAccountCategoryEnabled(person.category))) return null;
  return { name: person.name, guest: person.profile === "guest", expiresAt: person.expiresAt, epoch: person.epoch };
};

/** Who acted, as an entry stores it: a person (`user`), an account (`service_account`) or something else, such as a workflow. */
export type StoredActor = { kind: string; id: string };

/**
 * A subquery `(kind, id)` with everyone whose entries belong to this caller. Whose something is follows whose rights apply:
 * a person and all accounts that act with all rights of this person are one, also after an account was deleted. Everybody
 * else has only the own entries. New entries still store who acted.
 *
 * This never answers whether the caller may read or change an entry. Check that as well.
 */
export const ownActorsSql = ({ kind, id }: StoredActor) => {
  const self = sql`SELECT ${kind}::text AS kind, ${id}::uuid AS id`;
  if (kind !== "user" && kind !== "service_account") return sql`(${self})`;
  const person =
    kind === "user"
      ? self
      : sql`SELECT 'user'::text AS kind, acting.owned_by_user_id AS id FROM auth.service_accounts acting
          WHERE acting.id = ${id}::uuid AND acting.account_access = 'owner'
          UNION ALL SELECT 'user', gone.person_id FROM auth.deleted_service_accounts gone
          WHERE gone.id = ${id}::uuid AND gone.access = 'owner' AND gone.person_id IS NOT NULL`;
  return sql`(${self} UNION ${person} UNION SELECT 'service_account', own.id FROM (${person}) person
    JOIN auth.service_accounts own ON own.account_access = 'owner' AND own.owned_by_user_id = person.id
    UNION SELECT 'service_account', gone.id FROM (${person}) person
    JOIN auth.deleted_service_accounts gone ON gone.access = 'owner' AND gone.person_id = person.id)`;
};

/**
 * {@link ownActorsSql} as a list. The first one stays the same for all of them, so it can stand for them in a key: the
 * person, or the caller where no rights of a person apply. The accounts follow, the oldest first, and the deleted ones last.
 */
export const ownActors = async (actor: StoredActor, db: SQL = sql): Promise<[StoredActor, ...StoredActor[]]> => {
  const [first, ...rest] = await db<StoredActor[]>`
    SELECT own.kind, own.id FROM ${ownActorsSql(actor)} own
    LEFT JOIN auth.service_accounts sa ON own.kind = 'service_account' AND sa.id = own.id
    ORDER BY own.kind = 'user' DESC, sa.created_at, own.id
  `;
  return first ? [first, ...rest] : [actor];
};

/** Whether an entry of this actor belongs to the caller of {@link ownActors}. The same id of another kind does not. */
export const isOwnActor = (own: readonly StoredActor[], kind: string | null, id: string | null): boolean =>
  own.some((actor) => actor.kind === kind && actor.id === id);

type DbServiceAccount = ServiceAccountFactsRow & {
  id: string;
  name: string;
  kind: ServiceAccountKind | null;
  status: ServiceAccountStatus;
  delegated_user_id: string | null;
  app_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  created_by: string | null;
  created_at: Date;
};

/** What {@link mapServiceAccount} reads, for a query that calls `auth.service_accounts` `sa`. */
const accountSql = () =>
  sql`sa.id, sa.name, sa.kind, sa.status, sa.delegated_user_id, sa.app_id, sa.resource_type, sa.resource_id, sa.created_by, sa.created_at,
    ${serviceAccountFactsSql()}`;

const mapServiceAccount = (row: DbServiceAccount): ServiceAccount => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  status: row.status,
  delegatedUserId: row.delegated_user_id,
  appId: row.app_id,
  resourceType: row.resource_type,
  resourceId: row.resource_id,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  ...serviceAccountFacts(row),
});

const trimRequired = (value: string): string => value.trim();

const isForeignKeyViolation = (error: unknown): boolean => (error as { code?: string } | null)?.code === "23503";
const MANAGED_UNIQUE_CONSTRAINT = "uniq_service_accounts_managed";
const STANDALONE_NAME_UNIQUE_CONSTRAINT = "uniq_service_accounts_standalone_name";
const MAX_NAME_LENGTH = 120;

/**
 * The account of an app, which is the one that it looks after, or the oldest account at an object that no app keeps for
 * it. An account at an object from before the changeover does not count until its app has taken it over: a key there would
 * open nothing. One that an administrator disabled counts, so that nobody gets around the block with a second account.
 * After the app has taken it over, the account belongs to one key and never counts: whoever asks for an account that
 * several keys share would raise the access of this key.
 */
export const getByResource = async (params: {
  appId: string;
  resourceType: string;
  resourceId: string;
}): Promise<ServiceAccount | null> => {
  const [row] = await sql<DbServiceAccount[]>`
    SELECT ${accountSql()}
    FROM auth.service_accounts sa
    WHERE kind = 'resource_bound'
      AND app_id = ${params.appId}
      AND resource_type = ${params.resourceType}
      AND resource_id = ${params.resourceId}
      AND (sa.resource_type <> 'cloud.app' OR sa.managed_by_app = sa.app_id)
      AND (sa.managed_by_app IS NULL OR sa.owned_by_type = 'cloud.app')
      AND sa.status <> 'waiting'
      AND sa.taken_over_at IS NULL
      AND NOT (sa.status = 'disabled' AND ${disabledByChangeoverSql()})
    ORDER BY sa.created_at ASC, sa.id ASC
    LIMIT 1
  `;
  return row ? mapServiceAccount(row) : null;
};

export const get = async (params: { id: string }, db: SQL = sql): Promise<ServiceAccount | null> => {
  const [row] = await db<DbServiceAccount[]>`
    SELECT ${accountSql()}
    FROM auth.service_accounts sa
    WHERE id = ${params.id}::uuid
  `;
  return row ? mapServiceAccount(row) : null;
};

/**
 * The account as a sign-in would load it, for work that was stored before or that nobody signed in for, or null if it may
 * not act now: it is not active, or a person gave it rights of its own and may not sign in. For an account that uses the
 * rights of its owner, ask about that person as well.
 */
export const getActive = async (params: { id: string }, db: SQL = sql): Promise<ServiceAccount | null> => {
  const [row] = await db<(DbServiceAccount & ServiceAccountOwnerRow)[]>`
    SELECT ${accountSql()}, ${serviceAccountOwnerSql()}
    FROM auth.service_accounts sa ${serviceAccountOwnerJoin()}
    WHERE sa.id = ${params.id}::uuid AND sa.status = 'active'
  `;
  if (!row) return null;
  const account = mapServiceAccount(row);
  if (!isOwnAccountOfPerson(account)) return account;
  const ownerPerson = await currentOwnerPerson(row);
  return ownerPerson && { ...account, ownerPerson };
};

/** Whether the account may still act, as {@link getActive} says it. */
export const isActive = async (params: { id: string }, db: SQL = sql): Promise<boolean> => (await getActive(params, db)) !== null;

/**
 * The functions give a person an account or a key for one only in Core, whose routes ask the person to confirm it in the
 * browser. A call in another application is a mistake in its code. This stops the mistake, not somebody who writes to the
 * tables.
 */
export const requireCoreForPerson = (
  refusal = "The functions that create an account of a person or an API key for one work only in Core: the person does this in the browser. For work of the application, use ensureManagedServiceAccount().",
): void => {
  const appId = getProcessApplicationId();
  if (appId !== undefined && appId !== "core") throw new Error(refusal);
};

/** An account that acts with all rights of its person. A person can have any number of them, one for each API key. */
export const createUserDelegated = async (
  params: {
    name: string;
    delegatedUserId: string;
    createdBy?: string | null;
  },
  db: SQL = sql,
): Promise<Result<ServiceAccount>> => {
  requireCoreForPerson();
  const name = trimRequired(params.name);
  if (!name) return fail(err.badInput("Service account name is required"));

  try {
    const [row] = await db<DbServiceAccount[]>`
      INSERT INTO auth.service_accounts AS sa (name, kind, delegated_user_id, owned_by_user_id, account_access, created_by)
      VALUES (${name}, 'user_delegated', ${params.delegatedUserId}::uuid, ${params.delegatedUserId}::uuid, 'owner', ${params.createdBy ?? null}::uuid)
      RETURNING ${accountSql()}
    `;
    return row ? ok(mapServiceAccount(row)) : fail(err.internal("Failed to create service account"));
  } catch (error) {
    if (isForeignKeyViolation(error)) return fail(err.notFound("Delegated user"));
    throw error;
  }
};

/**
 * An account of a person with rights of its own. It starts with nothing but what is public: the person adds it to single
 * objects, and each of these grants lasts only as long as the person manages the object. Pass the transaction as `db` to
 * create it together with its key.
 */
export const createOwnOfPerson = async (
  params: { name: string; userId: string; createdBy?: string | null },
  options: { db?: SQL } = {},
): Promise<Result<ServiceAccount>> => {
  requireCoreForPerson();
  const name = trimRequired(params.name);
  if (!name) return fail(err.badInput("Service account name is required"));
  if (name.length > MAX_NAME_LENGTH) return fail(err.badInput(`Service account name must be ${MAX_NAME_LENGTH} characters or fewer`));
  try {
    const [row] = await (options.db ?? sql)<DbServiceAccount[]>`
      INSERT INTO auth.service_accounts AS sa (name, kind, owned_by_user_id, account_access, created_by)
      VALUES (${name}, NULL, ${params.userId}::uuid, 'own', ${params.createdBy ?? null}::uuid)
      RETURNING ${accountSql()}
    `;
    return row ? ok(mapServiceAccount(row)) : fail(err.internal("Failed to create service account"));
  } catch (error) {
    if (isForeignKeyViolation(error)) return fail(err.notFound("Person"));
    throw error;
  }
};

/** The changeover to one account for each key disabled the account `sa`, and nobody has enabled it since. */
export const disabledByChangeoverSql = () => sql`EXISTS (SELECT 1 FROM auth.changeover_disabled_accounts changeover
  WHERE changeover.service_account_id = sa.id AND changeover.enabled_at IS NULL)`;

type ResourceBoundInput = { name: string; appId: string; resourceType: string; resourceId: string; createdBy?: string | null };

/**
 * An app looks after one account of its own. `claim` asks for that place also when another account may
 * have appeared meanwhile. `null`: somebody else got the place first.
 */
const insertResourceBound = async (params: ResourceBoundInput, claim: boolean, db: SQL = sql): Promise<Result<ServiceAccount> | null> => {
  const name = trimRequired(params.name);
  const appId = trimRequired(params.appId);
  const resourceType = trimRequired(params.resourceType);
  const resourceId = trimRequired(params.resourceId);
  if (!name) return fail(err.badInput("Service account name is required"));
  if (!appId || !resourceType || !resourceId) return fail(err.badInput("Resource binding is required"));

  // An app itself is `cloud.app/<appId>`.
  const type = `${appId}.${resourceType}`;
  const atApp = resourceType === "cloud.app" || type === "cloud.app";
  const owner = atApp ? { type: "cloud.app", id: appId } : { type, id: resourceId };
  const ofApp = resourceType === "cloud.app" && resourceId === appId;
  const managedBy = !ofApp
    ? sql`NULL`
    : claim
      ? sql`${appId}`
      : sql`CASE WHEN NOT EXISTS (SELECT 1 FROM auth.service_accounts other WHERE other.kind = 'resource_bound'
          AND other.app_id = ${appId} AND other.resource_type = 'cloud.app' AND other.resource_id = ${appId}) THEN ${appId} END`;

  try {
    // The database can refuse the account. In a transaction of the caller everything before it stays usable.
    const [row] = await withTransaction(
      db,
      (tx) => tx<DbServiceAccount[]>`
      INSERT INTO auth.service_accounts AS sa
        (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access, managed_by_app, created_by)
      VALUES (${name}, 'resource_bound', ${appId}, ${resourceType}, ${resourceId}, ${owner.type},
        ${owner.id}, 'own', ${managedBy}, ${params.createdBy ?? null}::uuid)
      RETURNING ${accountSql()}
    `,
    );
    return row ? ok(mapServiceAccount(row)) : fail(err.internal("Failed to create service account"));
  } catch (error) {
    if (isForeignKeyViolation(error)) return fail(err.notFound("Creator"));
    if (isUniqueViolation(error, MANAGED_UNIQUE_CONSTRAINT)) return null;
    if (isObjectEndedError(error)) return fail(err.notFound("Object"));
    if (isLockConflict(error)) throw new AccessMutationBusyError();
    throw error;
  }
};

/** Always adds an account. The first one at an app is the one that the app looks after. */
export const createResourceBound = async (params: ResourceBoundInput, db: SQL = sql): Promise<Result<ServiceAccount>> =>
  (await insertResourceBound(params, false, db)) ??
  // Another first account of the app was faster. Now it is visible, so this one counts as created by hand.
  (await insertResourceBound(params, false, db)) ??
  fail(err.internal("Failed to create service account"));

/** An account of the organization. It starts with nothing but what is public. */
export const createStandalone = async (
  params: {
    name: string;
    /** Only for tests of the older stored kind. */
    kind?: StandaloneServiceAccountKind;
    createdBy?: string | null;
  },
  db: SQL = sql,
): Promise<Result<ServiceAccount>> => {
  const name = trimRequired(params.name);
  if (!name) return fail(err.badInput("Service account name is required"));
  if (name.length > MAX_NAME_LENGTH) return fail(err.badInput(`Service account name must be ${MAX_NAME_LENGTH} characters or fewer`));

  try {
    const [row] = await db<DbServiceAccount[]>`
      INSERT INTO auth.service_accounts AS sa (name, kind, account_access, created_by)
      VALUES (${name}, ${params.kind ?? "agent"}, 'own', ${params.createdBy ?? null}::uuid)
      RETURNING ${accountSql()}
    `;
    return row ? ok(mapServiceAccount(row)) : fail(err.internal("Failed to create service account"));
  } catch (error) {
    if (isForeignKeyViolation(error)) return fail(err.notFound("Creator"));
    if (isUniqueViolation(error, STANDALONE_NAME_UNIQUE_CONSTRAINT)) return fail(err.conflict("Service account name already exists"));
    throw error;
  }
};

type DbAdminAccount = DbServiceAccount & AdminOwnerPersonRow & { awaits_app: boolean };

/** What {@link adminServiceAccountOwner} reads about the person who owns the account `sa`, joined as `du`. */
export type AdminOwnerPersonRow = { delegated_uid: string | null; delegated_display_name: string | null; delegated_mail: string | null };
export const adminServiceAccountOwner = (owner: ServiceAccountOwner, person: AdminOwnerPersonRow): AdminServiceAccountOwner =>
  owner.kind === "person"
    ? {
        kind: "person",
        userId: owner.userId,
        uid: person.delegated_uid ?? owner.userId,
        name: person.delegated_display_name || person.delegated_uid || owner.userId,
        mail: person.delegated_mail,
      }
    : owner;

const adminAccountSql = () =>
  sql`sa.awaits_app, du.uid AS delegated_uid, du.display_name AS delegated_display_name, du.mail AS delegated_mail, ${accountSql()}`;

const mapAdminAccount = (row: DbAdminAccount): AdminServiceAccount => {
  const { owner, managedBy } = serviceAccountFacts(row);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    waitsForApp: row.awaits_app,
    owner: adminServiceAccountOwner(owner, row),
    managedBy,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
};

/** Any account by its id, for an administrator, with its owner. */
export const getForAdmin = async (params: { id: string }): Promise<AdminServiceAccount | null> => {
  const [row] = await sql<DbAdminAccount[]>`
    SELECT ${adminAccountSql()} FROM auth.service_accounts sa LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE sa.id = ${params.id}::uuid`;
  return row ? mapAdminAccount(row) : null;
};

/**
 * Why an administrator does not enable or disable this account by itself, or null: an app's own account and an account
 * of Code are stopped where the app and the Code are stopped. One that an app keeps for something of its own, such as an
 * automation, has no other switch.
 */
export const administeredElsewhere = (account: Pick<ServiceAccount, "kind" | "owner" | "managedBy">): ServiceError | null =>
  isCodeAccount(account)
    ? {
        code: "SERVICE_ACCOUNT_OF_CODE",
        status: 409,
        message: "This account belongs to Code. Stop the Code under Administration › Code.",
      }
    : account.managedBy && account.owner?.kind === "resource" && account.owner.ref.type === "cloud.app"
      ? {
          code: "SERVICE_ACCOUNT_OF_APP",
          status: 409,
          message: `The app "${account.managedBy.appId}" signs in with this account. Enable or disable it under Administration › Apps, or with PATCH /api/admin/identity/workloads/${account.managedBy.appId}.`,
        }
      : null;

/** A page of the accounts of the organization. Accounts of people and objects stay with their owners. */
export const listStandalone = async (params: {
  status?: ServiceAccountStatus;
  search?: string;
  page?: number;
  perPage?: number;
}): Promise<{ items: AdminServiceAccount[]; page: number; perPage: number; total: number; hasNext: boolean }> => {
  const page = Math.max(1, params.page ?? 1);
  const perPage = Math.max(1, Math.min(params.perPage ?? 100, 500));
  const offset = (page - 1) * perPage;
  const status = params.status ?? null;
  const search = params.search?.trim() || null;
  const rows = await sql<(DbAdminAccount & { total: number })[]>`
    SELECT ${adminAccountSql()},
      COUNT(*) OVER()::int AS total
    FROM auth.service_accounts sa
    LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE ${organizationAccountSql()}
      AND (${status}::text IS NULL OR sa.status = ${status})
      AND (${search}::text IS NULL OR sa.name ILIKE '%' || ${search} || '%')
    ORDER BY sa.created_at DESC, sa.id DESC
    LIMIT ${perPage}
    OFFSET ${offset}
  `;
  const total = rows[0]?.total ?? 0;
  return { items: rows.map(mapAdminAccount), page, perPage, total, hasNext: page * perPage < total };
};

export const getOrCreateResourceBound = async (params: ResourceBoundInput): Promise<Result<ServiceAccount>> => {
  const existing = await getByResource(params);
  if (existing) return ok(existing);

  const created = await insertResourceBound(params, true);
  if (created) return created;

  const raced = await getByResource(params);
  return raced ? ok(raced) : fail(err.internal("Failed to load resource service account"));
};

/**
 * Enables or disables an account by hand and returns its new status. Only its app ends the wait of an account at an
 * object, so one that is enabled before waits again.
 */
export const setStatus = async (params: { id: string; status: "active" | "disabled" }): Promise<Result<ServiceAccountStatus>> => {
  const change = async (tx: SQL): Promise<Result<ServiceAccountStatus>> => {
    const [seen] = await tx<{ taken_over: boolean }[]>`
      SELECT taken_over_at IS NOT NULL AS taken_over FROM auth.service_accounts WHERE id = ${params.id}::uuid`;
    const [account] = await tx<{ status: ServiceAccountStatus; awaits_app: boolean; taken_over: boolean }[]>`
      SELECT status, awaits_app, taken_over_at IS NOT NULL AS taken_over FROM auth.service_accounts WHERE id = ${params.id}::uuid FOR UPDATE`;
    if (!account) return fail(err.notFound("Service account"));
    // While this waited, its app gave the other keys accounts of their own. A block here would not reach them.
    if (account.taken_over && !seen?.taken_over)
      return fail(
        err.conflict(
          "The app of this account has just taken it over, and each of its keys now has its own account. Check them and try again.",
        ),
      );
    if (params.status === "active" && account.status === "waiting")
      return fail({
        code: "SERVICE_ACCOUNT_WAITING",
        status: 409,
        message: "This account waits until its app takes it over. An administrator cannot make it active before.",
      });
    const status = params.status === "active" && account.awaits_app ? "waiting" : params.status;
    await tx`UPDATE auth.service_accounts SET status = ${status} WHERE id = ${params.id}::uuid`;
    if (params.status === "active")
      await tx`UPDATE auth.changeover_disabled_accounts SET enabled_at = now()
        WHERE service_account_id = ${params.id}::uuid AND enabled_at IS NULL`;
    return ok(status);
  };
  const changed = await sql.begin(change).catch((error): Result<ServiceAccountStatus> => {
    if (isObjectEndedError(error))
      return fail({
        code: "SERVICE_ACCOUNT_OBJECT_ENDED",
        status: 409,
        message: "The object of this account no longer exists, so the account stays disabled.",
      });
    if (violatedConstraint(error) === AGENT_ACCOUNT_ENDED_CONSTRAINT)
      return fail({
        code: "SERVICE_ACCOUNT_AGENT_ENDED",
        status: 409,
        message: "The agent of this account was deleted, so the account stays disabled.",
      });
    throw error;
  });
  if (changed.ok) wakeIdentityAccessChanged();
  return changed;
};

/**
 * Deletes an account with rights of its own. One that acts with all rights of a person is not found: only this person
 * deletes it, with `personServiceAccounts.remove()`, which keeps a record of who did it.
 */
export const delete_ = async (params: { id: string }): Promise<Result<void>> => {
  try {
    const result = await sql`
      DELETE FROM auth.service_accounts
      WHERE id = ${params.id}::uuid AND account_access <> 'owner'
    `;
    if (result.count === 0) return fail(err.notFound("Service account"));
  } catch (error) {
    // The agent holds its account, so the database decides, also when somebody deletes the agent at the same moment.
    if (violatedConstraint(error) !== "agents_account_id_fkey") throw error;
    return fail({
      code: "SERVICE_ACCOUNT_OF_AGENT",
      status: 409,
      message: "This account belongs to an agent and ends with it. Delete the agent instead.",
    });
  }
  wakeIdentityAccessChanged();
  return ok();
};

export const serviceAccounts = {
  get,
  getActive,
  isActive,
  ownActors,
  ownActorsSql,
  isOwnActor,
  createUserDelegated,
  createOwnOfPerson,
  createResourceBound,
  createStandalone,
  listStandalone,
  getByResource,
  getOrCreateResourceBound,
  setStatus,
  getForAdmin,
  delete: delete_,
};
