import { sql } from "@k2b/cloud";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  authorizedId,
  createPermissionContext,
  getLocale,
  grantRule,
  isRequestCredentialCurrent,
  type PermissionLevel,
  type RequestAuthority,
  respond,
  userFromActor,
} from "@k2b/cloud/server";
import { accounts, canUseApp, serviceAccountUsesOwnGrants, toPgUuidArray } from "@k2b/cloud/services";
import { ok, type Result } from "@k2b/stdlib";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { app } from "./config";
import { KEPT_DAYS } from "./contracts";
import { refuse } from "./service/messages";

export const FILES_APP_ID = "files";

/** Who asks, with the credential they ask with. */
export type StorageCaller = {
  authority: RequestAuthority;
  locale: string;
  signal?: AbortSignal;
  /**
   * Whether a new request of this caller would still get in: the account, the credential, and the access to Files. The
   * platform decides that. A change asks before it commits, on its own connection.
   */
  stillAdmitted(tx: typeof sql): Promise<Result<void>>;
};
export type StorageLevel = Exclude<PermissionLevel, "none">;

/** The one answer for everything a caller may not know about. Never say more, such as that a storage is deleted. */
export const storageNotFound = (locale: string) => refuse(locale, "STORAGE_NOT_FOUND");

/** No storage has it, because every ID is a random one. */
const NO_STORAGE = "00000000-0000-0000-0000-000000000000";
/** An ID that is none asks the database like every other, so that neither the answer nor the time tells them apart. */
export const canonicalId = (id: string) => (z.uuid().safeParse(id).success ? id.toLowerCase() : NO_STORAGE);

/** Whether a deleted `files.storages storage` can still be brought back. */
export const stillKept = () => sql`storage.deleted_at > now() - make_interval(days => ${KEPT_DAYS}::int)`;

/**
 * The access list of a storage decides, and nothing else does: not the role of an administrator, and not who created the
 * storage. A deleted storage exists only for its managers, and for nobody once its time is over, also when the daily run
 * that removes it is late. Keys bound to one resource are refused, because no storage
 * has such keys.
 */
const storageGrant = grantRule({
  name: "files.storage",
  canonicalize: canonicalId,
  accessIds: (id) => sql`
    SELECT link.access_id FROM files.storage_access link
    JOIN files.storages storage ON storage.id = link.storage_id
    JOIN auth.access entry ON entry.id = link.access_id
    WHERE link.storage_id = ${id}::uuid AND (storage.deleted_at IS NULL OR (entry.permission = 'admin' AND ${stillKept()}))`,
});

/**
 * What the caller may do with this storage, read now. Too little of a permission is refused as such; without any, the
 * storage does not exist. Pass the transaction that changes the storage as `db`, after locking the storage.
 */
export const requireStorage = async (
  caller: StorageCaller,
  id: string,
  minimum: StorageLevel,
  db = sql,
): Promise<Result<{ id: string; permission: StorageLevel }>> => {
  const context = createPermissionContext(caller.authority, { app: FILES_APP_ID, db, signal: caller.signal });
  // One statement answers all three questions; the context keeps the level it read.
  if (!(await context.require(storageGrant, id, "read")).ok) return storageNotFound(caller.locale);
  const allowed = await context.require(storageGrant, id, minimum);
  if (!allowed.ok) return refuse(caller.locale, "ONLY_MANAGERS");
  const permission = await context.level(storageGrant, id);
  if (permission === "none") return storageNotFound(caller.locale);
  return ok({ id: authorizedId(allowed.data, storageGrant, minimum), permission });
};

/** A file or folder as it was when its permission was read, with the current version of a file. */
export type TreeEntry = {
  id: string;
  storage_id: string;
  parent_id: string | null;
  name: string | null;
  created_at: Date;
  version_id: string | null;
  content_id: string | null;
  size: number | null;
  fingerprint: string | null;
  version_created_at: Date | null;
};
/** The columns of `TreeEntry`, for a statement with `files.entries entry LEFT JOIN files.versions version`. */
export const entryColumns = () => sql`entry.id, entry.storage_id, entry.parent_id, entry.name, entry.created_at, entry.version_id,
  version.content_id, version.size::float8 AS size, encode(version.fingerprint, 'hex') AS fingerprint, version.created_at AS version_created_at`;

/**
 * What the caller may do with these files and folders, read now, in the order of `wanted`. The storage an entry is in
 * decides. An entry that does not exist, one of a storage the caller cannot read, and one of a deleted storage get the
 * same answer after the same two statements. Pass the transaction that changes them as `db`, after locking the storages.
 */
