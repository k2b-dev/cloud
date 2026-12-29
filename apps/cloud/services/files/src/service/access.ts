import { sql } from "@k2b/cloud";
import { isModelsOnlyApiKey, type ServiceAccountKind } from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  AccessMutationBusyError,
  type AccessSubject,
  buildAccessPrincipalTierConditions,
  createAccess,
  credentialScopeCeiling,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  isManagerEntry,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import { isUniqueViolation } from "@k2b/cloud/services";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { StorageIcon, StoragePrincipal } from "../contracts";
import {
  canonicalId,
  FILES_APP_ID,
  isAdministrator,
  requireEntries,
  requireStillAllowed,
  requireStorage,
  type StorageCaller,
  type StorageLevel,
  storageNotFound,
  type TreeEntry,
} from "../permissions";
import { recordActivity } from "./activity";
import { filesLive, publishStorageChange } from "./live";
import { refuse } from "./messages";
import { transaction, useIndexes } from "./transaction";

type Db = typeof sql;

export type LockedStorage = {
  id: string;
  personal: boolean;
  name: string | null;
  icon: StorageIcon;
  owner_id: string | null;
  owner_name: string | null;
  owner_uid: string | null;
  created_at: Date;
  deleted_at: Date | null;
};

/** An entry of the access list with the name its account or group has now. */
export type StorageEntry = {
  id: string;
  principal: Principal;
  name: string;
  permission: PermissionLevel;
  createdAt: string;
  serviceAccountKind?: ServiceAccountKind;
  /** Whether somebody can manage the storage through this entry now. The one answer wherever a manager counts. */
  canManage: boolean;
};

export const personalStorageRefused = (locale: string) => refuse(locale, "PERSONAL_STORAGE");
export const deletedStorageRefused = (locale: string) => refuse(locale, "STORAGE_DELETED");

/**
 * The entries of `auth.access entry` that count for the caller: their own, those of their groups, and nested groups.
 * That table holds the entries of every application, so the groups are an array: with a subquery inside the OR, Postgres
 * reads the whole table instead of its indexes. Entries for everyone are left out, because no storage has any.
 */
export const callerEntries = (subject: AccessSubject) => {
  const tiers = buildAccessPrincipalTierConditions({
    subject,
    columns: {
      userId: sql`entry.user_id`,
      groupId: sql`team.id`,
      serviceAccountId: sql`entry.service_account_id`,
      authenticatedOnly: sql`entry.authenticated_only`,
    },
  });
  return sql`(${subject.type === "user" ? tiers.user : tiers.serviceAccount}
    OR entry.group_id = ANY(ARRAY(SELECT team.id FROM auth.groups team WHERE ${tiers.group}))) AND entry.permission <> 'none'`;
};

/** The group of `auth.access entry` with every group nested in it. */
const grantedGroups = () => sql`WITH RECURSIVE granted_groups AS (
  SELECT root.id, root.provider FROM auth.groups root WHERE root.id = entry.group_id
  UNION
  SELECT child.id, child.provider
  FROM granted_groups parent
  JOIN auth.group_groups_v2 nested ON nested.parent_group_id = parent.id
  JOIN auth.groups child ON child.id = nested.child_group_id AND child.provider = parent.provider
)`;

/** Whether somebody who is neither locked nor expired has `auth.access entry`, directly or through a group. */
const personCanAct = () => sql`(
  EXISTS (
    SELECT 1 FROM auth.users person
    WHERE person.id = entry.user_id AND person.status = 'active'
      AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
  )
  OR EXISTS (
    ${grantedGroups()}
    SELECT 1 FROM granted_groups
    JOIN auth.user_groups_v2 membership ON membership.group_id = granted_groups.id
    JOIN auth.users person ON person.id = membership.user_id
    WHERE person.status = 'active' AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
  )
)`;

/** One way in which a service account can sign in now, and what it is allowed then. */
type SignIn = { credentialKind: "api_key" | "oauth"; accountKind: ServiceAccountKind; scopes: string[] };

/**
 * Every way in which a service account that has `auth.access entry` can sign in now: with a key that is neither revoked
 * nor expired, or as an OAuth client with a secret of its own. OAuth is an application of its own, and its tables are
 * missing where it was never installed.
 */
