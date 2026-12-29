import { sql } from "@k2b/cloud";
import { isManagerEntry, userFromActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { fail, ok, type Result } from "@k2b/stdlib";
import { type PageQuery, type StorageOverviewList, type StoragePrincipal, StoragePrincipalSchema, type StorageUsage } from "../contracts";
import { canonicalId, requireAdministrator, type StorageCaller, storageNotFound } from "../permissions";
import { administerStorage, appointManager, described, personalStorageRefused, readEntries } from "./access";
import { recordActivity } from "./activity";
import { storageName } from "./names";
import { FIRST, removalTime } from "./storages";

/**
 * Name and managers of every storage, for administrators. It says whose My files is whose, also after the account is
 * gone, and nothing about the content. Looking is not recorded.
 */
export const listAllStorages = async (caller: StorageCaller, query: PageQuery): Promise<Result<StorageOverviewList>> => {
  const admitted = requireAdministrator(caller.authority);
  if (!admitted.ok) return admitted;
  const rows = await sql<
    {
      id: string;
      name: string | null;
      owner_id: string | null;
      owner_name: string;
      owner_uid: string;
      owner_exists: boolean;
      created_at: Date;
      deleted_at: Date | null;
    }[]
  >`
    SELECT storage.id, storage.name, storage.created_at, storage.deleted_at, storage.owner_id, person.id IS NOT NULL AS owner_exists,
      COALESCE(NULLIF(person.display_name, ''), person.uid, storage.owner_name) AS owner_name,
      COALESCE(person.uid, storage.owner_uid) AS owner_uid
    FROM files.storages storage LEFT JOIN auth.users person ON person.id = storage.owner_id
    WHERE storage.id > ${query.cursor ?? FIRST}::uuid
    ORDER BY storage.id LIMIT ${query.limit + 1}`;
  const page = rows.slice(0, query.limit);
  const lists = await readEntries(page.map((row) => row.id));
  return ok({
    items: page.map((row) => ({
      id: row.id,
      name: row.name,
      owner: row.owner_id ? { id: row.owner_id, name: row.owner_name, uid: row.owner_uid, exists: row.owner_exists } : null,
      managers: (lists.get(row.id) ?? []).filter(isManagerEntry).flatMap(({ principal, name, canManage }) => {
        const known = StoragePrincipalSchema.safeParse(principal);
        return known.success ? [{ principal: known.data, name, canAct: canManage }] : [];
      }),
      createdAt: row.created_at.toISOString(),
      deletedAt: row.deleted_at?.toISOString() ?? null,
      removedAt: removalTime(row.deleted_at),
    })),
    nextCursor: rows.length > page.length ? (page.at(-1)?.id ?? null) : null,
  });
};

/**
 * How much one storage holds, for administrators. It reads every file of the storage, so it answers for one storage when
 * somebody asks and never for each row of the list above.
 */
export const storageUsage = async (caller: StorageCaller, id: string): Promise<Result<StorageUsage>> => {
  const admitted = requireAdministrator(caller.authority);
  if (!admitted.ok) return admitted;
  const [usage] = await sql<{ files: number; size: number; earlier: number }[]>`
    SELECT COUNT(version.id) FILTER (WHERE version.id = entry.version_id)::int AS files,
      COALESCE(SUM(version.size) FILTER (WHERE version.id = entry.version_id), 0)::float8 AS size,
      COALESCE(SUM(version.size) FILTER (WHERE version.id <> entry.version_id), 0)::float8 AS earlier
    FROM files.storages storage
    LEFT JOIN files.entries entry ON entry.storage_id = storage.id AND entry.version_id IS NOT NULL
    LEFT JOIN files.versions version ON version.entry_id = entry.id
    WHERE storage.id = ${canonicalId(id)}::uuid GROUP BY storage.id`;
  return usage ? ok({ files: usage.files, size: usage.size, earlierVersions: usage.earlier }) : storageNotFound();
};

const recordAdministration = async (
  tx: typeof sql,
  caller: StorageCaller,
  action: "files.storage.manager" | "files.storage.handover",
  target: { id: string; label: string },
  metadata: Record<string, unknown>,
) => {
  const user = userFromActor(caller.authority.actor);
  await audit.record(
    {
      action,
      outcome: "allowed",
      actor: user && { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles },
      target: { type: "files_storage", ...target },
      metadata,
    },
    tx,
  );
};

/** Gives a storage a manager again when nobody can manage it: the last one was deleted, is locked, or is an empty group. */
export const nameManager = async (caller: StorageCaller, id: string, principal: StoragePrincipal): Promise<Result<void>> =>
  administerStorage(caller, id, principal, async (tx, storage) => {
    if (storage.personal) return personalStorageRefused(caller.locale);
    const appointed = await appointManager(tx, storage.id, principal);
    if (!appointed.ok) return appointed;
    const { manager, before } = appointed.data;
    const earlier = appointed.data.couldNotAct.length > 0 ? { couldNotAct: appointed.data.couldNotAct.map(described) } : {};
    await recordActivity(tx, caller.authority, [
      {
        storageId: storage.id,
        action: "manager.named",
        ...(before ? { before: described(before) } : {}),
        after: { ...described(manager), ...earlier },
      },
    ]);
    await recordAdministration(
      tx,
      caller,
      "files.storage.manager",
      { id: storage.id, label: storage.name ?? "" },
      { manager: described(manager), ...earlier },
    );
    return ok();
  });

/** Turns My files of a deleted account into a normal storage that one person manages. */
export const handOverStorage = async (
  caller: StorageCaller,
  id: string,
  input: { userId: string; name: string },
): Promise<Result<void>> => {
  const principal: StoragePrincipal = { type: "user", userId: input.userId };
  return administerStorage(caller, id, principal, async (tx, storage) => {
    const name = storageName(input.name, caller.locale);
    if (!name.ok) return name;
    const [owner] = await tx`SELECT 1 FROM auth.users WHERE id = ${storage.owner_id}::uuid`;
    if (!storage.personal || owner)
      return fail({ code: "NOT_ABANDONED", message: "Only My files of a deleted account can be handed over.", status: 409 });
    const former = { id: storage.owner_id, name: storage.owner_name, uid: storage.owner_uid };
    await tx`
      UPDATE files.storages SET personal = false, name = ${name.data}, owner_id = NULL, owner_name = NULL, owner_uid = NULL, deleted_at = NULL
      WHERE id = ${storage.id}::uuid`;
    const appointed = await appointManager(tx, storage.id, principal);
    if (!appointed.ok) return appointed;
    const manager = described(appointed.data.manager);
    await recordActivity(tx, caller.authority, [
      { storageId: storage.id, action: "storage.handed_over", before: { personal: true, owner: former }, after: { name: name.data } },
      { storageId: storage.id, action: "access.granted", after: manager },
    ]);
    await recordAdministration(tx, caller, "files.storage.handover", { id: storage.id, label: name.data }, { from: former, manager });
    return ok();
  });
};