export const requireEntries = async (
  caller: StorageCaller,
  wanted: readonly { id: string; minimum: StorageLevel }[],
  db = sql,
): Promise<Result<TreeEntry[]>> => {
  const ids = wanted.map(({ id }) => canonicalId(id));
  const rows = await db<TreeEntry[]>`
    SELECT ${entryColumns()} FROM files.entries entry
    JOIN files.storages storage ON storage.id = entry.storage_id AND storage.deleted_at IS NULL
    LEFT JOIN files.versions version ON version.entry_id = entry.id AND version.id = entry.version_id
    WHERE entry.id = ANY(${toPgUuidArray(ids)}::uuid[])`;
  const found = ids.map((id) => rows.find((row) => row.id === id));
  const storages = found.map((entry) => entry?.storage_id ?? NO_STORAGE);
  const context = createPermissionContext(caller.authority, { app: FILES_APP_ID, db, signal: caller.signal });
  // One statement reads the levels of all storages; the context keeps them for the answers below.
  await context.requireMany(storageGrant, storages, "read");
  const entries: TreeEntry[] = [];
  for (const [index, { minimum }] of wanted.entries()) {
    const entry = found[index];
    const storage = storages[index] ?? NO_STORAGE;
    if (!entry || !(await context.require(storageGrant, storage, "read")).ok) return refuse(caller.locale, "NOT_FOUND");
    if (!(await context.require(storageGrant, storage, minimum)).ok) return refuse(caller.locale, "FORBIDDEN");
    entries.push(entry);
  }
  return ok(entries);
};

/** Reads once more, right before a change is stored, whether the caller gets in and has the permission in the storages that `requireEntries` found. */
export const requireStillAllowed = async (
  caller: StorageCaller,
  storages: readonly { storageId: string; minimum: StorageLevel }[],
  db: typeof sql,
): Promise<Result<void>> => {
  const admitted = await caller.stillAdmitted(db);
  if (!admitted.ok) return admitted;
  const context = createPermissionContext(caller.authority, { app: FILES_APP_ID, db, signal: caller.signal });
  await context.requireMany(
    storageGrant,
    storages.map(({ storageId }) => storageId),
    "read",
  );
  for (const { storageId, minimum } of storages) {
    if (!(await context.require(storageGrant, storageId, "read")).ok) return refuse(caller.locale, "NOT_FOUND");
    if (!(await context.require(storageGrant, storageId, minimum)).ok) return refuse(caller.locale, "FORBIDDEN");
  }
  return ok();
};

/** The most this credential may do in Files, whatever its account may do. */
export const credentialLevel = (authority: RequestAuthority): PermissionLevel => actorCredentialScopeCeiling(authority, FILES_APP_ID);

/** The person whose My files a caller has: the person behind a session or a delegated credential, nobody for an account of its own. */
export const personOf = (authority: RequestAuthority): string | null =>
  authority.accessSubject.type === "user" ? authority.accessSubject.userId : null;

/** Whether the caller still administers this installation, held until the transaction ends. */
export const isAdministrator = async (authority: RequestAuthority, tx: typeof sql): Promise<boolean> => {
  const user = userFromActor(authority.actor);
  if (!user || credentialLevel(authority) !== "admin") return false;
  return accounts.users.hasInstallationAdminInTransaction(authority.actor.kind === "user" ? authority.actor : { kind: "user", user }, tx);
};

/**
 * Whether the account may see what only administrators see: name and managers of every storage. It opens no storage.
 * A change asks `isAdministrator` in its transaction instead.
 */
export const requireAdministrator = ({ authority, locale }: Pick<StorageCaller, "authority" | "locale">): Result<void> =>
  userFromActor(authority.actor)?.roles.includes("admin") && credentialLevel(authority) !== "none"
    ? ok()
    : refuse(locale, "ONLY_ADMINISTRATORS");

/**
 * Whether the credential of the account may do something in Files. Whether the account may use the application was
 * decided before, by its access rule.
 */
export const requireCaller = ({ authority, locale }: Pick<StorageCaller, "authority" | "locale">): Result<void> => {
  const { actor } = authority;
  const known = actor.kind === "user" || actor.delegatedUser !== null || serviceAccountUsesOwnGrants(actor.serviceAccount.kind);
  return known && credentialLevel(authority) !== "none" ? ok() : refuse(locale, "CREDENTIAL_TOO_SMALL");
};

export const admitCaller: MiddlewareHandler<AuthContext> = auth.readOnlyMiddleware(async (c, next) => {
  const admitted = requireCaller({ authority: auth.getAuthority(c), locale: getLocale(c) });
  if (!admitted.ok) return respond(c, admitted);
  await next();
});

export const callerOf = <E extends AuthContext>(c: Context<E>): StorageCaller => {
  const [authority, locale, signal] = [auth.getAuthority(c), getLocale(c), c.req.raw.signal];
  return {
    authority,
    locale,
    signal,
    async stillAdmitted(tx) {
      if (!(await isRequestCredentialCurrent(c, { db: tx }))) return refuse(locale, "SIGNED_OUT");
      return (await canUseApp(authority, app.meta, { db: tx, signal })) ? ok() : refuse(locale, "NO_ACCESS");
    },
  };
};