const machineSignIns = (oauth: boolean) => sql`(
  ${grantedGroups()}
  SELECT jsonb_agg(DISTINCT jsonb_build_object('credentialKind', way.kind, 'accountKind', machine.kind, 'scopes', to_jsonb(way.scopes)))
  FROM auth.service_accounts machine
  CROSS JOIN LATERAL (
    SELECT 'api_key' AS kind, credential.scopes FROM auth.service_account_credentials credential
    WHERE credential.service_account_id = machine.id AND credential.kind = 'api_token' AND credential.status = 'active'
      AND (credential.expires_at IS NULL OR credential.expires_at > statement_timestamp())
    ${
      oauth
        ? sql`UNION ALL
          SELECT 'oauth', client.scopes FROM oauth.clients client
          WHERE client.service_account_id = machine.id AND NOT client.is_public AND client.client_secret_hash IS NOT NULL`
        : sql``
    }
  ) way
  WHERE machine.status = 'active' AND machine.kind IN ('standalone', 'agent') AND machine.id = ANY(ARRAY(
    SELECT entry.service_account_id
    UNION ALL
    SELECT membership.service_account_id FROM granted_groups
    JOIN auth.service_account_groups membership ON membership.group_id = granted_groups.id
    WHERE granted_groups.provider = 'local'))
)`;

/**
 * Whether this sign-in can manage a storage. The rule is the one that Cloud asks for every request: a key may have its
 * scopes for one application only, and those of an OAuth client count by their exact name.
 */
const signInManages = (way: SignIn) =>
  !isModelsOnlyApiKey(way) && credentialScopeCeiling(way, way.credentialKind === "oauth" ? null : FILES_APP_ID) === "admin";

let oauthInstalled = false;
/** Whether the tables of OAuth are there. They never go away again, so only a "no" is asked anew. */
const hasOAuth = async (db: Db): Promise<boolean> => {
  if (!oauthInstalled) {
    const [row] = await db<{ installed: boolean }[]>`SELECT to_regclass('oauth.clients') IS NOT NULL AS installed`;
    oauthInstalled = row?.installed === true;
  }
  return oauthInstalled;
};

type EntryRow = {
  id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  name: string | null;
  kind: ServiceAccountKind | null;
  person_can_act: boolean;
  sign_ins: SignIn[] | null;
};

const principalOf = (row: EntryRow): Principal =>
  row.user_id
    ? { type: "user", userId: row.user_id }
    : row.group_id
      ? { type: "group", groupId: row.group_id }
      : row.service_account_id
        ? { type: "service_account", serviceAccountId: row.service_account_id }
        : { type: row.authenticated_only ? "authenticated" : "public" };

/** The access lists of some storages, oldest entry first, in one statement. */
export const readEntries = async (storageIds: readonly string[], db: Db = sql): Promise<Map<string, StorageEntry[]>> => {
  const lists = new Map<string, StorageEntry[]>(storageIds.map((id) => [id, []]));
  if (storageIds.length === 0) return lists;
  const oauth = await hasOAuth(db);
  const rows = await db<(EntryRow & { storage_id: string })[]>`
    SELECT link.storage_id, entry.id, entry.user_id, entry.group_id, entry.service_account_id, entry.authenticated_only,
      entry.permission, entry.created_at, account.kind, entry.permission = 'admin' AND ${personCanAct()} AS person_can_act,
      CASE WHEN entry.permission = 'admin' THEN ${machineSignIns(oauth)} END AS sign_ins,
      COALESCE(NULLIF(person.display_name, ''), person.uid, team.label, team.name, account.name) AS name
    FROM files.storage_access link
    JOIN auth.access entry ON entry.id = link.access_id
    LEFT JOIN auth.users person ON person.id = entry.user_id
    LEFT JOIN auth.groups team ON team.id = entry.group_id
    LEFT JOIN auth.service_accounts account ON account.id = entry.service_account_id
    WHERE link.storage_id = ANY(${`{${storageIds.join(",")}}`}::uuid[])
    ORDER BY entry.created_at, entry.id`;
  for (const row of rows) {
    const principal = principalOf(row);
    const entry = {
      id: row.id,
      principal,
      name: row.name ?? principal.type,
      permission: row.permission,
      createdAt: row.created_at.toISOString(),
      ...(row.kind ? { serviceAccountKind: row.kind } : {}),
    };
    lists
      .get(row.storage_id)
      ?.push({ ...entry, canManage: isManagerEntry(entry) && (row.person_can_act || (row.sign_ins?.some(signInManages) ?? false)) });
  }
  return lists;
};

