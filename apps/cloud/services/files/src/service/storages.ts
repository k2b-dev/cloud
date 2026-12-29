import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { KEPT_DAYS, type Storage, type StorageList, type StorageListQuery } from "../contracts";
import {
  credentialLevel,
  personOf,
  requireCaller,
  requireStorage,
  type StorageCaller,
  type StorageLevel,
  storageNotFound,
} from "../permissions";
import { addEntry, callerEntries, changeStorage, deletedStorageRefused, described } from "./access";
import { recordActivity } from "./activity";
import { filesLive, publishStorageChange } from "./live";
import { storageName } from "./names";
import { transaction } from "./transaction";

type StorageRow = { id: string; personal: boolean; name: string | null; created_at: Date; deleted_at: Date | null };

/** From when on a deleted storage is removed for good. */
export const removalTime = (deletedAt: Date | null): string | null =>
  deletedAt && new Date(deletedAt.getTime() + KEPT_DAYS * 24 * 60 * 60 * 1000).toISOString();

/** The cursor before every storage. */
export const FIRST = "00000000-0000-0000-0000-000000000000";

const presented = (row: StorageRow, permission: StorageLevel): Storage => ({
  id: row.id,
  name: row.name,
  personal: row.personal,
  permission,
  createdAt: row.created_at.toISOString(),
  deletedAt: row.deleted_at?.toISOString() ?? null,
  removedAt: removalTime(row.deleted_at),
});

/** Everyone who can use Files creates storages, and manages what they created. */
export const createStorage = async (caller: StorageCaller, input: { name: string }): Promise<Result<Storage>> => {
  const name = storageName(input.name);
  if (!name.ok) return name;
  return transaction(async (tx) => {
    const id = Bun.randomUUIDv7();
    const [storage] = await tx<StorageRow[]>`
      INSERT INTO files.storages (id, name) VALUES (${id}::uuid, ${name.data})
      RETURNING id, personal, name, created_at, deleted_at`;
    if (!storage) return fail(err.internal());
    const subject = caller.authority.accessSubject;
    const manager = await addEntry(
      tx,
      id,
      subject.type === "user"
        ? { type: "user", userId: subject.userId }
        : { type: "service_account", serviceAccountId: subject.serviceAccountId },
      "admin",
    );
    if (!manager.ok) return manager;
    // The entry decides, not that somebody created the storage. A credential with less than Manage keeps its limit.
    const created = await requireStorage(caller, id, "read", tx);
    if (!created.ok) return created;
    await recordActivity(tx, caller.authority, [
      { storageId: id, action: "storage.created", after: { name: name.data } },
      { storageId: id, action: "access.granted", after: described(manager.data.added) },
    ]);
    await publishStorageChange(tx, id);
    return ok(presented(storage, created.data.permission));
  }).finally(filesLive.wake);
};

/**
 * My files of one person, created by whatever needs it first, also by a request that only reads: it gives the person
 * nothing they did not have a right to before. Two simultaneous requests end with the same storage, because a person can
 * have only one. Returns null when the account is gone.
 */
const ensurePersonalStorage = async (personId: string): Promise<string | null> => {
  const [existing] = await sql<{ id: string }[]>`
    SELECT storage.id FROM files.storages storage
    JOIN files.storage_access link ON link.storage_id = storage.id
    JOIN auth.access entry ON entry.id = link.access_id
    WHERE storage.owner_id = ${personId}::uuid AND storage.deleted_at IS NULL
      AND entry.user_id = storage.owner_id AND entry.permission = 'admin'`;
  if (existing) return existing.id;
  const created = await transaction<string | null>(async (tx) => {
    // The account cannot be deleted before this transaction ends, so its storage is never left without an entry.
    const [person] = await tx<{ name: string; uid: string }[]>`
      SELECT COALESCE(NULLIF(display_name, ''), uid) AS name, uid FROM auth.users WHERE id = ${personId}::uuid FOR KEY SHARE`;
    if (!person) return ok(null);
    // A second request waits here for the first one and then finds its storage and its entry.
    const [storage] = await tx<{ id: string }[]>`
      INSERT INTO files.storages (id, personal, owner_id, owner_name, owner_uid)
      VALUES (${Bun.randomUUIDv7()}::uuid, true, ${personId}::uuid, ${person.name}, ${person.uid})
      ON CONFLICT (owner_id) DO UPDATE SET deleted_at = NULL RETURNING id`;
    if (!storage) return fail(err.internal());
    const [entry] = await tx`SELECT 1 FROM files.storage_access WHERE storage_id = ${storage.id}::uuid`;
    if (!entry) {
      const added = await addEntry(tx, storage.id, { type: "user", userId: personId }, "admin");
      if (!added.ok) return added;
    }
    return ok(storage.id);
  });
  if (!created.ok) throw new Error(created.error.message);
  return created.data;
};

