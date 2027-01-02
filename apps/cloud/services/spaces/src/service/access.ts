import { sql } from "@k2b/cloud";
import type { ResourcePrincipal, ServiceAccountCredential } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
import {
  type AccessPrincipalColumns,
  type AccessSubject,
  accessAtRest,
  actorCredentialScopeCeiling,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  type CodeAccountDisplayContext,
  codeAccountPresenter,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type RequestAuthority,
  type ResourceAccessAdapter,
  renewAccess,
  requestCaller,
  serviceAccountOwnerWordSql,
  updateAccess,
} from "@k2b/cloud/server";
import { accounts, audit, isCodeAccount, serviceAccountCredentials } from "@k2b/cloud/services";
import { type ResourceReader, resolveResourceReaders } from "@k2b/cloud/services/identity";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL, SQLQuery } from "bun";
import type { AccessEntry } from "../contracts";
import { isSpaceResourceId, SPACE_RESOURCE_TYPE, SPACES_APP_ID, spaceObjects, spacePermissions, spaceRule } from "../permissions";
import { publishSpaceChange, spacesLive } from "./live";

// ==========================
// Space Access Adapter
// ==========================

type DbSpaceAccess = {
  access_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  service_account_kind: AccessEntry["serviceAccountKind"] | null;
  user_display_name: string | null;
  user_uid: string | null;
  user_avatar_hash: string | null;
  group_name: string | null;
  service_account_name: string | null;
  service_account_title: string | null;
  service_account_handle: string | null;
  service_account_status: string | null;
  service_account_owner_name: string | null;
  service_account_owner: AccessEntry["serviceAccountOwner"] | null;
  at_rest: boolean;
};

export { isSpaceResourceId, SPACE_RESOURCE_TYPE, SPACES_APP_ID };

export type SpaceApiKey = ServiceAccountCredential & {
  permission: PermissionLevel;
};

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  none: 0,
  read: 1,
  write: 2,
  admin: 3,
};

const permissionFromScopes = (scopes: readonly string[] | null): PermissionLevel => {
  // The key has no limit of its own, only the access of its account counts.
  if (scopes === null || scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

const minPermission = (a: PermissionLevel, b: PermissionLevel): PermissionLevel => (PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b);

export const resolveSpaceApiKeyPermission = (accessPermission: PermissionLevel, credentialScopes: string[] | null): PermissionLevel => {
  return minPermission(accessPermission, permissionFromScopes(credentialScopes));
};

/** Request callers are reauthorized after acquiring the resource lock. Omitted only by trusted initialization/key/adapter paths. */
export type SpaceAccessCaller = RequestAuthority & {
  locale?: string;
  authority?: "grant" | "administration";
};

const authorizeAccessMutation = async (spaceId: string, caller: SpaceAccessCaller | undefined, db: SQL): Promise<string | null> => {
  if (!caller) return spaceId;
  if (caller.actor.kind === "service_account" && isCodeAccount(caller.actor.serviceAccount)) return null;
  const user = requestCaller(caller).person;
  if (caller.authority === "administration") {
    const allowed =
      user &&
      hasRole(user, "admin") &&
      (await accounts.users.hasInstallationAdminInTransaction(caller.actor.kind === "user" ? caller.actor : { kind: "user", user }, db));
    return allowed ? spaceId : null;
  }
  const access = await spacePermissions(caller, { db }).require(spaceRule, spaceId, "admin");
  return access.ok ? authorizedId(access.data, spaceRule, "admin") : null;
};

const accessRow = (): AccessPrincipalColumns & { permission: SQLQuery } => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});

/**
 * Canonical principal predicate for joined `auth.access a` rows. A query that needs more than read takes the level from
 * `buildSpacePermission()`, never from the row.
 */
export const buildSpacePrincipalCondition = (subject: AccessSubject) => buildAccessPrincipalCondition({ subject, columns: accessRow() });

/** The level that a matching `auth.access a` row gives the subject. */
export const buildSpacePermission = (subject: AccessSubject) => buildAccessPrincipalPermission({ subject, columns: accessRow() });