const entriesOf = async (storageId: string, db: Db) => (await readEntries([storageId], db)).get(storageId) ?? [];
export const described = ({ principal, name, permission }: Pick<StorageEntry, "principal" | "name" | "permission">) => ({
  principal,
  name,
  permission,
});

/** The entries that count as managers: nobody is left behind with entries that no one can use. */
const managersOf = (entries: readonly StorageEntry[]) => entries.filter((entry) => entry.canManage);

const samePrincipal = (left: Principal, right: Principal) => Bun.deepEquals(left, right);

const link = async (tx: Db, storageId: string, principal: Principal, permission: StorageLevel): Promise<Result<string>> => {
  const created = await createAccess({ principal, permission }, tx);
  if (!created.ok) return created;
  await tx`INSERT INTO files.storage_access (storage_id, access_id) VALUES (${storageId}::uuid, ${created.data.id}::uuid)`;
  return ok(created.data.id);
};

/** What the shared access list refuses, in the language of the request. `gone` says who is missing. */
const entryRefused = (locale: string, error: ServiceError, gone: "ACCESS_GONE" | "RECIPIENT_GONE"): Result<never> =>
  error.status === 404 ? refuse(locale, gone) : error.status === 400 ? refuse(locale, "CANNOT_MANAGE") : fail(error);

/** Adds an entry to a storage that this transaction created or locked. */
export const addEntry = async (
  tx: Db,
  locale: string,
  storageId: string,
  principal: Principal,
  permission: StorageLevel,
): Promise<Result<{ entries: StorageEntry[]; added: StorageEntry }>> => {
  const linked = await link(tx, storageId, principal, permission);
  if (!linked.ok) return entryRefused(locale, linked.error, "RECIPIENT_GONE");
  const entries = await entriesOf(storageId, tx);
  const added = entries.find((entry) => entry.id === linked.data);
  return added ? ok({ entries, added }) : fail(err.internal("The access entry was not stored"));
};

export type StorageGrant = { principal: Principal; permission: StorageLevel };

/** Holds the caller and everyone they share with until the transaction ends. It comes before every lock of a storage. */
export const holdAccounts = async (tx: Db, caller: StorageCaller, grants: readonly StorageGrant[]): Promise<boolean> => {
  const subject = caller.authority.accessSubject;
  if (!(await lockAccessMutationAuthority({ subject }, tx))) return false;
  for (const { principal } of grants) if (!(await lockAccessMutationAuthority({ subject, principal }, tx))) return false;
  return true;
};

/** The whole access list of a storage that this transaction has just created. */
export const addFirstEntries = async (
  tx: Db,
  caller: StorageCaller,
  storageId: string,
  grants: readonly StorageGrant[],
): Promise<Result<StorageEntry[]>> => {
  for (const [index, { principal, permission }] of grants.entries()) {
    if (grants.slice(0, index).some((other) => samePrincipal(other.principal, principal))) return refuse(caller.locale, "ACCESS_TWICE");
    const linked = await link(tx, storageId, principal, permission);
    if (!linked.ok) return entryRefused(caller.locale, linked.error, "ACCESS_GONE");
  }
  return ok(await entriesOf(storageId, tx));
};

/** Locks a storage for everything that changes it. Nothing about it changes until the transaction ends. */
export const lockStorage = async (tx: Db, id: string): Promise<LockedStorage | null> => {
  const [storage] = await tx<LockedStorage[]>`
    SELECT id, personal, name, icon, owner_id, owner_name, owner_uid, created_at, deleted_at
    FROM files.storages WHERE id = ${id}::uuid FOR UPDATE`;
  return storage ?? null;
};

/**
 * A transaction that changes who has access. Cloud lets go of it when groups or accounts are being changed at that
 * moment; nothing is stored then, and the same request works a little later.
 */
export const accessTransaction = async <T>(caller: StorageCaller, run: (tx: Db) => Promise<Result<T>>): Promise<Result<T>> => {
  try {
    return await transaction(run);
  } catch (error) {
    if (error instanceof AccessMutationBusyError) return refuse(caller.locale, "ACCESS_BUSY");
    throw error;
  }
};

/**
 * The one way a manager changes a storage. Strangers are refused first and lock nothing. The permission is read again
 * once the storage is locked, and so are the account and its credential, so that a manager who lost one of them while
 * waiting is refused too. My files refuses every change.
 */