/** My files of the person behind the request. An account of its own has none, and gets the answer for no storage. */
export const getPersonalStorage = async (caller: StorageCaller): Promise<Result<Storage>> => {
  const person = personOf(caller.authority);
  const id = person && (await ensurePersonalStorage(person));
  return id ? getStorage(caller, id) : storageNotFound();
};

export const getStorage = async (caller: StorageCaller, id: string): Promise<Result<Storage>> => {
  const admitted = await requireStorage(caller, id, "read");
  if (!admitted.ok) return admitted;
  const [storage] = await sql<StorageRow[]>`
    SELECT id, personal, name, created_at, deleted_at FROM files.storages WHERE id = ${admitted.data.id}::uuid`;
  return storage ? ok(presented(storage, admitted.data.permission)) : storageNotFound();
};

/**
 * One page of storages in one statement, each once and with the highest permission of all ways that lead to it. My files
 * comes first, then the storages in the order they were created. That order never changes, so a storage that somebody
 * renames, shares, or deletes between two pages moves no other one.
 */
export const pageStatement = (caller: StorageCaller, query: StorageListQuery) => sql<(StorageRow & { permission: StorageLevel })[]>`
    SELECT storage.id, storage.personal, storage.name, storage.created_at, storage.deleted_at,
      LEAST(MAX(entry.permission), ${credentialLevel(caller.authority)}::auth.permission_level) AS permission
    FROM auth.access entry
    JOIN files.storage_access link ON link.access_id = entry.id
    JOIN files.storages storage ON storage.id = link.storage_id
    WHERE ${callerEntries(caller.authority.accessSubject)}
      AND ${query.state === "deleted" ? sql`storage.deleted_at IS NOT NULL AND entry.permission = 'admin'` : sql`storage.deleted_at IS NULL`}
      AND ${query.cursor ? sql`NOT storage.personal AND storage.id > ${query.cursor}::uuid` : sql`true`}
    GROUP BY storage.id
    ORDER BY storage.personal DESC, storage.id
    LIMIT ${query.limit + 1}`;

const readPage = async (caller: StorageCaller, query: StorageListQuery): Promise<StorageList> => {
  const rows = await pageStatement(caller, query);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => presented(row, row.permission)),
    nextCursor: rows.length > page.length && last ? (last.personal ? FIRST : last.id) : null,
  };
};

export const listStorages = async (caller: StorageCaller, query: StorageListQuery): Promise<Result<StorageList>> => {
  const admitted = requireCaller(caller.authority);
  if (!admitted.ok) return admitted;
  const page = await readPage(caller, query);
  const person = personOf(caller.authority);
  if (!person || query.state === "deleted" || query.cursor || page.items[0]?.personal) return ok(page);
  return ok((await ensurePersonalStorage(person)) ? await readPage(caller, query) : page);
};

/** Every storage the caller can read, for the navigation, which shows them all and sorts them by name. */
export const listEveryStorage = async (caller: StorageCaller): Promise<Result<Storage[]>> => {
  const storages: Storage[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await listStorages(caller, { state: "active", limit: 200, cursor });
    if (!page.ok) return page;
    storages.push(...page.data.items);
    if (!page.data.nextCursor) return ok(storages);
    cursor = page.data.nextCursor;
  }
};

export const renameStorage = async (caller: StorageCaller, id: string, input: { name: string }): Promise<Result<void>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (storage.deleted_at) return deletedStorageRefused();
    const name = storageName(input.name);
    if (!name.ok) return name;
    if (name.data === storage.name) return ok();
    await tx`UPDATE files.storages SET name = ${name.data} WHERE id = ${storage.id}::uuid`;
    await recordActivity(tx, caller.authority, [
      { storageId: storage.id, action: "storage.renamed", before: { name: storage.name }, after: { name: name.data } },
    ]);
    return ok();
  });

/** Deleting keeps the storage with its access list for 30 days. Only its managers still find it. */
export const deleteStorage = async (caller: StorageCaller, id: string): Promise<Result<void>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (storage.deleted_at) return deletedStorageRefused();
    await tx`UPDATE files.storages SET deleted_at = now() WHERE id = ${storage.id}::uuid`;
    await recordActivity(tx, caller.authority, [{ storageId: storage.id, action: "storage.deleted", before: { name: storage.name } }]);
    return ok();
  });

/** Works until the storage is really removed. Everyone whose entry still exists has their permission back. */
export const restoreStorage = async (caller: StorageCaller, id: string): Promise<Result<void>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (!storage.deleted_at) return fail(err.conflict("This storage is not deleted."));
    await tx`UPDATE files.storages SET deleted_at = NULL WHERE id = ${storage.id}::uuid`;
    await recordActivity(tx, caller.authority, [
      {
        storageId: storage.id,
        action: "storage.restored",
        before: { deletedAt: storage.deleted_at.toISOString() },
        after: { name: storage.name },
      },
    ]);
    return ok();
  });
