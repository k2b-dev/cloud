import { sql } from "@k2b/cloud";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  authorizedId,
  createPermissionContext,
  getLocale,
  grantRule,
  type PermissionLevel,
  type RequestAuthority,
  requestCaller,
  respond,
} from "@k2b/cloud/server";
import { accounts, isCodeAccount, isOrganizationAccount } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";

export const FILES_APP_ID = "files";

/** Who asks, with the credential they ask with. */
export type StorageCaller = { authority: RequestAuthority; locale: string; signal?: AbortSignal };
export type StorageLevel = Exclude<PermissionLevel, "none">;

/** The one answer for everything a caller may not know about. Never say more, such as that a storage is deleted. */
const unknownStorage = err.notFound("Storage");
export const storageNotFound = () => fail(unknownStorage);

/** No storage has it, because every ID is a random one. */
const NO_STORAGE = "00000000-0000-0000-0000-000000000000";
/** An ID that is none asks the database like every other, so that neither the answer nor the time tells them apart. */
export const canonicalId = (id: string) => (z.uuid().safeParse(id).success ? id.toLowerCase() : NO_STORAGE);

/**
 * The access list of a storage decides, and nothing else does: not the role of an administrator, and not who created the
 * storage. A deleted storage exists only for its managers. Keys bound to one resource are refused, because no storage
 * has such keys.
 */
const storageGrant = grantRule({
  name: "files.storage",
  canonicalize: canonicalId,
  accessIds: (id) => sql`
    SELECT link.access_id FROM files.storage_access link
    JOIN files.storages storage ON storage.id = link.storage_id
    JOIN auth.access entry ON entry.id = link.access_id
    WHERE link.storage_id = ${id}::uuid AND (storage.deleted_at IS NULL OR entry.permission = 'admin')`,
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
  const known = await context.require(storageGrant, id, "read", unknownStorage);
  if (!known.ok) return known;
  const allowed = await context.require(storageGrant, id, minimum);
  if (!allowed.ok) return allowed;
  const permission = await context.level(storageGrant, id);
  if (permission === "none") return storageNotFound();
  return ok({ id: authorizedId(allowed.data, storageGrant, minimum), permission });
};

/** The most this credential may do in Files, whatever its account may do. */
export const credentialLevel = (authority: RequestAuthority): PermissionLevel => actorCredentialScopeCeiling(authority, FILES_APP_ID);

/** The person whose My files a caller has: the person behind a session or a delegated credential, nobody for an account of its own. */
export const personOf = (authority: RequestAuthority): string | null =>
  authority.accessSubject.type === "user" ? authority.accessSubject.userId : null;

/** Whether the caller still administers this installation, held until the transaction ends. */
export const isAdministrator = async (authority: RequestAuthority, tx: typeof sql): Promise<boolean> => {
  const { person, credential } = requestCaller(authority);
  if (!person || credentialLevel(authority) !== "admin") return false;
  // The Cloud app on a phone never acts as an administrator.
  const session = credential?.kind === "mobile" ? { sessionKind: "app" as const } : {};
  return accounts.users.hasInstallationAdminInTransaction({ kind: "user", user: person, ...session }, tx);
};

/**
 * Whether the account may see what only administrators see: name and managers of every storage. It opens no storage.
 * A change asks `isAdministrator` in its transaction instead.
 */
export const requireAdministrator = (authority: RequestAuthority): Result<void> =>
  requestCaller(authority).person?.roles.includes("admin") && credentialLevel(authority) !== "none" ? ok() : fail(err.forbidden());

/**
 * Whether the credential of the account may do something in Files. Whether the account may use the application was
 * decided before, by its access rule.
 */
export const requireCaller = (authority: RequestAuthority): Result<void> => {
  const { actor } = authority;
  const known =
    requestCaller(authority).person !== null ||
    // `requestCaller` does not say who owns the account, so this reads the stored account of the request.
    (actor.kind === "service_account" && (isOrganizationAccount(actor.serviceAccount) || isCodeAccount(actor.serviceAccount)));
  return known && credentialLevel(authority) !== "none" ? ok() : fail(err.forbidden());
};

export const admitCaller: MiddlewareHandler<AuthContext> = auth.readOnlyMiddleware(async (c, next) => {
  const admitted = requireCaller(auth.getAuthority(c));
  if (!admitted.ok) return respond(c, admitted);
  await next();
});

export const callerOf = (c: Context<AuthContext>): StorageCaller => ({
  authority: auth.getAuthority(c),
  locale: getLocale(c),
  signal: c.req.raw.signal,
});