export const changeStorage = async <T>(
  caller: StorageCaller,
  id: string,
  change: (tx: Db, storage: LockedStorage) => Promise<Result<T>>,
  /** For changes of the access list: retains the accounts and groups involved, which must happen before the storage lock. */
  retain?: { principal?: Principal; accessId?: string },
): Promise<Result<T>> => {
  const admitted = await requireStorage(caller, id, "admin");
  if (!admitted.ok) return admitted;
  return accessTransaction(caller, async (tx) => {
    if (retain && !(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject, ...retain }, tx)))
      return refuse(caller.locale, "ACCOUNT_ENDED");
    const storage = await lockStorage(tx, admitted.data.id);
    if (!storage) return storageNotFound(caller.locale);
    const current = await requireStorage(caller, storage.id, "admin", tx);
    if (!current.ok) return current;
    const still = await caller.stillAdmitted(tx);
    if (!still.ok) return still;
    if (storage.personal) return personalStorageRefused(caller.locale);
    const changed = await change(tx, storage);
    if (changed.ok) await publishStorageChange(tx, storage.id);
    return changed;
  }).finally(filesLive.wake);
};

const present = async (caller: StorageCaller, entries: readonly StorageEntry[]): Promise<AccessEntry[]> =>
  resolveDisplayNames(
    entries.map(({ name: _name, canManage: _canManage, ...entry }) => entry),
    { canManageTarget: true, locale: caller.locale },
  );

/** The access list as people read it, for a caller whose Manage was read just now. */
export const presentAccess = async (caller: StorageCaller, storageId: string): Promise<AccessEntry[]> =>
  present(caller, await entriesOf(storageId, sql));

/** Everyone the storage is shared with. Only its managers read it. */
export const listStorageAccess = async (caller: StorageCaller, id: string): Promise<Result<AccessEntry[]>> => {
  const admitted = await requireStorage(caller, id, "admin");
  if (!admitted.ok) return admitted;
  return ok(await presentAccess(caller, admitted.data.id));
};

export const grantStorageAccess = async (
  caller: StorageCaller,
  id: string,
  input: { principal: StoragePrincipal; permission: StorageLevel },
): Promise<Result<AccessEntry>> => {
  const granted = await changeStorage(
    caller,
    id,
    async (tx, storage) => {
      if (storage.deleted_at) return deletedStorageRefused(caller.locale);
      const before = await entriesOf(storage.id, tx);
      if (before.some((entry) => samePrincipal(entry.principal, input.principal))) return refuse(caller.locale, "ACCESS_EXISTS");
      const created = await addEntry(tx, caller.locale, storage.id, input.principal, input.permission);
      if (!created.ok) return created;
      await recordActivity(tx, caller.authority, [
        { storageId: storage.id, action: "access.granted", after: described(created.data.added) },
      ]);
      return ok(created.data.added);
    },
    { principal: input.principal },
  );
  if (!granted.ok) return granted;
  const [entry] = await present(caller, [granted.data]);
  return entry ? ok(entry) : fail(err.internal());
};

/** Changes the permission of one entry, or removes the entry. A manager leaves by removing their own. */
export const changeStorageAccess = async (
  caller: StorageCaller,
  id: string,
  requestedAccessId: string,
  permission: StorageLevel | null,
): Promise<Result<void>> => {
  const accessId = canonicalId(requestedAccessId);
  return changeStorage(
    caller,
    id,
    async (tx, storage) => {
      if (storage.deleted_at) return deletedStorageRefused(caller.locale);
      const before = await entriesOf(storage.id, tx);
      const entry = before.find((candidate) => candidate.id === accessId);
      // Only entries of this storage: the ID of any other entry is as unknown as one that does not exist.
      if (!entry) return refuse(caller.locale, "ENTRY_GONE");
      if (entry.permission === permission) return ok();
      const after = permission
        ? before.map((other) => (other === entry ? { ...other, permission } : other))
        : before.filter((other) => other !== entry);
      const managed = ensureManagerRemains({ before: managersOf(before), after: managersOf(after), locale: caller.locale });
      if (!managed.ok) return managed;
      const changed = permission ? await updateAccess({ id: entry.id, permission }, tx) : await deleteAccess({ id: entry.id }, tx);
      if (!changed.ok) return changed.error.status === 400 ? refuse(caller.locale, "CANNOT_MANAGE") : refuse(caller.locale, "ENTRY_GONE");
      await recordActivity(tx, caller.authority, [
        permission
          ? { storageId: storage.id, action: "access.changed", before: described(entry), after: described({ ...entry, permission }) }
          : { storageId: storage.id, action: "access.revoked", before: described(entry) },
      ]);
      return ok();
    },
    { accessId },
  );
};

