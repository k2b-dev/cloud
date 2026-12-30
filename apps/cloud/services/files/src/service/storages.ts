import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import {
  type ChangeStorage,
  type CreateStorage,
  type DeletionPreview,
  KEPT_DAYS,
  type Storage,
  type StorageIcon,
  type StorageList,
  type StorageListQuery,
  type StorageLooks,
  type StoragePrincipal,
} from "../contracts";
import {
  credentialLevel,
  personOf,
  requireCaller,
  requireStorage,
  type StorageCaller,
  type StorageLevel,
  stillKept,
  storageNotFound,
} from "../permissions";
import {
  accessTransaction,
  addEntry,
  addFirstEntries,
  callerEntries,
  changeStorage,
  deletedStorageRefused,
  described,
  holdAccounts,
  personalStorageRefused,
} from "./access";
import { recordActivity } from "./activity";
import { filesLive, publishStorageChange } from "./live";
import { refuse } from "./messages";
import { storageName } from "./names";
import { transaction } from "./transaction";

type StorageRow = { id: string; personal: boolean; name: string | null; icon: StorageIcon; created_at: Date; deleted_at: Date | null };

/** From when on a deleted storage is removed for good. */
export const removalTime = (deletedAt: Date | null): string | null =>
  deletedAt && new Date(deletedAt.getTime() + KEPT_DAYS * 24 * 60 * 60 * 1000).toISOString();

/** The cursor before every storage. */
export const FIRST = "00000000-0000-0000-0000-000000000000";

const presented = (row: StorageRow, permission: StorageLevel): Storage => ({
  id: row.id,
  name: row.name,
  icon: row.icon,
  personal: row.personal,
  permission,
  createdAt: row.created_at.toISOString(),
  deletedAt: row.deleted_at?.toISOString() ?? null,
  removedAt: removalTime(row.deleted_at),
});

/** What a request asks for, in one value that is the same for the same wish, whatever the order of its list. */
const wishOf = (name: string, { icon, access }: CreateStorage): string => {
  const list = access.map(({ principal, permission }) => [...Object.values(principal), permission].join(" ")).sort();
  return new Bun.CryptoHasher("sha256").update(JSON.stringify([name, icon, list])).digest("hex");
};

/**
 * Everyone who can use Files creates storages, and manages what they created. The storage and its whole access list are
 * stored together or not at all. The entries decide, not that somebody created the storage: a credential with less than
 * Manage keeps its limit, and shares nothing.
 *
 * A key creates one storage. A further request with it gets the storage of the first one if it asks for the same. If it
 * asks for something else, it is refused and hears which storage there is: whoever was taken out of the list in between
 * already has access to that one.
 */
export const createStorage = async (caller: StorageCaller, input: CreateStorage): Promise<Result<Storage>> => {
  const name = storageName(input.name, caller.locale);
  if (!name.ok) return name;
  if (input.access.length > 0 && credentialLevel(caller.authority) !== "admin") return refuse(caller.locale, "ONLY_MANAGERS_SHARE");
  const subject = caller.authority.accessSubject;
  const [creator, principal]: [string, StoragePrincipal] =
    subject.type === "user"
      ? [subject.userId, { type: "user", userId: subject.userId }]
      : [subject.serviceAccountId, { type: "service_account", serviceAccountId: subject.serviceAccountId }];
  const wish = wishOf(name.data, input);
  const created = await accessTransaction<{ id: string; asWished: boolean }>(caller, async (tx) => {
    if (!(await holdAccounts(tx, caller, input.access))) return refuse(caller.locale, "ACCOUNT_ENDED");
    const still = await caller.stillAdmitted(tx);
    if (!still.ok) return still;
    const id = Bun.randomUUIDv7();
    // A second request with the same key waits here until the first one has ended, and then finds its storage.
    const [stored] = await tx`
      INSERT INTO files.storages (id, name, icon, creator_id, creation_key, creation_wish)
      VALUES (${id}::uuid, ${name.data}, ${input.icon}, ${creator}::uuid, ${input.key ?? null}::uuid, ${input.key ? wish : null})
      ON CONFLICT (creator_id, creation_key) WHERE creation_key IS NOT NULL DO NOTHING RETURNING id`;
    if (!stored) {
      const [first] = await tx<{ id: string; creation_wish: string | null }[]>`
        SELECT id, creation_wish FROM files.storages WHERE creator_id = ${creator}::uuid AND creation_key = ${input.key ?? null}::uuid`;
      return first ? ok({ id: first.id, asWished: first.creation_wish === wish }) : storageNotFound(caller.locale);
    }
    const entries = await addFirstEntries(tx, caller, id, [{ principal, permission: "admin" }, ...input.access]);
    if (!entries.ok) return entries;
    await recordActivity(tx, caller.authority, [
      { storageId: id, action: "storage.created", after: { name: name.data, icon: input.icon } },
      ...entries.data.map((entry) => ({ storageId: id, action: "access.granted" as const, after: described(entry) })),
    ]);
    await publishStorageChange(tx, id);
    return ok({ id, asWished: true });
  }).finally(filesLive.wake);
  if (!created.ok) return created;
  const storage = await getStorage(caller, created.data.id);
  if (!storage.ok || created.data.asWished) return storage;
  const refused = refuse(caller.locale, "CREATED_BEFORE", { name: storage.data.name ?? "" });
  return refused.ok ? refused : fail({ ...refused.error, params: { storage: storage.data.id } });
};

/**
 * My files of one person, created by whatever needs it first, also by a request that only reads: it gives the person
 * nothing they did not have a right to before. Two simultaneous requests end with the same storage, because a person can
 * have only one. Returns null when the account is gone.
 */
