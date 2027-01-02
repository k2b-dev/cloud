import { sql } from "@k2b/cloud";
import {
  type AccessEntry,
  buildAccessPrincipalTierConditions,
  buildAccessServiceAccountCondition,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  isManagerEntry,
  lockAccessMutationAuthority,
  organizationAccountSql,
  type PermissionLevel,
  type Principal,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import {
  type ServiceAccountFacts,
  type ServiceAccountFactsRow,
  serviceAccountFacts,
  serviceAccountFactsSql,
} from "@k2b/cloud/services/service-accounts";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { StoragePrincipal } from "../contracts";
import { canonicalId, isAdministrator, requireStorage, type StorageCaller, type StorageLevel, storageNotFound } from "../permissions";
import { recordActivity } from "./activity";
import { transaction } from "./transaction";

type Db = typeof sql;

export type LockedStorage = {
  id: string;
  personal: boolean;
  name: string | null;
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
  /** Who owns the account of the entry. The guard for the last manager asks for it, and no answer contains it. */
  serviceAccountFacts?: Pick<ServiceAccountFacts, "owner" | "managedBy">;
  /** Whether somebody can manage the storage through this entry now. The one answer wherever a manager counts. */
  canManage: boolean;
};

export const personalStorageRefused = () =>
  fail({ code: "PERSONAL_STORAGE", message: "My files cannot be shared, renamed, or deleted.", status: 409 as const });
export const deletedStorageRefused = () =>
  fail({ code: "STORAGE_DELETED", message: "This storage is deleted. Restore it first.", status: 409 as const });

/**
 * The entries of `auth.access entry` that count for the caller: their own, those of their groups, and nested groups.
 * That table holds the entries of every application, so the groups are an array: with a subquery inside the OR, Postgres
 * reads the whole table instead of its indexes. Entries for everyone are left out, because no storage has any.
 */
export const callerEntries = ({ authority: { accessSubject: subject } }: StorageCaller) => {
  const tiers = buildAccessPrincipalTierConditions({
    subject,
    columns: {
      userId: sql`entry.user_id`,
      groupId: sql`team.id`,
      serviceAccountId: sql`entry.service_account_id`,
      authenticatedOnly: sql`entry.authenticated_only`,
      basisId: sql`entry.basis_id`,
      basisInherited: sql`entry.basis_inherited`,
      permission: null,
    },
  });
  return sql`(${subject.type === "user" ? tiers.user : tiers.serviceAccount}
    OR entry.group_id = ANY(ARRAY(SELECT team.id FROM auth.groups team WHERE ${tiers.group}))) AND entry.permission <> 'none'`;
};

/**
 * Whether someone can act through `auth.access entry` now: a person who is neither locked nor expired, an active service
 * account, or a group with such a member, also through nested groups. The rule for access to applications counts the
 * same, and so does Mail.
 */
const entryCanAct = () => sql`(
  EXISTS (
    SELECT 1 FROM auth.users person
    WHERE person.id = entry.user_id AND person.status = 'active'
      AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
  )
  OR EXISTS (
    SELECT 1 FROM auth.service_accounts machine WHERE machine.status = 'active' AND ${buildAccessServiceAccountCondition({
      serviceAccountId: sql`machine.id`,
      columns: {
        serviceAccountId: sql`entry.service_account_id`,
        basisId: sql`entry.basis_id`,
        basisInherited: sql`entry.basis_inherited`,
      },
    })}
  )
  OR EXISTS (
    WITH RECURSIVE granted_groups AS (
      SELECT root.id, root.provider FROM auth.groups root WHERE root.id = entry.group_id
      UNION
      SELECT child.id, child.provider
      FROM granted_groups parent
      JOIN auth.group_groups_v2 nested ON nested.parent_group_id = parent.id
      JOIN auth.groups child ON child.id = nested.child_group_id AND child.provider = parent.provider
    )
    SELECT 1 FROM granted_groups
    JOIN auth.user_groups_v2 membership ON membership.group_id = granted_groups.id
    JOIN auth.users person ON person.id = membership.user_id
    WHERE person.status = 'active' AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
    UNION ALL
    SELECT 1 FROM granted_groups
    JOIN auth.service_account_groups membership ON membership.group_id = granted_groups.id
    JOIN auth.service_accounts sa ON sa.id = membership.service_account_id
    WHERE granted_groups.provider = 'local' AND sa.status = 'active' AND ${organizationAccountSql()}
  )
)`;

type EntryRow = (ServiceAccountFactsRow | { [key in keyof ServiceAccountFactsRow]: null }) & {
  id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  name: string | null;
  can_act: boolean;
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
  const rows = await db<(EntryRow & { storage_id: string })[]>`
    SELECT link.storage_id, entry.id, entry.user_id, entry.group_id, entry.service_account_id, entry.authenticated_only,
      entry.permission, entry.created_at, ${serviceAccountFactsSql()}, entry.permission = 'admin' AND ${entryCanAct()} AS can_act,
      COALESCE(NULLIF(person.display_name, ''), person.uid, team.label, team.name, sa.name) AS name
    FROM files.storage_access link
    JOIN auth.access entry ON entry.id = link.access_id
    LEFT JOIN auth.users person ON person.id = entry.user_id
    LEFT JOIN auth.groups team ON team.id = entry.group_id
    LEFT JOIN auth.service_accounts sa ON sa.id = entry.service_account_id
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
      ...(row.account_access === null ? {} : { serviceAccountFacts: serviceAccountFacts(row) }),
    };
    lists.get(row.storage_id)?.push({ ...entry, canManage: row.can_act && isManagerEntry(entry) });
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

/** Adds an entry to a storage that this transaction created or locked. */
export const addEntry = async (
  tx: Db,
  storageId: string,
  principal: Principal,
  permission: StorageLevel,
): Promise<Result<{ entries: StorageEntry[]; added: StorageEntry }>> => {
  const created = await createAccess({ principal, permission }, tx);
  if (!created.ok) return created;
  await tx`INSERT INTO files.storage_access (storage_id, access_id) VALUES (${storageId}::uuid, ${created.data.id}::uuid)`;
  const entries = await entriesOf(storageId, tx);
  const added = entries.find((entry) => entry.id === created.data.id);
  return added ? ok({ entries, added }) : fail(err.internal("The access entry was not stored"));
};

/** Locks a storage for everything that changes it. Nothing about it changes until the transaction ends. */
export const lockStorage = async (tx: Db, id: string): Promise<LockedStorage | null> => {
  const [storage] = await tx<LockedStorage[]>`
    SELECT id, personal, name, owner_id, owner_name, owner_uid, created_at, deleted_at
    FROM files.storages WHERE id = ${id}::uuid FOR UPDATE`;
  return storage ?? null;
};

/**
 * The one way a manager changes a storage. Strangers are refused first and lock nothing. The permission is read again
 * once the storage is locked, so that a manager who lost it while waiting is refused too. My files refuses every change.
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
  return transaction(async (tx) => {
    if (retain && !(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject, ...retain }, tx)))
      return fail(err.forbidden());
    const storage = await lockStorage(tx, admitted.data.id);
    if (!storage) return storageNotFound();
    const current = await requireStorage(caller, storage.id, "admin", tx);
    if (!current.ok) return current;
    if (storage.personal) return personalStorageRefused();
    return change(tx, storage);
  });
};

const present = async (caller: StorageCaller, entries: readonly StorageEntry[]): Promise<AccessEntry[]> =>
  resolveDisplayNames(
    entries.map(({ name: _name, canManage: _canManage, serviceAccountFacts: _facts, ...entry }) => entry),
    { canManageTarget: true, locale: caller.locale },
  );

/** Everyone the storage is shared with. Only its managers read it. */
export const listStorageAccess = async (caller: StorageCaller, id: string): Promise<Result<AccessEntry[]>> => {
  const admitted = await requireStorage(caller, id, "admin");
  if (!admitted.ok) return admitted;
  return ok(await present(caller, await entriesOf(admitted.data.id, sql)));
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
      if (storage.deleted_at) return deletedStorageRefused();
      const before = await entriesOf(storage.id, tx);
      if (before.some((entry) => samePrincipal(entry.principal, input.principal)))
        return fail(err.conflict("This account or group already has access to the storage. Change its permission instead."));
      const created = await addEntry(tx, storage.id, input.principal, input.permission);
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
      if (storage.deleted_at) return deletedStorageRefused();
      const before = await entriesOf(storage.id, tx);
      const entry = before.find((candidate) => candidate.id === accessId);
      // Only entries of this storage: the ID of any other entry is as unknown as one that does not exist.
      if (!entry) return fail(err.notFound("Access entry"));
      if (entry.permission === permission) return ok();
      const after = permission
        ? before.map((other) => (other === entry ? { ...other, permission } : other))
        : before.filter((other) => other !== entry);
      const managed = ensureManagerRemains({ before: managersOf(before), after: managersOf(after), locale: caller.locale });
      if (!managed.ok) return managed;
      const changed = permission ? await updateAccess({ id: entry.id, permission }, tx) : await deleteAccess({ id: entry.id }, tx);
      if (!changed.ok) return changed;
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
  transaction(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject, principal }, tx))) return fail(err.forbidden());
    if (!(await isAdministrator(caller.authority, tx))) return fail(err.forbidden());
    const storage = await lockStorage(tx, canonicalId(id));
    if (!storage) return storageNotFound();
    const changed = await change(tx, storage);
    if (!changed.ok) return changed;
    const [own] = await getEffectivePermissions(
      {
        accessIds: sql`SELECT access_id FROM files.storage_access WHERE storage_id = ${storage.id}::uuid`,
        subjects: [caller.authority.accessSubject],
      },
      tx,
    );
    if (own === "admin")
      return fail({ code: "OWN_ACCESS", message: "Administrators cannot make themselves the manager. Choose someone else.", status: 409 });
    return changed;
  });

/**
 * Makes someone the manager of a storage that nobody can manage, raising an entry they already have. Managers who cannot
 * act now keep their entries, and manage again when they can.
 */
export const appointManager = async (
  tx: Db,
  storageId: string,
  principal: StoragePrincipal,
): Promise<Result<{ manager: StorageEntry; before: StorageEntry | null; couldNotAct: StorageEntry[] }>> => {
  const entries = await entriesOf(storageId, tx);
  if (managersOf(entries).length > 0) return fail(err.conflict("This storage already has a manager."));
  const before = entries.find((entry) => samePrincipal(entry.principal, principal)) ?? null;
  if (before) {
    const raised = await updateAccess({ id: before.id, permission: "admin" }, tx);
    if (!raised.ok) return raised;
  } else {
    const added = await addEntry(tx, storageId, principal, "admin");
    if (!added.ok) return added;
  }
  const manager = (await entriesOf(storageId, tx)).find((entry) => samePrincipal(entry.principal, principal));
  if (!manager?.canManage) return fail(err.badInput("This account or group cannot manage a storage now."));
  return ok({ manager, before, couldNotAct: entries.filter(isManagerEntry) });
};