/**
 * The one way an administrator changes a storage they have no permission for. The caller administers the installation
 * until the transaction ends, and does not become a manager by it: not directly, and not through a group.
 */
export const administerStorage = async <T>(
  caller: StorageCaller,
  id: string,
  principal: StoragePrincipal,
  change: (tx: Db, storage: LockedStorage) => Promise<Result<T>>,
): Promise<Result<T>> =>
  accessTransaction(caller, async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject, principal }, tx)))
      return refuse(caller.locale, "ACCOUNT_ENDED");
    if (!(await isAdministrator(caller.authority, tx))) return refuse(caller.locale, "ONLY_ADMINISTRATORS");
    const storage = await lockStorage(tx, canonicalId(id));
    if (!storage) return storageNotFound(caller.locale);
    const still = await caller.stillAdmitted(tx);
    if (!still.ok) return still;
    const changed = await change(tx, storage);
    if (!changed.ok) return changed;
    const [own] = await getEffectivePermissions(
      {
        accessIds: sql`SELECT access_id FROM files.storage_access WHERE storage_id = ${storage.id}::uuid`,
        subjects: [caller.authority.accessSubject],
      },
      tx,
    );
    if (own === "admin") return refuse(caller.locale, "OWN_ACCESS");
    await publishStorageChange(tx, storage.id);
    return changed;
  }).finally(filesLive.wake);

/**
 * Makes someone the manager of a storage that nobody can manage, raising an entry they already have. Managers who cannot
 * act now keep their entries, and manage again when they can.
 */
export const appointManager = async (
  tx: Db,
  locale: string,
  storageId: string,
  principal: StoragePrincipal,
): Promise<Result<{ manager: StorageEntry; before: StorageEntry | null; couldNotAct: StorageEntry[] }>> => {
  const entries = await entriesOf(storageId, tx);
  if (managersOf(entries).length > 0) return refuse(locale, "HAS_MANAGER");
  const before = entries.find((entry) => samePrincipal(entry.principal, principal)) ?? null;
  if (before) {
    const raised = await updateAccess({ id: before.id, permission: "admin" }, tx);
    if (!raised.ok) return entryRefused(locale, raised.error, "RECIPIENT_GONE");
  } else {
    const added = await addEntry(tx, locale, storageId, principal, "admin");
    if (!added.ok) return added;
  }
  const manager = (await entriesOf(storageId, tx)).find((entry) => samePrincipal(entry.principal, principal));
  if (!manager?.canManage) return refuse(locale, "CANNOT_MANAGE");
  return ok({ manager, before, couldNotAct: entries.filter(isManagerEntry) });
};

/**
 * How an action on files and folders locks a storage.
 *
 * - `adds`: puts something new into a storage or gives a file new content, and leaves every other entry where it is and
 *   as it is called. Any number of these run in one storage at the same time.
 * - `rearranges`: renames an entry or takes it out of its folder. It runs alone in that storage.
 *
 * THE ORDER OF LOCKS, for everything in this application:
 *
 * 1. the accounts and groups of a change to an access list (`lockAccessMutationAuthority`),
 * 2. the storages, always in the order of their IDs, each once and in its final strength,
 * 3. the rows inside: entries, versions, and what waits for its deletion.
 *
 * Nobody takes a lock of an earlier step after one of a later step, so no two actions can wait for each other. In step 3
 * an action that only adds waits for at most one name, and whoever holds that name waits for nobody. Two renames could
 * each want the name the other one gives up; that is why a rename runs alone.
 *
 * There is no lock for the whole installation. An action locks only the storages it changes, so two storages wait for
 * each other only while an entry moves between them: the one it leaves is rearranged, the other one is added to. A copy
 * locks the storage it goes to and not the one it reads from. The database takes care of what it reads there: one
 * statement sees one state of the tree, and it holds the versions it copies until the copy is stored.
 */
export type StorageLock = "adds" | "rearranges";