const ensurePersonalStorage = async (caller: StorageCaller, personId: string): Promise<string | null> => {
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
      const added = await addEntry(tx, caller.locale, storage.id, { type: "user", userId: personId }, "admin");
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
  const id = person && (await ensurePersonalStorage(caller, person));
  return id ? getStorage(caller, id) : storageNotFound(caller.locale);
};

export const getStorage = async (caller: StorageCaller, id: string): Promise<Result<Storage>> => {
  const admitted = await requireStorage(caller, id, "read");
  if (!admitted.ok) return admitted;
  const [storage] = await sql<StorageRow[]>`
    SELECT id, personal, name, icon, created_at, deleted_at FROM files.storages WHERE id = ${admitted.data.id}::uuid`;
  return storage ? ok(presented(storage, admitted.data.permission)) : storageNotFound(caller.locale);
};

/**
 * One page of storages in one statement, each once and with the highest permission of all ways that lead to it. My files
 * comes first, then the storages in the order they were created. That order never changes, so a storage that somebody
 * renames, shares, or deletes between two pages moves no other one.
 */
export const pageStatement = (caller: StorageCaller, query: StorageListQuery) => sql<(StorageRow & { permission: StorageLevel })[]>`
    SELECT storage.id, storage.personal, storage.name, storage.icon, storage.created_at, storage.deleted_at,
      LEAST(MAX(entry.permission), ${credentialLevel(caller.authority)}::auth.permission_level) AS permission
    FROM auth.access entry
    JOIN files.storage_access link ON link.access_id = entry.id
    JOIN files.storages storage ON storage.id = link.storage_id
    WHERE ${callerEntries(caller.authority.accessSubject)}
      AND ${query.state === "deleted" ? sql`${stillKept()} AND entry.permission = 'admin'` : sql`storage.deleted_at IS NULL`}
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
  const admitted = requireCaller(caller);
  if (!admitted.ok) return admitted;
  const page = await readPage(caller, query);
  const person = personOf(caller.authority);
  if (!person || query.state === "deleted" || query.cursor || page.items[0]?.personal) return ok(page);
  return ok((await ensurePersonalStorage(caller, person)) ? await readPage(caller, query) : page);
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

/**
 * Gives a storage another name, another icon, or both, and answers what stood there until now. Only this request knows
 * that: a caller who read it before may have missed a change in between.
 */
export const updateStorage = async (caller: StorageCaller, id: string, input: ChangeStorage): Promise<Result<StorageLooks>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (storage.deleted_at) return deletedStorageRefused(caller.locale);
    const name = input.name === undefined ? ok(storage.name) : storageName(input.name, caller.locale);
    if (!name.ok) return name;
    const before = { name: storage.name, icon: storage.icon };
    const newer = (key: keyof StorageLooks) => input.replaces?.[key] !== undefined && input.replaces[key] !== before[key];
    const renamed = name.data !== storage.name && !newer("name");
    const marked = input.icon !== undefined && input.icon !== storage.icon && !newer("icon");
    if (!renamed && !marked) return ok(before);
    await tx`
      UPDATE files.storages SET name = ${renamed ? name.data : storage.name}, icon = ${marked ? input.icon : storage.icon}
      WHERE id = ${storage.id}::uuid`;
    await recordActivity(tx, caller.authority, [
      ...(renamed
        ? [{ storageId: storage.id, action: "storage.renamed" as const, before: { name: storage.name }, after: { name: name.data } }]
        : []),
      ...(marked
        ? [{ storageId: storage.id, action: "storage.icon_changed" as const, before: { icon: storage.icon }, after: { icon: input.icon } }]
        : []),
    ]);
    return ok(before);
  });

/** What deleting would take away now, for the question before it. Only those who may delete the storage ask. */
export const previewDeletion = async (caller: StorageCaller, id: string): Promise<Result<DeletionPreview>> => {
  const admitted = await requireStorage(caller, id, "admin");
  if (!admitted.ok) return admitted;
  const [storage] = await sql<{ personal: boolean; deleted: boolean; files: number }[]>`
    SELECT storage.personal, storage.deleted_at IS NOT NULL AS deleted,
      (SELECT COUNT(*)::int FROM files.entries entry WHERE entry.storage_id = storage.id AND entry.version_id IS NOT NULL) AS files
    FROM files.storages storage WHERE storage.id = ${admitted.data.id}::uuid`;
  if (!storage) return storageNotFound(caller.locale);
  if (storage.personal) return personalStorageRefused(caller.locale);
  if (storage.deleted) return deletedStorageRefused(caller.locale);
  return ok({ files: storage.files });
};

/** Deleting keeps the storage with its access list for 30 days. Only its managers still find it. */
export const deleteStorage = async (caller: StorageCaller, id: string): Promise<Result<void>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (storage.deleted_at) return deletedStorageRefused(caller.locale);
    await tx`UPDATE files.storages SET deleted_at = now() WHERE id = ${storage.id}::uuid`;
    await recordActivity(tx, caller.authority, [{ storageId: storage.id, action: "storage.deleted", before: { name: storage.name } }]);
    return ok();
  });

/** Works for 30 days: after them nobody finds the storage any more. Everyone whose entry still exists has their permission back. */
export const restoreStorage = async (caller: StorageCaller, id: string): Promise<Result<void>> =>
  changeStorage(caller, id, async (tx, storage) => {
    if (!storage.deleted_at) return refuse(caller.locale, "NOT_DELETED");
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