/**
 * List all access entries for a space with resolved display names.
 */
export const listSpaceAccess = async (spaceId: string, db: SQL = sql, display: CodeAccountDisplayContext = {}): Promise<AccessEntry[]> => {
  const rows = await db<DbSpaceAccess[]>`
    SELECT
      a.id as access_id,
      a.user_id,
      a.group_id,
      a.service_account_id,
      a.authenticated_only,
      a.permission,
      a.created_at,
      account.kind AS service_account_kind,
      u.display_name AS user_display_name,
      u.uid AS user_uid,
      u.avatar_hash AS user_avatar_hash,
      g.name AS group_name,
      account.name AS service_account_name,
      account.title AS service_account_title, account.handle AS service_account_handle, account.status AS service_account_status,
      COALESCE(NULLIF(owner.display_name, ''), owner.uid) AS service_account_owner_name,
      ${serviceAccountOwnerWordSql(sql`account`)} AS service_account_owner,
      ${accessAtRest()} AS at_rest
    FROM spaces.space_access sa
    JOIN auth.access a ON sa.access_id = a.id
    LEFT JOIN auth.service_accounts account ON account.id = a.service_account_id
    LEFT JOIN auth.users owner ON owner.id = account.owned_by_user_id
    LEFT JOIN auth.users u ON u.id = a.user_id
    LEFT JOIN auth.groups g ON g.id = a.group_id
    WHERE sa.space_id = ${spaceId}::uuid
    ORDER BY
      CASE
        WHEN a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false THEN 4
        WHEN a.authenticated_only THEN 3
        WHEN a.group_id IS NOT NULL THEN 2
        WHEN a.service_account_id IS NOT NULL THEN 2
        ELSE 1
      END,
      a.created_at
  `;

  const entries: AccessEntry[] = rows.map((row) => ({
    id: row.access_id,
    principal: row.user_id
      ? { type: "user" as const, userId: row.user_id }
      : row.group_id
        ? { type: "group" as const, groupId: row.group_id }
        : row.service_account_id
          ? { type: "service_account" as const, serviceAccountId: row.service_account_id }
          : row.authenticated_only
            ? { type: "authenticated" as const }
            : { type: "public" as const },
    permission: row.permission,
    ...(row.at_rest ? { atRest: true as const } : {}),
    createdAt: row.created_at.toISOString(),
    serviceAccountKind: row.service_account_kind ?? undefined,
    serviceAccountOwner: row.service_account_owner ?? undefined,
    displayName: row.user_id
      ? row.user_display_name || row.user_uid || undefined
      : row.group_id
        ? row.group_name || undefined
        : row.service_account_name || undefined,
    ...(row.user_id ? { avatarHash: row.user_avatar_hash } : {}),
    ...(row.service_account_owner_name ? { serviceAccountOwnerName: row.service_account_owner_name } : {}),
  }));

  const presentCode = codeAccountPresenter(display);
  return Promise.all(
    entries.map(async (entry, index) => {
      const row = rows[index]!;
      return row.service_account_kind === "code"
        ? {
            ...entry,
            ...(await presentCode({
              name: row.service_account_name ?? "",
              title: row.service_account_title,
              status: row.service_account_status ?? "active",
              handle: row.service_account_handle,
            })),
          }
        : entry;
    }),
  );
};

/**
 * Add an access entry to a space.
 */