const lockStorages = async (tx: Db, locks: readonly { storageId: string; lock: StorageLock | null }[]): Promise<void> => {
  const strongest = new Map<string, StorageLock>();
  for (const { storageId, lock } of locks) if (lock && strongest.get(storageId) !== "rearranges") strongest.set(storageId, lock);
  for (const [id, lock] of [...strongest].sort(([left], [right]) => (left < right ? -1 : 1))) {
    if (lock === "rearranges") await tx`SELECT ${useIndexes()} FROM files.storages WHERE id = ${id}::uuid FOR UPDATE`;
    else await tx`SELECT ${useIndexes()} FROM files.storages WHERE id = ${id}::uuid FOR SHARE`;
  }
};

/** An entry that an action needs: what the caller has to be allowed there, and how the action locks its storage. */
export type WantedEntry = { id: string; minimum: StorageLevel; lock: StorageLock | null };

/** What open pages of each storage have to read again: the folders whose content changed, and the entries themselves. */
const publishEntries = async (tx: Db, wanted: readonly WantedEntry[], entries: readonly TreeEntry[]): Promise<void> => {
  const changes = new Map<string, { folders: Set<string>; entries: Set<string> }>();
  for (const [index, entry] of entries.entries()) {
    const lock = wanted[index]?.lock;
    if (!lock) continue;
    const change = changes.get(entry.storage_id) ?? { folders: new Set(), entries: new Set() };
    changes.set(entry.storage_id, change);
    if (lock === "adds" && !entry.version_id) change.folders.add(entry.id);
    else {
      change.entries.add(entry.id);
      if (entry.parent_id) change.folders.add(entry.parent_id);
    }
  }
  for (const [storageId, change] of changes)
    await filesLive.publish(tx, {
      key: storageId,
      data: { type: "entries.changed", storageId, folders: [...change.folders], entries: [...change.entries] },
    });
};

/** What the action read has changed before it could hold it, such as an entry that is in another storage by now. */
export class StartAgain extends Error {}
const ATTEMPTS = 5;
/** A copy read a version that went before the copy could hold it. The database refuses a file without its version. */
const isLostVersion = (error: unknown): boolean =>
  error instanceof Error && "constraint" in error && error.constraint === "entries_current_version";

/**
 * The one way to change files and folders. Strangers are refused first and lock nothing. Once the storages are locked,
 * everything is read again: an account that lost its permission while it waited is refused, and when an entry is in
 * another storage by now, the action starts over with the locks of that one. After the change, right before it is stored,
 * the account, its credential, its access to Files, and the permission are read once more: an upload takes hours and a
 * large move seconds, and all of these can end without a lock on the storage. What a refusal has written by then is undone
 * with the transaction. `admission` spares the first look for a caller who was admitted already and has done more since then.
 */
export const changeEntries = async <T>(
  caller: StorageCaller,
  wanted: readonly WantedEntry[],
  change: (tx: Db, entries: TreeEntry[]) => Promise<Result<T>>,
  admission?: TreeEntry[],
): Promise<Result<T>> => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const admitted = admission && attempt === 0 ? ok(admission) : await requireEntries(caller, wanted);
    if (!admitted.ok) return admitted;
    const seen = admitted.data;
    try {
      return await transaction(async (tx) => {
        await lockStorages(
          tx,
          wanted.map(({ lock }, index) => ({ storageId: seen[index]?.storage_id ?? "", lock })),
        );
        const current = await requireEntries(caller, wanted, tx);
        if (!current.ok) return current;
        if (current.data.some((entry, index) => entry.storage_id !== seen[index]?.storage_id)) throw new StartAgain();
        const changed = await change(tx, current.data);
        if (!changed.ok) return changed;
        const still = await requireStillAllowed(
          caller,
          current.data.map((entry, index) => ({ storageId: entry.storage_id, minimum: wanted[index]?.minimum ?? "admin" })),
          tx,
        );
        if (!still.ok) return still;
        await publishEntries(tx, wanted, current.data);
        return changed;
      }).finally(filesLive.wake);
    } catch (error) {
      if (error instanceof StartAgain || isLostVersion(error)) continue;
      if (isUniqueViolation(error, "entries_one_name")) return refuse(caller.locale, "NAME_TAKEN");
      throw error;
    }
  }
  return refuse(caller.locale, "BUSY");
};
