import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQLQuery, TransactionSQL } from "bun";
import { HTTPException } from "hono/http-exception";
import { type ManagerCandidate, removesLastManager } from "../../access/managers";
import { accessMessages } from "../../access/messages";
import type { CloudResourceRef } from "../../contracts/resource-reference";
import type { ServiceAccountAccess, ServiceAccountOwnerWord } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import {
  ACCESS_BASIS_INHERITED_ROWS_SETTING,
  ACCESS_BASIS_REFUSED_CONSTRAINT,
  ACCESS_BASIS_ROWS_SETTING,
  type AccessBasisColumns,
  basisCountsSql,
} from "../../services/access-basis";
import {
  recursiveGroupIdsSubquery,
  recursiveServiceAccountGroupIdsSubquery,
  signInAccountOfAppSql,
} from "../../services/accounts/group-sql";
import { type PgError, toPgUuidArray } from "../../services/postgres";
import type { RequestAuthority } from "../middleware/auth";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../request-timeout";

export type AccessDb = typeof sql;

// ==========================
// Permission Levels
// ==========================

export const PERMISSION_LEVELS = ["none", "read", "write", "admin"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

/** Compare permission levels (returns true if a >= b) */
export const hasPermission = (userLevel: PermissionLevel, requiredLevel: PermissionLevel): boolean => {
  const levels = PERMISSION_LEVELS;
  return levels.indexOf(userLevel) >= levels.indexOf(requiredLevel);
};

// ==========================
// Principal Types
// ==========================

export type PrincipalType = "user" | "group" | "service_account" | "authenticated" | "public";

export type Principal =
  | { type: "user"; userId: string }
  | { type: "group"; groupId: string }
  | { type: "service_account"; serviceAccountId: string }
  | { type: "authenticated" }
  | { type: "public" };

export type AccessSubject =
  | { type: "user"; userId: string; delegatedByServiceAccountId?: string | null }
  | { type: "service_account"; serviceAccountId: string };

/** A person whose ID is an SQL expression, such as a column of the same query. */
export type AccessPersonColumn = { type: "user"; userId: SQLQuery };

export type EffectiveGroup = {
  id: string;
  name: string;
};

export type AccessPrincipalColumns = {
  userId: SQLQuery;
  groupId: SQLQuery;
  serviceAccountId: SQLQuery;
  authenticatedOnly: SQLQuery;
  /**
   * `basis_id` of the entry. An entry for an account of a person with rights of its own counts only while that person
   * manages the object through this other entry. Without one it does not count. Pass `NULL` only for entries that are not
   * rows of `auth.access`; such an account matches none of them.
   */
  basisId: SQLQuery;
  /** `basis_inherited` of the entry: the other entry applies to the object only from above, such as that of its folder. */
  basisInherited: SQLQuery;
  /**
   * Needed only by an app whose objects inherit entries: every entry that applies to the object of this row now, as a
   * subquery that selects one uuid column. An object can move away from the entry on which a grant rests, so without this
   * a grant with an inherited basis does not count.
   */
  resourceAccessIds?: SQLQuery;
  /**
   * The level of the entry, which says that public entries count for the accounts that may only read them: Code, an
   * account of an object, and an account of a person with rights of its own. Two things belong together. Pass the column,
   * and read the level only through `buildAccessPrincipalPermission()`: the predicates match a public entry whatever level
   * it gives, so a query that compares, sorts by or returns this column itself gives such an account more than `read`.
   *
   * With `null`, these accounts get nothing through public entries, and the key of an object does not find what is public.
   * Pass it only where no entry can be public, or where the query never meets such an account.
   */
  permission: SQLQuery | null;
};

export type AccessPrincipalTierConditions = {
  serviceAccount: SQLQuery;
  user: SQLQuery;
  group: SQLQuery;
  authenticated: SQLQuery;
  public: SQLQuery;
};

// ==========================
// Access Entry Types
// ==========================

export type AccessEntry = {
  id: string;
  principal: Principal;
  permission: PermissionLevel;
  createdAt: string;
  /**
   * Set on an entry that does not count now. An entry for an account of a person with rights of its own counts again as
   * soon as the person manages the object through the entry's basis. One for the account with which an app signs in never
   * counts.
   */
  atRest?: true;
  // Resolved display info (populated by service)
  displayName?: string;
  groupLabel?: string;
  avatarHash?: string | null;
  serviceAccountOwner?: ServiceAccountOwnerWord;
  /** `owner`: the account acts with all rights of its person. */
  serviceAccountAccess?: ServiceAccountAccess;
  serviceAccountHandle?: string;
  serviceAccountDescription?: string;
  serviceAccountHref?: string;
  /** The person who owns the account of a `service_account` principal. Whoever may read the list may read this name. */
  serviceAccountOwnerName?: string;
};

export type AccessUserSource =
  | { type: "direct" }
  | {
      type: "group";
      /** Top-level group from the access grant, not the nested membership group. */
      groupId: string;
      groupName: string;
    };

export type AccessUser = {
  id: string;
  uid: string;
  displayName: string;
  avatarHash: string | null;
  permission: Exclude<PermissionLevel, "none">;
  source: AccessUserSource;
};

type DbAccess = {
  id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  at_rest: boolean;
};

type DbAccessUser = {
  id: string;
  uid: string;
  display_name: string;
  avatar_hash: string | null;
  permission: Exclude<PermissionLevel, "none">;
  direct: boolean;
  source_group_id: string | null;
  source_group_name: string | null;
};

// ==========================
// Helper Functions
// ==========================

const uniqueIds = (values: string[] | null | undefined): string[] => [...new Set((values ?? []).filter(Boolean))];

const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`);

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  none: 1,
  read: 2,
  write: 3,
  admin: 4,
};

/**
 * Builds a typed access principal from one database access row.
 */
const principalFromDb = (row: DbAccess): Principal => {
  if (row.user_id) return { type: "user", userId: row.user_id };
  if (row.group_id) return { type: "group", groupId: row.group_id };
  if (row.service_account_id) return { type: "service_account", serviceAccountId: row.service_account_id };
  if (row.authenticated_only) return { type: "authenticated" };
  return { type: "public" };
};

/**
 * Maps raw access rows into the normalized AccessEntry shape used by app services.
 */
const mapToAccessEntry = (row: DbAccess): AccessEntry => ({
  id: row.id,
  principal: principalFromDb(row),
  permission: row.permission,
  createdAt: row.created_at.toISOString(),
  ...(row.at_rest ? { atRest: true as const } : {}),
});

// ==========================
// Core Access Service
// ==========================

/** An app looks after the account and may remove it at any time, so it never manages anything. The database refuses it too. */
const managedAccountCannotManage = () => err.badInput("The account of a Code or of an app cannot receive manage access");
/** It never gets more than the person who owns it can take away again. The database refuses it too. */
const ownAccountCannotManage = () => err.badInput("The account of a person with rights of its own cannot receive manage access");
const ownerDoesNotManage = () =>
  fail({
    code: "ACCOUNT_OWNER_DOES_NOT_MANAGE",
    status: 403,
    message:
      "This account belongs to a person who does not manage this through a share, so it cannot be added. Administering Cloud does not count.",
  });

/**
 * The account of an object ends with this object. "Manage" elsewhere would outlive what its managers can see and stop, so
 * it may manage only this one object, and whoever gives the level says at which object the entry stands.
 */
const managesOnlyOwnObject = () =>
  fail({
    code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT",
    status: 403,
    message: "This account belongs to an object, so it can manage only this object. Everywhere else it can edit at most.",
  });

/**
 * The one answer for every account that this caller cannot add, whatever the reason. It must not tell an account that does
 * not exist from a disabled one or from the account of another person.
 */
export const accountNotAvailable = () =>
  fail({
    code: "ACCOUNT_NOT_AVAILABLE",
    status: 403,
    message:
      "This service account cannot be added here. It does not exist, it is disabled, or it belongs to a person. The account of a person can be added only by that person, and only where the application supports it.",
  });
/** Only the person who owns the account reads this. */
const accountNeedsNoShare = () =>
  fail({
    code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON",
    status: 403,
    message:
      "This service account already reaches everything that you reach, so it gets no access of its own. Add an account that has only the access you give it.",
  });

/** It only proves which app is calling. {@link buildAccessServiceAccountCondition} counts no entry for it. */
const onlySignsAppIn = () =>
  fail({
    code: "ACCOUNT_ONLY_SIGNS_APP_IN",
    status: 403,
    message:
      "An app only signs in with this account, so nothing can be shared with it. The app gives the work that needs access an account of its own, with ensureManagedServiceAccount().",
  });

type AccountOwnerRow = {
  owned_by_user_id: string | null;
  signs_app_in: boolean;
  managed: boolean;
  own_of_person: boolean;
  owned_by_type: string | null;
  owned_by_id: string | null;
};
const accountOwnerSql = () => sql`account.owned_by_user_id, ${signInAccountOfAppSql(sql`account`)} AS signs_app_in,
  account.managed_by_app IS NOT NULL AS managed,
  account.owned_by_user_id IS NOT NULL AND account.account_access = 'own' AS own_of_person, account.owned_by_type, account.owned_by_id`;

/** An account that `requestedBy` may add: one that belongs to no person, or to exactly the person who asks. */
const addableBy = (requestedBy: AccessSubject | null | undefined) =>
  sql`(account.owned_by_user_id IS NULL OR account.owned_by_user_id = ${requestedBy?.type === "user" ? requestedBy.userId : null}::uuid)`;

/** The account, kept as it is until the grant is written. Undefined for one that does not exist, is disabled, or is not `among`. */
const lockActiveAccount = async (serviceAccountId: string, db: AccessDb, among: SQLQuery): Promise<AccountOwnerRow | undefined> => {
  const [account] = await db<AccountOwnerRow[]>`
    SELECT ${accountOwnerSql()} FROM auth.service_accounts account
    WHERE account.id = ${serviceAccountId}::uuid AND account.status = 'active' AND ${among} FOR SHARE
  `;
  return account;
};

/**
 * Why `requestedBy` cannot add this account of a person, or null. Only the person who owns it can, signed in or through a
 * program that has all their rights: for both, the access subject of the request is the person. An account with all rights
 * of its person and one that Cloud keeps for a person get no share from anybody.
 */
const ownerRefusal = (account: AccountOwnerRow, requestedBy: AccessSubject | null | undefined) => {
  if (account.owned_by_user_id === null) return null;
  if (requestedBy?.type !== "user" || requestedBy.userId !== account.owned_by_user_id) return accountNotAvailable();
  return account.own_of_person && !account.managed ? null : accountNeedsNoShare();
};

/**
 * Why this account cannot get `permission` at `object`, or null. Taking everything away is always possible. Also for a grant
 * that an application stores without `createAccess()`.
 */
export const grantRefusal = (account: AccountOwnerRow, permission: PermissionLevel, object: CloudResourceRef | undefined) => {
  if (permission === "none") return null;
  if (account.signs_app_in) return onlySignsAppIn();
  if (permission !== "admin") return null;
  if (account.managed) return fail(managedAccountCannotManage());
  if (account.own_of_person) return fail(ownAccountCannotManage());
  // An account at `cloud.app` belongs to no object and keeps its rights.
  const ofObject = account.owned_by_type !== null && account.owned_by_type !== "cloud.app";
  if (ofObject && (object?.type !== account.owned_by_type || object.id !== account.owned_by_id)) return managesOnlyOwnObject();
  return null;
};

/** Writes a grant that rests on a basis. In a transaction the refusal leaves everything before it usable. */
const writeWithBasis = async <T>(db: AccessDb, write: (db: AccessDb) => Promise<T>): Promise<T | null> => {
  try {
    return "savepoint" in db ? await (db as TransactionSQL).savepoint(write) : await write(db);
  } catch (error) {
    const { constraint, constraint_name } = error as PgError;
    if ((constraint ?? constraint_name) === ACCESS_BASIS_REFUSED_CONSTRAINT) return null;
    throw error;
  }
};

/** Entry IDs, or a subquery that selects one uuid column. */
type AccessIds = readonly string[] | SQLQuery;
/** All entries that apply to one object. */
export type ResourceAccess = {
  /** Those given at the object itself. */
  own: AccessIds;
  /** Those that apply to it only from above, such as the entries of its folder. `null` if objects of this app inherit none. */
  inherited: AccessIds | null;
};
const accessIdArray = (accessIds: AccessIds): SQLQuery =>
  Array.isArray(accessIds) ? sql`${toPgUuidArray([...accessIds])}::uuid[]` : sql`ARRAY(${accessIds})::uuid[]`;

/**
 * The entries of the object, named for the one statement that writes the grant, and the best one through which the person
 * who owns the account manages it: one at the object before an inherited one, then their own before one of a group, and that
 * before one for all signed-in people. A change of that entry that is still running is awaited, so the grant is refused
 * instead of resting on an entry that is gone.
 */
const chosenBasis = (serviceAccountId: SQLQuery, resource: ResourceAccess) => sql`
  named AS MATERIALIZED (
    SELECT object_rows.*, set_config(${ACCESS_BASIS_ROWS_SETTING}, own::text, true) AS own_rows,
      set_config(${ACCESS_BASIS_INHERITED_ROWS_SETTING}, inherited::text, true) AS inherited_rows
    FROM (SELECT ${accessIdArray(resource.own)} AS own, ${accessIdArray(resource.inherited ?? [])} AS inherited) object_rows
  ), chosen AS (
    SELECT basis.id FROM named JOIN auth.access basis ON basis.id = ANY(named.own || named.inherited)
    WHERE basis.permission = 'admin'::auth.permission_level AND auth.access_basis_counts(basis.id, ${serviceAccountId})
    ORDER BY (basis.id = ANY(named.own)) IS NOT TRUE, basis.user_id IS NULL, basis.group_id IS NULL, basis.created_at, basis.id
    LIMIT 1
    FOR SHARE OF basis
  )`;

/** What a grant to an account of a person needs: both or none. */
export type OwnAccountGrant = {
  resourceAccess: ResourceAccess;
  /**
   * The `accessSubject` of the request. Only the person who owns the account can add it. `null` if nobody asks, such as
   * for work of the application itself; then no account of a person can be added.
   */
  requestedBy: AccessSubject | null;
};

type NewAccess = { principal: Principal; permission: PermissionLevel; object?: CloudResourceRef } & (
  | OwnAccountGrant
  | { resourceAccess?: undefined; requestedBy?: undefined }
);

/**
 * What `createAccess()` decides before it writes: the refusal, or the account that gets the entry, `null` for every other
 * recipient. A preview of a grant asks this with the parameters of the grant and returns the refusal unchanged.
 */
export const checkNewAccess = async (params: NewAccess, db: AccessDb = sql): Promise<Result<AccountOwnerRow | null>> => {
  const { principal, permission } = params;
  if (principal.type === "user") {
    const [user] = await db<{ id: string }[]>`
      SELECT id FROM auth.users WHERE id = ${principal.userId}::uuid
    `;
    return user ? ok(null) : fail(err.notFound("User"));
  }
  if (principal.type === "group") {
    const [group] = await db<{ id: string }[]>`
      SELECT id FROM auth.groups WHERE id = ${principal.groupId}::uuid
    `;
    return group ? ok(null) : fail(err.notFound("Group"));
  }
  if (principal.type !== "service_account") return ok(null);
  const account = await lockActiveAccount(principal.serviceAccountId, db, addableBy(params.requestedBy));
  if (!account) return accountNotAvailable();
  // Before every other answer about the account, because those say something about it.
  const refusal = ownerRefusal(account, params.requestedBy) ?? grantRefusal(account, permission, params.object);
  if (refusal) return refusal;
  return account.own_of_person && !params.resourceAccess ? accountNotAvailable() : ok(account);
};

/**
 * Create a new access entry.
 * Returns the created entry ID.
 *
 * For an account of a person with rights of its own, pass every entry that applies to exactly this object as
 * `resourceAccess`, inherited ones apart, and who makes the request as `requestedBy`. The new entry then rests on the one
 * through which that person manages the object. Without such an entry the grant is refused with
 * `ACCOUNT_OWNER_DOES_NOT_MANAGE`. If the account already has an entry at the object, call `renewAccess()` instead of
 * refusing.
 *
 * Only the person who owns such an account can add it. Everybody else gets `ACCOUNT_NOT_AVAILABLE`, as for an account that
 * does not exist or is disabled.
 *
 * An account that belongs to an object may get `admin` only at exactly this object. Name the object of the entry as
 * `object`, the way its accounts are stored. Without it, or at another object, `admin` is refused with
 * `ACCOUNT_MANAGES_ONLY_ITS_OBJECT`.
 *
 * The account with which an app itself signs in gets nothing through shares. Every level except `none` is refused with
 * `ACCOUNT_ONLY_SIGNS_APP_IN`, here, in `renewAccess()` and in `updateAccess()`.
 */
export const createAccess = async (params: NewAccess, db: AccessDb = sql): Promise<Result<{ id: string }>> => {
  const { principal, permission, resourceAccess } = params;
  const checked = await checkNewAccess(params, db);
  if (!checked.ok) return checked;

  const userId = principal.type === "user" ? principal.userId : null;
  const groupId = principal.type === "group" ? principal.groupId : null;
  const serviceAccountId = principal.type === "service_account" ? principal.serviceAccountId : null;
  const authenticatedOnly = principal.type === "authenticated";

  if (checked.data?.own_of_person && resourceAccess) {
    const account = sql`${serviceAccountId}::uuid`;
    const granted = await writeWithBasis(
      db,
      (tx) => tx<{ id: string }[]>`
        WITH ${chosenBasis(account, resourceAccess)}
        INSERT INTO auth.access (service_account_id, permission, basis_id)
        SELECT ${account}, ${permission}::auth.permission_level, chosen.id FROM chosen CROSS JOIN named WHERE named.own_rows IS NOT NULL
        RETURNING id
      `,
    );
    return granted?.[0] ? ok({ id: granted[0].id }) : ownerDoesNotManage();
  }
  // public: user/group null, authenticated_only false

  const [row] = await db<{ id: string }[]>`
    INSERT INTO auth.access (user_id, group_id, service_account_id, authenticated_only, permission)
    VALUES (${userId}::uuid, ${groupId}::uuid, ${serviceAccountId}::uuid, ${authenticatedOnly}, ${permission}::auth.permission_level)
    RETURNING id
  `;

  if (!row) {
    return fail(err.internal("Failed to create access entry"));
  }

  return ok({ id: row.id });
};

/**
 * Give an entry at rest a new basis and level, when the account of a person with rights of its own is added again and the
 * person manages the object another way now. An entry that still counts stays as it is and answers with a conflict, as for
 * any recipient who already has access. `resourceAccess`, `requestedBy` and the refusals as in `createAccess()`.
 */
export const renewAccess = async (
  params: { id: string; permission: PermissionLevel } & OwnAccountGrant,
  db: AccessDb = sql,
): Promise<Result<void>> => {
  const { own, inherited } = params.resourceAccess;
  const resourceAccessIds = sql`${accessIdArray(own)} || ${accessIdArray(inherited ?? [])}`;
  const [entry] = await db<{ service_account_id: string | null; at_rest: boolean; signs_app_in: boolean | null }[]>`
    SELECT a.service_account_id, ${accessAtRest({ resourceAccessIds })} AS at_rest, ${signInAccountOfAppSql(sql`account`)} AS signs_app_in
    FROM auth.access a LEFT JOIN auth.service_accounts account ON account.id = a.service_account_id WHERE a.id = ${params.id}::uuid
  `;
  if (entry?.signs_app_in) return params.permission === "none" ? updateAccess({ id: params.id, permission: "none" }, db) : onlySignsAppIn();
  if (!entry) return fail(err.notFound("Access entry"));
  if (!entry.at_rest || !entry.service_account_id) return fail(err.conflict("This account already has access"));
  const account = await lockActiveAccount(entry.service_account_id, db, addableBy(params.requestedBy));
  const notByThisPerson = account ? ownerRefusal(account, params.requestedBy) : accountNotAvailable();
  if (notByThisPerson) return notByThisPerson;
  if (params.permission === "admin") return fail(ownAccountCannotManage());
  const renewed = await writeWithBasis(
    db,
    (tx) => tx`
    WITH ${chosenBasis(sql`${entry.service_account_id}::uuid`, params.resourceAccess)}
    UPDATE auth.access a SET permission = ${params.permission}::auth.permission_level, basis_id = chosen.id
    FROM chosen CROSS JOIN named
    WHERE a.id = ${params.id}::uuid AND named.own_rows IS NOT NULL
  `,
  );
  return renewed?.count ? ok() : ownerDoesNotManage();
};

/**
 * Get an access entry by ID. Pass the entries that apply to its object as `resourceAccessIds` if objects of the app
 * inherit entries; otherwise a grant with an inherited basis is reported at rest.
 */
export const getAccess = async (params: { id: string; resourceAccessIds?: AccessIds }, db: AccessDb = sql): Promise<AccessEntry | null> => {
  const [row] = await db<DbAccess[]>`
    SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      ${accessAtRest(params.resourceAccessIds ? { resourceAccessIds: accessIdArray(params.resourceAccessIds) } : {})} AS at_rest
    FROM auth.access a
    WHERE a.id = ${params.id}::uuid
  `;
  return row ? mapToAccessEntry(row) : null;
};

/**
 * Update an access entry's permission level. To raise the account of an object to `admin`, name the object of the entry
 * as in `createAccess()`.
 */
export const updateAccess = async (
  params: { id: string; permission: PermissionLevel; object?: CloudResourceRef },
  db: AccessDb = sql,
): Promise<Result<void>> => {
  if (params.permission !== "none") {
    // Whether an app signs in with the account never changes, so a lower level needs no lock. Some applications may only
    // read the accounts, and a lock needs more than that.
    const [account] = await db<AccountOwnerRow[]>`
      SELECT ${accountOwnerSql()}
      FROM auth.service_accounts account
      JOIN auth.access entry ON entry.service_account_id = account.id
      WHERE entry.id = ${params.id}::uuid ${params.permission === "admin" ? sql`FOR SHARE OF account` : sql``}`;
    const refusal = account ? grantRefusal(account, params.permission, params.object) : null;
    if (refusal) return refusal;
  }
  const result = await db`
    UPDATE auth.access
    SET permission = ${params.permission}::auth.permission_level
    WHERE id = ${params.id}::uuid
  `;

  if (result.count === 0) {
    return fail(err.notFound("Access entry"));
  }

  return ok();
};

// Leave half the ordinary request budget for authorization, the mutation and its response.
const ACCESS_DIRECTORY_LOCK_TIMEOUT_MS = (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2;

const ACCESS_DIRECTORY_TABLES = [
  "auth.groups",
  "auth.group_groups_v2",
  "auth.user_groups_v2",
  "auth.service_account_groups",
  "auth.ipa_user_effective_groups",
  "settings.entries",
] as const;

/** What the transaction did before it locks the directory, or does with it later. */
type DirectoryUse = {
  /**
   * The transaction already holds rows that a writer of the directory can need, such as the chats of an agent. Then it
   * never waits in the queue of a table: that writer would wait for the rows, and PostgreSQL would end one of the two.
   */
  holdsRows?: boolean;
  /** The transaction deletes an account for a person, see `directoryLockMode()`. */
  deletesAccount?: boolean;
};

type AccessDirectoryTable = (typeof ACCESS_DIRECTORY_TABLES)[number];
/**
 * Deleting an account also writes to the table of its groups, because the foreign key does. Two deletions that both held
 * SHARE there and then asked for more would wait for each other, whichever accounts they delete. So a deletion takes what
 * it needs here, together with the rest. A person's own rights never depend on this table.
 */
const directoryLockMode = (table: AccessDirectoryTable, deletesAccount: boolean) =>
  deletesAccount && table === "auth.service_account_groups" ? "ROW EXCLUSIVE" : "SHARE";

/** Acquire the whole authority set without retaining partial locks while waiting on a writer. */
const lockAccessDirectory = async (db: AccessDb, { holdsRows, deletesAccount = false }: DirectoryUse): Promise<void> => {
  const [settings] = await db<{ timeout: number; isolation: string }[]>`SELECT setting::int AS timeout,
    current_setting('transaction_isolation') AS isolation FROM pg_settings WHERE name = 'statement_timeout'`;
  if (!settings || settings.isolation !== "read committed") throw new Error("Access mutations require a READ COMMITTED transaction");
  const deadline = performance.now() + Math.min(settings.timeout || ACCESS_DIRECTORY_LOCK_TIMEOUT_MS, ACCESS_DIRECTORY_LOCK_TIMEOUT_MS);
  for (;;) {
    if (performance.now() >= deadline) throw new AccessMutationBusyError();
    let blockedTable: AccessDirectoryTable = ACCESS_DIRECTORY_TABLES[0];
    await db`SAVEPOINT access_mutation_directory`;
    try {
      for (const table of ACCESS_DIRECTORY_TABLES) {
        blockedTable = table;
        // Identifiers come exclusively from the platform's constant table list.
        await db.unsafe(`LOCK TABLE ${table} IN ${directoryLockMode(table, deletesAccount)} MODE NOWAIT`);
      }
      await db`RELEASE SAVEPOINT access_mutation_directory`;
      return;
    } catch (error) {
      // IPA sync/provider transitions touch these tables in different orders.
      // Release every partial lock before waiting, so that writer can finish.
      await db`ROLLBACK TO SAVEPOINT access_mutation_directory`;
      await db`RELEASE SAVEPOINT access_mutation_directory`;
      if (!(error && typeof error === "object" && "errno" in error && error.errno === "55P03")) throw error;
    }
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new AccessMutationBusyError();
    if (holdsRows) {
      await Bun.sleep(Math.min(remaining, 25));
      continue;
    }
    await db`SAVEPOINT access_mutation_directory_wait`;
    try {
      await db`SELECT set_config('statement_timeout', ${String(remaining)}, true)`;
      // SHARE conflicts with autovacuum/ANALYZE as well as directory writes.
      // Wait on this table alone, release it, then attempt the complete set.
      await db.unsafe(`LOCK TABLE ${blockedTable} IN ${directoryLockMode(blockedTable, deletesAccount)} MODE`);
    } catch (error) {
      if (error && typeof error === "object" && "errno" in error && error.errno === "57014") throw new AccessMutationBusyError();
      throw error;
    } finally {
      // This releases the wait lock and restores the caller's statement timeout.
      await db`ROLLBACK TO SAVEPOINT access_mutation_directory_wait`;
      await db`RELEASE SAVEPOINT access_mutation_directory_wait`;
    }
  }
};

/** Identity contention or an exhausted directory wait; retry the complete grant transaction. */
export class AccessMutationBusyError extends HTTPException {
  readonly code = "CONFLICT";
  readonly retryable = true;

  constructor() {
    const message = "Access permissions are being updated. Try again.";
    super(409, { message, res: Response.json({ code: "CONFLICT", message, retryable: true }, { status: 409 }) });
    this.name = "AccessMutationBusyError";
  }
}

/**
 * Retain the live account and directory authority for a normal grant mutation.
 * Call inside the write transaction BEFORE locking the target; then lock the
 * target with the same lock every grant/ownership mutation uses and recheck the
 * manager's effective permission on this connection. This helper grants nothing.
 * `subject: null` is reserved for trusted initialization/recovery, not requests.
 * Pass the recipient principal on create or accessId on update/delete so account
 * deletion cannot invert the account -> target lock order through an FK cascade.
 * Use READ COMMITTED. Wait for directory maintenance before taking identity locks, within half the
 * ordinary request budget (or the caller's shorter timeout). Identity row
 * contention still aborts immediately to avoid account-deletion cascade inversions.
 * A transaction that must lock its target first says so with `holdsRows`.
 */
export const lockAccessMutationAuthority = (params: AccessMutation & DirectoryUse, db: AccessDb): Promise<boolean> =>
  retainAuthority(params, db, { recipients: addableBy(params.subject) });

/** The same for a change of this service account itself, such as its name or its key. */
export const lockAccountChangeAuthority = (
  { subject, serviceAccountId }: { subject: AccessSubject; serviceAccountId: string },
  db: AccessDb,
): Promise<boolean> => retainAuthority({ subject, principal: { type: "service_account", serviceAccountId } }, db);

/** The same for a person who deletes this service account in the transaction. */
export const lockAccountDeletionAuthority = (
  { subject, serviceAccountId }: { subject: Extract<AccessSubject, { type: "user" }>; serviceAccountId: string },
  db: AccessDb,
): Promise<boolean> => retainAuthority({ subject, principal: { type: "service_account", serviceAccountId }, deletesAccount: true }, db);

type AccessMutation = { subject: AccessSubject | null; principal?: Principal; accessId?: string | SQLQuery };
const retainAuthority = async (
  params: AccessMutation & DirectoryUse,
  db: AccessDb,
  /** `recipients`: which accounts `principal` may name. */
  { recipients = sql`TRUE` }: { recipients?: SQLQuery } = {},
): Promise<boolean> => {
  try {
    await lockAccessDirectory(db, params);

    const { subject, principal, accessId } = params;
    const [entry] = accessId
      ? await db<
          { service_account_id: string | null; user_id: string | null }[]
        >`SELECT service_account_id, user_id FROM auth.access WHERE id = ${accessId}::uuid`
      : [];
    const subjectAccountId = subject?.type === "service_account" ? subject.serviceAccountId : subject?.delegatedByServiceAccountId;
    const recipientId = principal?.type === "service_account" ? principal.serviceAccountId : null;
    const kept = uniqueIds([subjectAccountId ?? "", recipientId ? "" : (entry?.service_account_id ?? "")]);
    const accounts =
      kept.length || recipientId
        ? await db<
            { id: string; status: string; owned_by_user_id: string | null; account_access: string }[]
          >`SELECT id, status, owned_by_user_id, account_access FROM auth.service_accounts account
          WHERE id = ANY(${toPgUuidArray(kept)}::uuid[]) OR (id = ${recipientId}::uuid AND ${recipients}) ORDER BY id FOR SHARE NOWAIT`
        : [];
    if (subjectAccountId && !accounts.some((account) => account.id === subjectAccountId && account.status === "active")) return false;
    const userIds = uniqueIds([
      subject?.type === "user" ? subject.userId : "",
      principal?.type === "user" ? principal.userId : (entry?.user_id ?? ""),
      ...accounts.flatMap((account) => (account.owned_by_user_id ? [account.owned_by_user_id] : [])),
    ]);
    const people = userIds.length
      ? await db<
          { id: string; active: boolean; locked: boolean }[]
        >`SELECT id, (account_expires IS NULL OR account_expires > statement_timestamp()) AS active, status IS DISTINCT FROM 'active' AS locked
          FROM auth.users WHERE id = ANY(${toPgUuidArray(userIds)}::uuid[]) ORDER BY id FOR SHARE NOWAIT`
      : [];
    if (subject?.type === "user" && !people.some((person) => person.id === subject.userId && person.active)) return false;
    // An account of a person with rights of its own changes nothing any more once that person is locked or expired.
    const subjectOwner = accounts.find((account) => account.id === subjectAccountId && account.account_access === "own")?.owned_by_user_id;
    if (subjectOwner && !people.some((person) => person.id === subjectOwner && person.active && !person.locked)) return false;
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "errno" in error && error.errno === "55P03") throw new AccessMutationBusyError();
    throw error;
  }
};

/**
 * Refuse a grant change that would leave a resource without a manager.
 *
 * Pass the resource's entries before and after the change, read in the
 * transaction that writes it after locking the resource, so concurrent changes
 * see each other. A manager is an `admin` entry for a user, a group, all
 * signed-in people, or an account of the organization that was created by hand;
 * service-account entries need their `serviceAccountFacts` or their
 * `serviceAccountOwner`. Only a change from at least one
 * manager to none fails, with status 409 and code `LAST_MANAGER`. An app whose
 * own precedence lets another entry shadow `admin` drops the shadowed entries
 * from both lists first. An app whose permission editor names `admin`
 * differently passes that localized name as `level`, so the message uses the
 * word the person sees; it defaults to the editor's “Manage”.
 */
export const ensureManagerRemains = (params: {
  before: readonly ManagerCandidate[];
  after: readonly ManagerCandidate[];
  locale?: string | null;
  level?: string;
}): Result<void> => {
  if (!removesLastManager(params.before, params.after)) return ok();
  const { t } = accessMessages.resolve(params.locale ? [params.locale] : []);
  return fail({ code: "LAST_MANAGER", message: t.lastManager({ level: params.level ?? t.manage }), status: 409 });
};

type EffectiveGroupParams = { userId: string | null; serviceAccountId?: never } | { serviceAccountId: string | null; userId?: never };

/** Resolve authoritative memberships; machine recipients inherit local groups only. */
export const getEffectiveGroups = async (params: EffectiveGroupParams, db: AccessDb = sql): Promise<EffectiveGroup[]> => {
  const groupIds = params.userId
    ? recursiveGroupIdsSubquery(params.userId)
    : params.serviceAccountId
      ? recursiveServiceAccountGroupIdsSubquery(params.serviceAccountId)
      : null;
  if (!groupIds) return [];
  const rows = await db<{ id: string; name: string }[]>`
    SELECT g.id, g.name
    FROM auth.groups g
    WHERE g.id IN (${groupIds})
    ORDER BY g.name
  `;
  return rows;
};

export const getEffectiveGroupIds = async (params: EffectiveGroupParams, db: AccessDb = sql): Promise<string[]> =>
  (await getEffectiveGroups(params, db)).map((group) => group.id);

/**
 * Delete an access entry.
 */
export const deleteAccess = async (params: { id: string }, db: AccessDb = sql): Promise<Result<void>> => {
  const result = await db`
    DELETE FROM auth.access
    WHERE id = ${params.id}::uuid
  `;

  if (result.count === 0) {
    return fail(err.notFound("Access entry"));
  }

  return ok();
};

// ==========================
// Resource Access Helpers
// ==========================

/**
 * Generic interface for resource access junction tables.
 * Each app implements this to connect their resources to auth.access.
 */
export type ResourceAccessAdapter<TResourceId = string> = {
  /**
   * Whether any resource in this adapter has an effective read/write/admin right.
   * Use an existence query, never enumerate resources. Preserve domain eligibility,
   * principal semantics, resource binding and credential ceilings. Use db and signal. With
   * `buildAccessPrincipalCondition()` pass the level of the entry as `columns.permission`, because with `null` the key of a
   * public object cannot enter. A query that needs more than `read` takes the level from `buildAccessPrincipalPermission()`.
   * The key of another app's object can ask too: its binding counts only when `appId` is this app.
   * Optional for existing adapters; required when selected by appAccess.resources().
   */
  hasAnyRight?: (subject: AccessSubject, context: { authority: RequestAuthority; db: AccessDb; signal: AbortSignal }) => Promise<boolean>;
  /** Get all access entries for a resource */
  list: (resourceId: TResourceId) => Promise<AccessEntry[]>;
  /** Add an access entry to a resource */
  add: (resourceId: TResourceId, accessId: string) => Promise<Result<void>>;
  /** Remove an access entry from a resource */
  remove: (resourceId: TResourceId, accessId: string) => Promise<Result<void>>;
  /** Count access entries for a resource */
  count: (resourceId: TResourceId) => Promise<number>;
};

type PrincipalTierParams = {
  userId: string | SQLQuery | null;
  serviceAccountId: string | SQLQuery | null;
  authenticated: boolean | SQLQuery;
  columns: AccessPrincipalColumns;
};

/**
 * Code, an account of an object, and an account of a person with rights of its own may only read what is public. The
 * account that an app keeps for itself (`cloud.app`) and those of the organization get the level of the public entry. Read
 * from the stored account, never from a caller-provided fact or optional opt-in flag.
 */
const onlyReadsPublic = (serviceAccountId: string | SQLQuery) => sql`EXISTS (
    SELECT 1 FROM auth.service_accounts public_reader
    WHERE public_reader.id = ${serviceAccountId}::uuid AND (
      (public_reader.managed_by_app = 'core' AND public_reader.managed_for_type = 'core.code')
      OR public_reader.owned_by_type <> 'cloud.app'
      OR (public_reader.owned_by_user_id IS NOT NULL AND public_reader.account_access = 'own')
    )
  )`;

const isPublicEntry = (columns: AccessPrincipalColumns) => sql`(
      ${columns.userId} IS NULL
      AND ${columns.groupId} IS NULL
      AND ${columns.serviceAccountId} IS NULL
      AND ${columns.authenticatedOnly} = false
    )`;

/**
 * The entry is the direct grant of this service account and counts now. This is the one place that decides it, for one
 * object, for many, in lists, for the entrance to an app and for AI models. No entry counts for the account with which an
 * app itself signs in. For a query over accounts, such as everyone who can be assigned, where `serviceAccountId` is a
 * column. Never compare the two columns yourself: a grant can be at rest. For the subject of a request use `buildAccessPrincipalCondition()`.
 */
export const buildAccessServiceAccountCondition = (params: {
  serviceAccountId: string | SQLQuery;
  columns: Pick<AccessPrincipalColumns, "serviceAccountId" | "basisId" | "basisInherited" | "resourceAccessIds">;
}): SQLQuery =>
  sql`(${params.columns.serviceAccountId} = ${params.serviceAccountId}::uuid AND ${basisCountsSql({
    ...params.columns,
    serviceAccountId: sql`${params.serviceAccountId}::uuid`,
  })})`;

const principalTierConditions = (params: PrincipalTierParams): AccessPrincipalTierConditions => {
  const { userId, serviceAccountId, authenticated, columns } = params;
  // A known user or anonymous subject does not need machine-membership tables.
  // A batch passes SQL expressions for the types of subjects that it has.
  const userGroups = userId === null ? sql`FALSE` : sql`${columns.groupId} IN (${recursiveGroupIdsSubquery(userId)})`;
  // Holds only accounts of the organization, so the group of any other account gives it nothing.
  const serviceAccountGroups =
    serviceAccountId === null ? sql`FALSE` : sql`${columns.groupId} IN (${recursiveServiceAccountGroupIdsSubquery(serviceAccountId)})`;
  return {
    serviceAccount: serviceAccountId === null ? sql`FALSE` : buildAccessServiceAccountCondition({ serviceAccountId, columns }),
    user: sql`${columns.userId} = ${userId}::uuid`,
    group: sql`(${userGroups} OR ${serviceAccountGroups})`,
    authenticated: sql`${authenticated} AND ${columns.authenticatedOnly} = true`,
    public:
      columns.permission || serviceAccountId === null
        ? isPublicEntry(columns)
        : sql`${isPublicEntry(columns)} AND NOT ${onlyReadsPublic(serviceAccountId)}`,
  };
};

const principalPermission = (
  params: Pick<PrincipalTierParams, "serviceAccountId"> & { columns: AccessPrincipalColumns & { permission: SQLQuery } },
) => {
  const { serviceAccountId, columns } = params;
  if (serviceAccountId === null) return columns.permission;
  return sql`(CASE WHEN ${columns.permission} > 'read'::auth.permission_level AND ${isPublicEntry(columns)} AND ${onlyReadsPublic(serviceAccountId)}
    THEN 'read'::auth.permission_level ELSE ${columns.permission} END)`;
};

/**
 * Build canonical principal predicates for one auth.access row, separated by
 * precedence tier.
 *
 * Apps provide column fragments because access rows are commonly joined under
 * different aliases. The subject is authoritative: group membership is always
 * resolved recursively from its user or service-account id and never accepted from a caller.
 * Resource binding, credential scopes, and permission precedence remain the
 * responsibility of the app using the predicate. An entry for an account of a
 * person with rights of its own counts only while its basis does, which
 * `columns.basisId` names. Pass the level of the entry as `columns.permission`
 * to let Code, an account of an object, and such an account of a person read
 * what is public, and read the level only through
 * `buildAccessPrincipalPermission()`. With `null` they get nothing public.
 */
export const buildAccessPrincipalTierConditions = (params: {
  subject: AccessSubject | AccessPersonColumn | null;
  columns: AccessPrincipalColumns;
}): AccessPrincipalTierConditions =>
  principalTierConditions({
    userId: params.subject?.type === "user" ? params.subject.userId : null,
    serviceAccountId: params.subject?.type === "service_account" ? params.subject.serviceAccountId : null,
    authenticated: params.subject?.type === "user",
    columns: params.columns,
  });

/**
 * The level that a matching entry gives the subject, as an `auth.permission_level`. It is the level of the entry, except
 * that Code, an account of an object, and an account of a person with rights of its own only read what is public. Use it
 * wherever a query with `columns.permission` in its predicate returns, compares, or sorts by a level.
 */
export const buildAccessPrincipalPermission = (params: {
  subject: AccessSubject | AccessPersonColumn | null;
  columns: AccessPrincipalColumns & { permission: SQLQuery };
}): SQLQuery =>
  principalPermission({
    serviceAccountId: params.subject?.type === "service_account" ? params.subject.serviceAccountId : null,
    columns: params.columns,
  });

const anyPrincipalTier = (tiers: AccessPrincipalTierConditions): SQLQuery =>
  sql`(${tiers.serviceAccount} OR ${tiers.user} OR ${tiers.group} OR ${tiers.authenticated} OR ${tiers.public})`;

/** Build one predicate that matches every principal tier for the subject. */
export const buildAccessPrincipalCondition = (params: {
  subject: AccessSubject | AccessPersonColumn | null;
  columns: AccessPrincipalColumns;
}): SQLQuery => {
  const tiers = buildAccessPrincipalTierConditions(params);
  return anyPrincipalTier(tiers);
};

/** The columns of an `auth.access` row called `a`. */
const accessRow = (resourceAccessIds: SQLQuery): AccessPrincipalColumns & { permission: SQLQuery } => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  resourceAccessIds,
  permission: sql`a.permission`,
});

/**
 * Whether the row `a` of `auth.access` is at rest: a grant to an account of a person with rights of its own whose basis
 * does not count now, or one to the account with which an app itself signs in. For a query that lists the entries of an
 * object, as the value of `AccessEntry.atRest`. An app whose objects inherit entries passes `resourceAccessIds` as in
 * {@link AccessPrincipalColumns}.
 */
export const accessAtRest = (resource: Pick<AccessBasisColumns, "resourceAccessIds"> = {}): SQLQuery =>
  sql`${basisCountsSql({
    basisId: sql`a.basis_id`,
    basisInherited: sql`a.basis_inherited`,
    serviceAccountId: sql`a.service_account_id`,
    ...resource,
  })} IS NOT TRUE`;

/**
 * Get the effective permission level for an actor on a resource.
 * Returns the highest permission from:
 * - Direct user or service-account access
 * - Direct and nested group memberships for users and active accounts of the organization
 * - Authenticated access for people, including guests
 * - Public access for every subject, including anonymous callers
 * Code, an account of an object, and an account of a person with rights of its own have direct entries only, and they only
 * read what is public, also when the public entry allows more. The entry of such a person's account counts only while its
 * basis does. The account with which an app itself signs in has no entries that count, only what is public.
 *
 * Pass the transaction that locked the resource as `db` to authorize a change
 * against the grants it writes.
 */
export const getEffectivePermission = async (
  params: {
    accessIds: string[];
    subject?: AccessSubject | null;
    /** @deprecated Pass subject instead. */
    userId?: string | null;
    /** @deprecated Membership is resolved from userId and this value is intentionally ignored. */
    userGroups?: string[];
    /** @deprecated Pass subject instead. */
    serviceAccountId?: string | null;
  },
  db: AccessDb = sql,
): Promise<PermissionLevel> => {
  const accessIds = params.accessIds ?? [];
  const subject =
    "subject" in params
      ? (params.subject ?? null)
      : params.userId
        ? { type: "user" as const, userId: params.userId }
        : params.serviceAccountId
          ? { type: "service_account" as const, serviceAccountId: params.serviceAccountId }
          : null;
  const legacyServiceAccountId = !("subject" in params) && !params.userId ? (params.serviceAccountId ?? null) : null;

  if (accessIds.length === 0) return "none";

  // Legacy callers did not provide resource binding or scope context. Keep
  // their service-account lookup direct-only so the shared principal
  // semantics require an explicit AccessSubject migration.
  const columns = accessRow(accessIdArray(accessIds));
  const principalMatch = legacyServiceAccountId
    ? buildAccessPrincipalTierConditions({ subject, columns }).serviceAccount
    : buildAccessPrincipalCondition({ subject, columns });
  // `none` is the lowest and `admin` the highest value of the type.
  const rows = await db<{ permission: PermissionLevel }[]>`
    SELECT ${buildAccessPrincipalPermission({ subject, columns })} AS permission
    FROM auth.access a
    WHERE a.id = ANY(${toPgUuidArray(accessIds)}::uuid[])
      AND ${principalMatch}
    ORDER BY 1 DESC
    LIMIT 1
  `;

  return rows[0]?.permission ?? "none";
};

/**
 * The permission a subject holds as a member: through its own, group, or authenticated grants, never through public
 * access. Anyone with the link reads a public resource, so public access alone never shows who else has access.
 * Pass the result to decide who may read a resource's `AccessMember` list.
 */
export const getMemberPermission = async (
  params: { accessIds: string[]; subject: AccessSubject | null },
  db: AccessDb = sql,
): Promise<PermissionLevel> => {
  if (params.accessIds.length === 0 || !params.subject) return "none";
  const tiers = buildAccessPrincipalTierConditions({ subject: params.subject, columns: accessRow(accessIdArray(params.accessIds)) });
  const rows = await db<{ permission: PermissionLevel }[]>`
    SELECT a.permission
    FROM auth.access a
    WHERE a.id = ANY(${toPgUuidArray(params.accessIds)}::uuid[])
      AND (${tiers.serviceAccount} OR ${tiers.user} OR ${tiers.group} OR ${tiers.authenticated})
    ORDER BY
      CASE permission
        WHEN 'admin' THEN 4
        WHEN 'write' THEN 3
        WHEN 'read' THEN 2
        WHEN 'none' THEN 1
      END DESC
    LIMIT 1
  `;
  return rows[0]?.permission ?? "none";
};

/** A Postgres UUID[] literal that keeps `null` entries in place. */
const uuidArrayWithNulls = (values: readonly (string | null)[]): string => `{${values.map((value) => value ?? "NULL").join(",")}}`;

/**
 * Effective permissions for shared or independent subject/resource pairs, with one query.
 * Each position uses `getEffectivePermission()`'s direct, nested-group, authenticated
 * and public rules, raised by an optional entry-established minimum.
 * Use it where one decision is needed for many readers, such as a live
 * channel's `authorize`. Pass the caller's database or transaction as the second
 * argument to read its current grants and memberships; results are never cached.
 */
export const getEffectivePermissions = async (
  params:
    | {
        /** Grant IDs, or a subquery selecting one uuid column from the resource's junction table. */
        accessIds: readonly string[] | SQLQuery;
        subjects: readonly AccessSubject[];
      }
    | {
        /** One independent subject/resource decision per position, evaluated in one statement. */
        resources: readonly {
          accessIds: readonly string[] | SQLQuery;
          subject: AccessSubject | null;
          /** A minimum already established by the entry, combined with grants in this statement. */
          atLeast?: PermissionLevel;
        }[];
      },
  db: AccessDb = sql,
): Promise<PermissionLevel[]> => {
  const resources = "resources" in params ? params.resources : params.subjects.map((subject) => ({ accessIds: params.accessIds, subject }));
  if (resources.length === 0) return [];
  if (resources.every((resource) => Array.isArray(resource.accessIds) && resource.accessIds.length === 0 && !("atLeast" in resource)))
    return resources.map(() => "none");
  const requests =
    "resources" in params
      ? params.resources
          .map(
            ({ subject, accessIds, atLeast }, position) => sql`SELECT ${position + 1}::int AS position,
      ${subject?.type === "user" ? subject.userId : null}::uuid AS user_id,
      ${subject?.type === "service_account" ? subject.serviceAccountId : null}::uuid AS service_account_id,
      ${accessIdArray(accessIds)} AS access_ids, ${atLeast ?? "none"}::auth.permission_level AS at_least`,
          )
          .reduce((all, row) => sql`${all} UNION ALL ${row}`)
      : sql`SELECT position, user_id, service_account_id, ${accessIdArray(params.accessIds)} AS access_ids, 'none'::auth.permission_level AS at_least
      FROM unnest(${uuidArrayWithNulls(params.subjects.map((subject) => (subject.type === "user" ? subject.userId : null)))}::uuid[],
        ${uuidArrayWithNulls(params.subjects.map((subject) => (subject.type === "service_account" ? subject.serviceAccountId : null)))}::uuid[])
      WITH ORDINALITY AS subjects(user_id, service_account_id, position)`;
  // PostgreSQL plans every branch for every request, so a batch of people leaves out what only accounts need, and the
  // other way round.
  const asks = (type: AccessSubject["type"]) => resources.some(({ subject }) => subject?.type === type);
  const reader = {
    userId: asks("user") ? sql`s.user_id` : null,
    serviceAccountId: asks("service_account") ? sql`s.service_account_id` : null,
    authenticated: sql`s.user_id IS NOT NULL`,
    columns: accessRow(sql`s.access_ids`),
  };
  const rows = await db<{ position: number; permission: PermissionLevel | null }[]>`
    SELECT s.position::int AS position, GREATEST(s.at_least, COALESCE((
      SELECT ${principalPermission(reader)}
      FROM auth.access a
      WHERE a.id = ANY(s.access_ids)
        AND ${anyPrincipalTier(principalTierConditions(reader))}
      ORDER BY 1 DESC
      LIMIT 1
    ), 'none'::auth.permission_level)) AS permission
    FROM (${requests}) s
  `;
  const permissions = resources.map((): PermissionLevel => "none");
  for (const row of rows) permissions[row.position - 1] = row.permission ?? "none";
  return permissions;
};

/** Bounded background recipient projection, including all-signed-in grants.
 * Unlike a share/member picker, this enumerates actual people who currently hold the requested right.
 * Apps with precedence/deny rules must narrow these candidates with their own permission resolver.
 */
export async function listAccessRecipientUserIds(
  params: {
    accessIds: readonly string[];
    afterId?: string;
    userId?: string;
    limit: number;
    minimumPermission?: "write" | "admin";
  },
  db: AccessDb = sql,
): Promise<string[]> {
  if (!params.accessIds.length) return [];
  const rows = await db<{ id: string }[]>`WITH RECURSIVE memberships(user_id,group_id) AS (
    SELECT user_id,group_id FROM auth.user_groups_v2
    UNION
    SELECT m.user_id,g.parent_group_id FROM memberships m JOIN auth.group_groups_v2 g ON g.child_group_id=m.group_id
  ) SELECT u.id FROM auth.users u WHERE u.profile='user'
    AND u.id>${params.afterId ?? "00000000-0000-0000-0000-000000000000"}::uuid
    AND (${params.userId ?? null}::uuid IS NULL OR u.id=${params.userId ?? null}::uuid)
    AND EXISTS(SELECT 1 FROM auth.access a WHERE a.id=ANY(${toPgUuidArray([...params.accessIds])}::uuid[])
      AND (a.permission='admin' OR (${params.minimumPermission === "write"} AND a.permission='write'))
      AND (a.user_id=u.id OR a.authenticated_only OR a.group_id IN (SELECT group_id FROM memberships WHERE user_id=u.id)))
    ORDER BY u.id LIMIT ${Math.min(50, Math.max(1, params.limit))}`;
  return rows.map((row) => row.id);
}

/**
 * Lists concrete users reachable from auth.access entries.
 *
 * Apps stay responsible for collecting the relevant access entry IDs from their
 * own junction tables. This helper expands direct user grants and recursive
 * group grants only. It intentionally does not expand public or
 * authenticated-only grants into "all users", because those scopes are not
 * bounded, predictable assignee/member lists.
 */
export const listUsersWithAccess = async (params: {
  accessIds: string[];
  search?: string;
  userIds?: string[];
  excludeUserIds?: string[];
  minimumPermission?: Exclude<PermissionLevel, "none">;
  /** Stable ID pagination for complete background recipient expansion. */
  afterId?: string;
  /** Apply the owning application's account-profile policy before pagination. */
  profile?: "user" | "guest";
  limit?: number;
  db?: AccessDb;
}): Promise<AccessUser[]> => {
  const accessIds = uniqueIds(params.accessIds);
  if (accessIds.length === 0) return [];

  const requestedUserIds = uniqueIds(params.userIds);
  const excludeUserIds = uniqueIds(params.excludeUserIds);
  const query = params.search?.trim().toLowerCase();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const minimumRank = PERMISSION_RANK[params.minimumPermission ?? "read"];
  const defaultLimit = requestedUserIds.length > 0 ? requestedUserIds.length : 20;
  const limit = Math.min(Math.max(params.limit ?? defaultLimit, 1), 500);
  const db = params.db ?? sql;
  const userFilter = requestedUserIds.length > 0 ? db`AND id = ANY(${toPgUuidArray(requestedUserIds)}::uuid[])` : db``;

  const rows = await db<DbAccessUser[]>`
    WITH RECURSIVE
      root_groups(root_group_id, root_group_name, group_id, permission, permission_rank) AS (
        SELECT
          a.group_id,
          COALESCE(NULLIF(g.name, ''), g.cn),
          a.group_id,
          a.permission,
          CASE a.permission
            WHEN 'admin' THEN 4
            WHEN 'write' THEN 3
            WHEN 'read' THEN 2
            ELSE 1
          END
        FROM auth.access a
        JOIN auth.groups g ON g.id = a.group_id
        WHERE a.id = ANY(${toPgUuidArray(accessIds)}::uuid[])
          AND a.group_id IS NOT NULL
          AND CASE a.permission
            WHEN 'admin' THEN 4
            WHEN 'write' THEN 3
            WHEN 'read' THEN 2
            ELSE 1
          END >= ${minimumRank}

        UNION

        SELECT
          rg.root_group_id,
          rg.root_group_name,
          gg.child_group_id,
          rg.permission,
          rg.permission_rank
        FROM auth.group_groups_v2 gg
        JOIN root_groups rg ON rg.group_id = gg.parent_group_id
      ),
      candidate_users AS (
        SELECT
          u.id,
          u.uid,
          COALESCE(NULLIF(u.display_name, ''), u.uid, u.id::text) AS display_name,
          u.avatar_hash,
          TRUE AS direct,
          NULL::uuid AS source_group_id,
          NULL::text AS source_group_name,
          a.permission,
          CASE a.permission
            WHEN 'admin' THEN 4
            WHEN 'write' THEN 3
            WHEN 'read' THEN 2
            ELSE 1
          END AS permission_rank
        FROM auth.access a
        JOIN auth.users u ON u.id = a.user_id
        WHERE a.id = ANY(${toPgUuidArray(accessIds)}::uuid[])
          AND a.user_id IS NOT NULL
          AND CASE a.permission
            WHEN 'admin' THEN 4
            WHEN 'write' THEN 3
            WHEN 'read' THEN 2
            ELSE 1
          END >= ${minimumRank}

        UNION ALL

        SELECT
          u.id,
          u.uid,
          COALESCE(NULLIF(u.display_name, ''), u.uid, u.id::text) AS display_name,
          u.avatar_hash,
          FALSE AS direct,
          rg.root_group_id AS source_group_id,
          rg.root_group_name AS source_group_name,
          rg.permission,
          rg.permission_rank
        FROM root_groups rg
        JOIN auth.user_groups_v2 ug ON ug.group_id = rg.group_id
        JOIN auth.users u ON u.id = ug.user_id
      ),
      access_users AS (
        SELECT
          id,
          uid,
          display_name,
          avatar_hash,
          CASE MAX(permission_rank)
            WHEN 4 THEN 'admin'
            WHEN 3 THEN 'write'
            ELSE 'read'
          END AS permission,
          BOOL_OR(direct) AS direct,
          (
            ARRAY_AGG(source_group_id ORDER BY permission_rank DESC, source_group_name, source_group_id)
            FILTER (WHERE NOT direct AND source_group_id IS NOT NULL)
          )[1] AS source_group_id,
          (
            ARRAY_AGG(source_group_name ORDER BY permission_rank DESC, source_group_name, source_group_id)
            FILTER (WHERE NOT direct AND source_group_name IS NOT NULL)
          )[1] AS source_group_name,
          COALESCE(
            STRING_AGG(DISTINCT source_group_name, ' ' ORDER BY source_group_name)
            FILTER (WHERE NOT direct AND source_group_name IS NOT NULL),
            ''
          ) AS group_names
        FROM candidate_users
        GROUP BY id, uid, display_name, avatar_hash
      )
    SELECT id, uid, display_name, avatar_hash, permission, direct, source_group_id, source_group_name
    FROM access_users
    WHERE id <> ALL(${toPgUuidArray(excludeUserIds)}::uuid[])
      AND (${params.profile ?? null}::text IS NULL OR EXISTS (
        SELECT 1 FROM auth.users u WHERE u.id=access_users.id AND u.profile=${params.profile ?? null}
      ))
      AND (${params.afterId ?? null}::uuid IS NULL OR id > ${params.afterId ?? null}::uuid)
      AND (direct OR (source_group_id IS NOT NULL AND source_group_name IS NOT NULL))
      ${userFilter}
      AND (
        ${pattern}::text IS NULL
        OR LOWER(display_name) LIKE ${pattern} ESCAPE '\\'
        OR LOWER(uid) LIKE ${pattern} ESCAPE '\\'
        OR LOWER(group_names) LIKE ${pattern} ESCAPE '\\'
      )
    -- A limit must never hide an exact login-name match.
    ORDER BY
      CASE WHEN ${params.afterId !== undefined} THEN id ELSE NULL END,
      CASE WHEN LOWER(uid) = ${query || null}::text THEN 0 ELSE 1 END,
      CASE WHEN LOWER(display_name) = ${query || null}::text THEN 0 ELSE 1 END,
      LOWER(display_name), id
    LIMIT ${limit}
  `;

  return rows.map((row) => ({
    id: row.id,
    uid: row.uid,
    displayName: row.display_name,
    avatarHash: row.avatar_hash,
    permission: row.permission,
    source: row.direct
      ? { type: "direct" }
      : {
          type: "group",
          groupId: row.source_group_id as string,
          groupName: row.source_group_name as string,
        },
  }));
};