export const addSpaceAccess = async (spaceId: string, accessId: string): Promise<Result<void>> => {
  try {
    const result = await sql.begin(async (tx): Promise<Result<void>> => {
      // Code manager checks hold a shared target lock until their write completes.
      if (!(await lockAccessMutationAuthority({ subject: null, accessId }, tx))) return fail(err.forbidden("Access denied"));
      const [resource] = await tx`SELECT id FROM spaces.spaces WHERE id = ${spaceId}::uuid FOR UPDATE`;
      if (!resource) return fail(err.notFound("Space"));
      await tx`
        INSERT INTO spaces.space_access (space_id, access_id)
        VALUES (${spaceId}::uuid, ${accessId}::uuid)
      `;
      await publishSpaceChange(tx, { type: "access.changed", spaceId });
      return ok();
    });
    if (result.ok) spacesLive.wake();
    return result;
  } catch (e: unknown) {
    const error = e as { code?: string };
    if (error.code === "23505") {
      // unique_violation
      return fail(err.conflict("Access entry already exists"));
    }
    if (error.code === "23503") {
      // foreign_key_violation
      return fail(err.notFound("Space or access entry"));
    }
    throw e;
  }
};

/**
 * Remove an access entry from a space.
 * Also deletes the auth.access entry (CASCADE will handle junction).
 */
export const removeSpaceAccess = (spaceId: string, accessId: string): Promise<Result<void>> => revokeSpaceAccess({ spaceId, accessId });

/**
 * Count access entries for a space.
 */
export const countSpaceAccess = async (spaceId: string): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int as count
    FROM spaces.space_access
    WHERE space_id = ${spaceId}::uuid
  `;
  return row?.count ?? 0;
};

/** The person behind a request, for the audit log. */
const auditPerson = (caller: SpaceAccessCaller) => ({ userId: requestCaller(caller).person?.id });

/** Every entry of a Space. Nothing passes entries down to it. */
const resourceAccessOf = (spaceId: string) => ({
  own: sql`SELECT access_id FROM spaces.space_access WHERE space_id = ${spaceId}::uuid`,
  inherited: null,
});

/** The Space under the name that this account carries, if it belongs to the Space, and otherwise under its public ID. */
const objectFor = async (space: { id: string; shortId: string }, serviceAccountId: string | null, db: SQL) => {
  const [current, ...others] = spaceObjects(space);
  if (!serviceAccountId) return current;
  const [account] = await db<{ type: string; id: string }[]>`
    SELECT owned_by_type AS type, owned_by_id AS id FROM auth.service_accounts WHERE id = ${serviceAccountId}::uuid
  `;
  return others.find((object) => object.type === account?.type && object.id === account.id) ?? current;
};

const accountOf = (principal: Principal) => (principal.type === "service_account" ? principal.serviceAccountId : null);

const lockSpace = async (spaceId: string, db: SQL) => {
  const [space] = await db<{ id: string; shortId: string }[]>`
    SELECT id, short_id AS "shortId" FROM spaces.spaces WHERE id = ${spaceId}::uuid FOR UPDATE
  `;
  return space;
};

/** Serialize grant mutations on the resource, then check the caller and the remaining managers. */
const mutateSpaceAccess = async (params: {
  spaceId: string;
  accessId: string;
  permission?: PermissionLevel;
  caller?: SpaceAccessCaller;
}): Promise<Result<void>> => {
  const { spaceId: requestedId, accessId, caller } = params;
  const result = await sql.begin(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller?.accessSubject ?? null, accessId }, tx)))
      return fail(err.forbidden("Access denied"));
    const resource = await lockSpace(requestedId, tx);
    if (!resource) return fail(err.notFound("Space"));
    const spaceId = await authorizeAccessMutation(requestedId, caller, tx);
    if (!spaceId) return fail(err.forbidden("Access denied"));
    const before = await listSpaceAccess(spaceId, tx);
    const current = before.find((entry) => entry.id === accessId);
    if (!current) return fail(err.notFound("Access entry for this space"));
    const permission = params.permission;
    const after =
      permission === undefined
        ? before.filter((entry) => entry.id !== accessId)
        : before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: caller?.locale });
    if (!guarded.ok) return guarded;
    if (after.length === 0) return fail(err.badInput("Cannot remove the last access entry"));
    const changed =
      params.permission === undefined
        ? await deleteAccess({ id: accessId }, tx)
        : await updateAccess(
            { id: accessId, permission: params.permission, object: await objectFor(resource, accountOf(current.principal), tx) },
            tx,
          );
    if (changed.ok) {
      if (caller)
        await audit.record(
          {
            action: params.permission === undefined ? "spaces.access.revoke" : "spaces.access.update",
            outcome: "allowed",
            actor: auditPerson(caller),
            target: { type: "space", id: spaceId },
            metadata: { accessId },
          },
          tx,
        );
      await publishSpaceChange(tx, { type: "access.changed", spaceId });
    }
    return changed;
  });
  if (result.ok) spacesLive.wake();
  return result;
};

export const revokeSpaceAccess = (params: { spaceId: string; accessId: string; caller?: SpaceAccessCaller }): Promise<Result<void>> =>
  mutateSpaceAccess(params);

export const updateSpaceAccessPermission = (params: {
  spaceId: string;
  accessId: string;
  permission: PermissionLevel;
  caller?: SpaceAccessCaller;
}): Promise<Result<void>> => mutateSpaceAccess(params);

const grantedLevels = (spaceId: string, subjects: readonly AccessSubject[]): Promise<PermissionLevel[]> =>
  getEffectivePermissions({
    accessIds: sql`SELECT access_id FROM spaces.space_access WHERE space_id = ${spaceId}::uuid`,
    subjects: [...subjects],
  });

/**
 * The permission of each request actor on one Space, with one query for all of their grants: the lower of the entries of
 * the Space and of what the sign-in allows. Global roles grant nothing. This projection batches live channel readers.
 */
export const getActorsSpacePermissions = async (
  spaceId: string,
  readers: readonly { actor: RequestActor; subject: AccessSubject }[],
): Promise<PermissionLevel[]> => {
  const granted = await grantedLevels(
    spaceId,
    readers.map((reader) => reader.subject),
  );
  return readers.map(({ actor }, position) =>
    minPermission(granted[position] ?? "none", actorCredentialScopeCeiling(actor, SPACES_APP_ID)),
  );
};

/**
 * Create a new access entry and add it to a space.
 * Combined operation for convenience.
 */
export const grantSpaceAccess = async (params: {
  spaceId: string;
  principal: Principal;
  permission: PermissionLevel;
  caller?: SpaceAccessCaller;
}): Promise<Result<AccessEntry>> => {
  const { spaceId: requestedId, principal, permission } = params;
  const result = await sql.begin(async (tx): Promise<Result<{ spaceId: string; accessId: string }>> => {
    if (!(await lockAccessMutationAuthority({ subject: params.caller?.accessSubject ?? null, principal }, tx)))
      return fail(err.forbidden("Access denied"));
    const resource = await lockSpace(requestedId, tx);
    if (!resource) return fail(err.notFound("Space"));
    const spaceId = await authorizeAccessMutation(requestedId, params.caller, tx);
    if (!spaceId) return fail(err.forbidden("Access denied"));
    const known = (await listSpaceAccess(spaceId, tx)).find(({ principal: existing }) => {
      switch (principal.type) {
        case "user":
          return existing.type === "user" && existing.userId === principal.userId;
        case "group":
          return existing.type === "group" && existing.groupId === principal.groupId;
        case "service_account":
          return existing.type === "service_account" && existing.serviceAccountId === principal.serviceAccountId;
        default:
          return existing.type === principal.type;
      }
    });
    // Only its owner adds the account of a person.
    const ownAccount = { resourceAccess: resourceAccessOf(spaceId), requestedBy: params.caller?.accessSubject ?? null };
    let accessId = known?.id;
    if (accessId) {
      // When they add it again, that wakes its entry at rest. Any other entry stands already.
      const renewed = known?.atRest
        ? await renewAccess({ id: accessId, permission, ...ownAccount }, tx)
        : fail({ code: "CONFLICT", message: "This principal already has access to this space", status: 409 });
      if (!renewed.ok) return renewed;
    } else {
      const object = await objectFor(resource, accountOf(principal), tx);
      const created = await createAccess({ principal, permission, ...ownAccount, object }, tx);
      if (!created.ok) return created;
      accessId = created.data.id;
      await tx`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${accessId}::uuid)`;
    }
    if (params.caller)
      await audit.record(
        {
          action: "spaces.access.grant",
          outcome: "allowed",
          actor: auditPerson(params.caller),
          target: { type: "space", id: spaceId },
          metadata: { accessId, permission },
        },
        tx,
      );
    await publishSpaceChange(tx, { type: "access.changed", spaceId });
    return ok({ spaceId, accessId });
  });
  if (!result.ok) return result;
  spacesLive.wake();
  const created = (
    await listSpaceAccess(result.data.spaceId, sql, {
      canManageTarget: Boolean(params.caller && params.caller.authority !== "administration"),
      cloudAdmin: params.caller ? requestCaller(params.caller).person?.roles.includes("admin") : false,
      locale: params.caller?.locale,
    })
  ).find((entry) => entry.id === result.data.accessId);
  return created ? ok(created) : fail(err.internal("Failed to retrieve created access entry"));
};

export const ensureSpaceServiceAccountAccess = async (params: {
  spaceId: string;
  serviceAccountId: string;
  permission: Exclude<PermissionLevel, "none">;
}): Promise<Result<AccessEntry>> => {
  const entries = await listSpaceAccess(params.spaceId);
  const existing = entries.find(
    (entry) => entry.principal.type === "service_account" && entry.principal.serviceAccountId === params.serviceAccountId,
  );

  if (!existing) {
    return grantSpaceAccess({
      spaceId: params.spaceId,
      principal: { type: "service_account", serviceAccountId: params.serviceAccountId },
      permission: params.permission,
    });
  }

  if (existing.permission === params.permission) return ok(existing);

  const updated = await updateSpaceAccessPermission({ spaceId: params.spaceId, accessId: existing.id, permission: params.permission });
  if (!updated.ok) return fail(updated.error);

  return ok({ ...existing, permission: params.permission });
};

export const listSpaceApiKeys = async (spaceId: string): Promise<SpaceApiKey[]> => {
  const [keys, accessEntries] = await Promise.all([
    serviceAccountCredentials.listOverview({
      pagination: { page: 1, perPage: 500 },
      filter: {
        serviceAccountKind: "resource_bound",
        credentialStatus: "active",
        appId: SPACES_APP_ID,
        resourceType: SPACE_RESOURCE_TYPE,
        resourceId: spaceId,
      },
    }),
    listSpaceAccess(spaceId),
  ]);

  const permissionByServiceAccountId = new Map(
    accessEntries
      .filter((entry) => entry.principal.type === "service_account")
      .map((entry) => [(entry.principal as { type: "service_account"; serviceAccountId: string }).serviceAccountId, entry.permission]),
  );

  return keys.items.map((item) => {
    const accessPermission = permissionByServiceAccountId.get(item.serviceAccount.id) ?? "none";
    const permission = resolveSpaceApiKeyPermission(accessPermission, item.scopes);
    const { serviceAccount: _serviceAccount, owner: _owner, ...credential } = item;
    return { ...credential, scopes: item.scopes ?? [], permission };
  });
};

/**
 * ResourceAccessAdapter implementation for spaces.
 */
export const spaceAccessAdapter: ResourceAccessAdapter = {
  list: listSpaceAccess,
  add: addSpaceAccess,
  remove: removeSpaceAccess,
  count: countSpaceAccess,
};

/** What the entries of a Space give each account now, for readers without a sign-in, such as those of a stored resource. */
export const getResourceSpacePermissions = async (spaceId: string, readers: readonly ResourceReader[]): Promise<PermissionLevel[]> => {
  return grantedLevels(
    spaceId,
    readers.map((reader) => reader.subject),
  );
};

export const readableSpacePrincipals = async (spaceId: string, principals: readonly ResourcePrincipal[]): Promise<ResourcePrincipal[]> => {
  const readers = await resolveResourceReaders(principals);
  const permissions = await getResourceSpacePermissions(spaceId, readers);
  return readers.filter((_, index) => permissions[index] !== "none").map((reader) => reader.principal);
};
