import { busyOnLockConflict, sql } from "@k2b/cloud";
import type { CloudResourceRef, ResourcePrincipal, ServiceAccountCredential } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  type AccessPrincipalColumns,
  type AccessSubject,
  accessAtRest,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  type CodeAccountDisplayContext,
  createAccess,
  createPermissionContext,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  type RequestAuthority,
  renewAccess,
  requestCaller,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import { accounts, escapeLikePattern, type ServiceAccountKind, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { type ResourceReader, resolveResourceReaders } from "@k2b/cloud/services/identity";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL, SQLQuery, TransactionSQL } from "bun";
import { type NotebookMinimum, type NotebookPermissions, notebookGrant, notebookMember } from "../permissions";
import { resolveNotebookApiKeyPermission } from "./api-key-permissions";
import { invalidated, workspaceTransaction } from "./workspace-events";

// ==========================
// Notebook Access Adapter
// ==========================

type DbNotebookAccess = {
  access_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  user_display_name: string | null;
  user_uid: string | null;
  user_avatar_hash: string | null;
  group_name: string | null;
  service_account_kind: ServiceAccountKind | null;
  at_rest: boolean;
};

export const NOTEBOOKS_APP_ID = "notebooks";
export const NOTEBOOK_RESOURCE_TYPE = "notebook";
/**
 * The notebook as Cloud names it for its service accounts: by its short ID. An account can still carry the UUID until
 * Notebooks takes it over, so the end of a notebook and "Manage" at its own notebook go by both. Only here.
 */
export const notebookObjects = (notebook: { id: string; shortId: string }): readonly [CloudResourceRef, CloudResourceRef] => {
  const type = `${NOTEBOOKS_APP_ID}.${NOTEBOOK_RESOURCE_TYPE}`;
  return [
    { type, id: notebook.shortId },
    { type, id: notebook.id },
  ];
};

/** The notebook under the name that this service account carries, so that the account of a notebook can manage it. */
const notebookObjectFor = async (
  notebook: { id: string; shortId: string },
  principal: Principal | undefined,
  db: SQL,
): Promise<CloudResourceRef> => {
  const [object, before] = notebookObjects(notebook);
  const account = principal?.type === "service_account" ? await serviceAccounts.get({ id: principal.serviceAccountId }, db) : null;
  return account?.owner?.kind === "resource" && account.owner.ref.id === before.id ? before : object;
};

/** The entries of the notebook. Notebooks inherit none. */
const resourceAccessOf = (notebookId: string) => ({
  own: sql`SELECT access_id FROM notebooks.notebook_access WHERE notebook_id = ${notebookId}::uuid`,
  inherited: null,
});

export type NotebookApiKey = ServiceAccountCredential & {
  permission: PermissionLevel;
};

/** Request callers are reauthorized after acquiring the resource lock. Omitted only by trusted initialization/key/adapter paths. */
export type NotebookAccessCaller = RequestAuthority & { locale?: string };

const authorizeAccessMutation = async (notebookId: string, caller: NotebookAccessCaller | undefined, db: SQL): Promise<boolean> => {
  if (!caller) return true;
  const user = requestCaller(caller).person;
  if (
    user &&
    hasRole(user, "admin") &&
    (await accounts.users.hasInstallationAdminInTransaction(caller.actor.kind === "user" ? caller.actor : { kind: "user", user }, db))
  )
    return true;
  const admitted = await createPermissionContext(caller, { app: NOTEBOOKS_APP_ID, db }).require(notebookGrant, notebookId, "admin");
  return admitted.ok && authorizedId(admitted.data, notebookGrant, "admin") === notebookId;
};

type NotebookReader = { userId?: string | null; serviceAccountId?: string | null };
const readerGrant = (
  params: NotebookReader,
): { subject: AccessSubject | null; columns: AccessPrincipalColumns & { permission: SQLQuery } } => ({
  subject: params.userId
    ? { type: "user", userId: params.userId }
    : params.serviceAccountId
      ? { type: "service_account", serviceAccountId: params.serviceAccountId }
      : null,
  columns: {
    userId: sql`a.user_id`,
    groupId: sql`a.group_id`,
    serviceAccountId: sql`a.service_account_id`,
    authenticatedOnly: sql`a.authenticated_only`,
    basisId: sql`a.basis_id`,
    basisInherited: sql`a.basis_inherited`,
    permission: sql`a.permission`,
  },
});

/** A query that needs more than read takes the level from `buildNotebookPermission()`, never from the row. */
export const buildNotebookVisibleAccessCondition = (params: NotebookReader) =>
  sql`${buildAccessPrincipalCondition(readerGrant(params))} AND a.permission <> 'none'`;

/** The level that a matching `auth.access a` row gives the reader. */
export const buildNotebookPermission = (params: NotebookReader) => buildAccessPrincipalPermission(readerGrant(params));

const mapAccessRow = (row: DbNotebookAccess): AccessEntry => {
  const principal: AccessEntry["principal"] = row.user_id
    ? { type: "user", userId: row.user_id }
    : row.group_id
      ? { type: "group", groupId: row.group_id }
      : row.service_account_id
        ? { type: "service_account", serviceAccountId: row.service_account_id }
        : row.authenticated_only
          ? { type: "authenticated" }
          : { type: "public" };

  return {
    id: row.access_id,
    principal,
    permission: row.permission,
    createdAt: row.created_at.toISOString(),
    ...(principal.type === "user" ? { avatarHash: row.user_avatar_hash } : {}),
    serviceAccountKind: row.service_account_kind ?? undefined,
    ...(row.at_rest ? { atRest: true as const } : {}),
  };
};

/**
 * List all access entries for a notebook with resolved display names.
 */
export const listNotebookAccess = async (
  notebookId: string,
  db: SQL = sql,
  display: CodeAccountDisplayContext = {},
): Promise<AccessEntry[]> => {
  const result = await listNotebookAccessPage({ notebookId, display }, db);
  return result.items;
};

type NotebookAccessQuery = {
  notebookId: string;
  display?: CodeAccountDisplayContext;
  query?: string;
  principalType?: AccessEntry["principal"]["type"];
  pagination?: { limit: number; offset: number };
};

/** List access entries with SQL-side filtering and pagination, then resolve presentation. */
export const listNotebookAccessPage = async (
  config: NotebookAccessQuery,
  db: SQL = sql,
): Promise<{ items: AccessEntry[]; total: number }> => {
  const page = await readNotebookAccessPage(config, db);
  return { ...page, items: await resolveDisplayNames(page.items, config.display) };
};

// Mutation checks stay on their transaction connection and never wait for presentation.
const readNotebookAccessPage = async (config: NotebookAccessQuery, db: SQL): Promise<{ items: AccessEntry[]; total: number }> => {
  const query = config.query?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${escapeLikePattern(query)}%` : null;
  const principalType = config.principalType;
  const principalCondition =
    principalType === undefined
      ? sql`true`
      : principalType === "user"
        ? sql`a.user_id IS NOT NULL`
        : principalType === "group"
          ? sql`a.group_id IS NOT NULL`
          : principalType === "service_account"
            ? sql`a.service_account_id IS NOT NULL`
            : principalType === "authenticated"
              ? sql`a.authenticated_only = true`
              : sql`a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false`;

  const baseQuery = sql`
    FROM notebooks.notebook_access na
    JOIN auth.access a ON na.access_id = a.id
    LEFT JOIN auth.users u ON u.id = a.user_id
    LEFT JOIN auth.groups g ON g.id = a.group_id
    LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
    WHERE na.notebook_id = ${config.notebookId}::uuid
      AND ${principalCondition}
      AND (
        ${pattern}::text IS NULL
        OR LOWER(COALESCE(u.display_name, u.uid, '')) LIKE ${pattern}
        OR LOWER(COALESCE(g.name, '')) LIKE ${pattern}
        OR LOWER(COALESCE(sa.name, '')) LIKE ${pattern}
        OR LOWER(COALESCE(a.user_id::text, '')) LIKE ${pattern}
        OR LOWER(COALESCE(a.service_account_id::text, '')) LIKE ${pattern}
        OR (a.authenticated_only = true AND 'all users incl guests authenticated' LIKE ${pattern})
        OR (
          a.user_id IS NULL
          AND a.group_id IS NULL
          AND a.service_account_id IS NULL
          AND a.authenticated_only = false
          AND 'public' LIKE ${pattern}
        )
      )
  `;

  const rows =
    config.pagination === undefined
      ? await db<DbNotebookAccess[]>`
          SELECT
            a.id as access_id,
            a.user_id,
            a.group_id,
            a.service_account_id,
            a.authenticated_only,
            a.permission,
            a.created_at,
            u.display_name AS user_display_name,
            u.uid AS user_uid,
            u.avatar_hash AS user_avatar_hash,
            g.name AS group_name,
            sa.kind AS service_account_kind,
            ${accessAtRest()} AS at_rest
          ${baseQuery}
          ORDER BY
            CASE
              WHEN a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false THEN 4
              WHEN a.authenticated_only THEN 3
              WHEN a.group_id IS NOT NULL THEN 2
              WHEN a.service_account_id IS NOT NULL THEN 2
              ELSE 1
            END,
            a.created_at
        `
      : await db<DbNotebookAccess[]>`
          SELECT
            a.id as access_id,
            a.user_id,
            a.group_id,
            a.service_account_id,
            a.authenticated_only,
            a.permission,
            a.created_at,
            u.display_name AS user_display_name,
            u.uid AS user_uid,
            u.avatar_hash AS user_avatar_hash,
            g.name AS group_name,
            sa.kind AS service_account_kind,
            ${accessAtRest()} AS at_rest
          ${baseQuery}
          ORDER BY
            CASE
              WHEN a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false THEN 4
              WHEN a.authenticated_only THEN 3
              WHEN a.group_id IS NOT NULL THEN 2
              WHEN a.service_account_id IS NOT NULL THEN 2
              ELSE 1
            END,
            a.created_at
          LIMIT ${config.pagination.limit}
          OFFSET ${config.pagination.offset}
        `;

  const [countRow] = await db<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    ${baseQuery}
  `;

  return {
    items: rows.map(mapAccessRow),
    total: countRow?.count ?? 0,
  };
};

/**
 * For every change of who has access. It holds the account first and then waits for the notebook, while the deletion of a
 * notebook holds the notebook and then waits for its accounts. When PostgreSQL ends one of them, the person can try again.
 */
const accessTransaction: typeof workspaceTransaction = (run, database) => busyOnLockConflict(() => workspaceTransaction(run, database));

/**
 * Add an access entry to a notebook.
 */
export const addNotebookAccess = async (notebookId: string, accessId: string): Promise<Result<void>> => {
  try {
    await accessTransaction(async (tx) => {
      await tx`
      INSERT INTO notebooks.notebook_access (notebook_id, access_id)
      VALUES (${notebookId}::uuid, ${accessId}::uuid)
    `;
      await invalidated({ notebookId, reason: "permissions", scopes: ["permissions"] }, tx);
    });
    return ok();
  } catch (e: unknown) {
    const error = e as { code?: string };
    if (error.code === "23505") {
      return fail(err.conflict("Access entry already exists"));
    }
    if (error.code === "23503") {
      return fail(err.notFound("Notebook or access entry"));
    }
    throw e;
  }
};

/**
 * Remove an access entry from a notebook.
 * Also deletes the auth.access entry (CASCADE will handle junction).
 */
export const removeNotebookAccess = (notebookId: string, accessId: string): Promise<Result<void>> =>
  revokeNotebookAccess({ notebookId, accessId });

/**
 * Count access entries for a notebook.
 */
export const countNotebookAccess = async (notebookId: string): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int as count
    FROM notebooks.notebook_access
    WHERE notebook_id = ${notebookId}::uuid
  `;
  return row?.count ?? 0;
};

const lockNotebook = async (notebookId: string, tx: TransactionSQL) => {
  const [row] = await tx<{ id: string; shortId: string }[]>`
    SELECT id, short_id AS "shortId" FROM notebooks.notebooks WHERE id = ${notebookId}::uuid FOR UPDATE`;
  return row ?? null;
};

/** Serialize grant mutations on the resource, then check the caller and the remaining managers. */
const mutateNotebookAccess = async (params: {
  notebookId: string;
  accessId: string;
  permission?: PermissionLevel;
  caller?: NotebookAccessCaller;
}): Promise<Result<void>> => {
  const result = await accessTransaction(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: params.caller?.accessSubject ?? null, accessId: params.accessId }, tx)))
      return fail(err.forbidden("Access denied"));
    const resource = await lockNotebook(params.notebookId, tx);
    if (!resource) return fail(err.notFound("Notebook"));
    const before = (await readNotebookAccessPage({ notebookId: params.notebookId }, tx)).items;
    if (!(await authorizeAccessMutation(params.notebookId, params.caller, tx))) return fail(err.forbidden("Access denied"));
    const entry = before.find(({ id }) => id === params.accessId);
    if (!entry) return fail(err.notFound("Access entry for this notebook"));
    const permission = params.permission;
    const after =
      permission === undefined
        ? before.filter((entry) => entry.id !== params.accessId)
        : before.map((entry) => (entry.id === params.accessId ? { ...entry, permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: params.caller?.locale });
    if (!guarded.ok) return guarded;
    if (after.length === 0) return fail(err.badInput("Cannot remove the last access entry"));
    const changed =
      params.permission === undefined
        ? await deleteAccess({ id: params.accessId }, tx)
        : await updateAccess(
            { id: params.accessId, permission: params.permission, object: await notebookObjectFor(resource, entry.principal, tx) },
            tx,
          );
    if (changed.ok) await invalidated({ notebookId: params.notebookId, reason: "permissions", scopes: ["permissions"] }, tx);
    return changed;
  });
  return result;
};

export const revokeNotebookAccess = (params: {
  notebookId: string;
  accessId: string;
  caller?: NotebookAccessCaller;
}): Promise<Result<void>> => mutateNotebookAccess(params);

export const updateNotebookAccess = (params: {
  notebookId: string;
  accessId: string;
  permission: PermissionLevel;
  caller?: NotebookAccessCaller;
}): Promise<Result<void>> => mutateNotebookAccess(params);

/**
 * Get the effective permission level for an actor on a notebook.
 */
export const getNotebookPermission = async (params: {
  notebookId: string;
  permissions: NotebookPermissions;
  requiredLevel?: NotebookMinimum;
}): Promise<PermissionLevel> => {
  const { context, rule } = params.permissions;
  const minimum = params.requiredLevel ?? "read";
  const admitted = await context.require(rule, params.notebookId, minimum);
  return admitted.ok ? context.level(rule, authorizedId(admitted.data, rule, minimum)) : "none";
};

/** Public access alone never reveals the notebook's members. */
export const getNotebookMemberPermission = async (params: {
  notebookId: string;
  permissions: NotebookPermissions;
}): Promise<PermissionLevel> => {
  const { context } = params.permissions;
  const member = await context.require(notebookMember, params.notebookId, "read");
  return member.ok ? context.level(notebookMember, authorizedId(member.data, notebookMember, "read")) : "none";
};

/**
 * Writes who gets access, for every way of sharing a notebook. An account of a person with rights of its own can have an
 * entry at rest, because the person did not manage the notebook for a while. Sharing with it again renews that entry.
 */
const writeGrant = async (
  params: {
    notebook: { id: string; shortId: string };
    principal: Principal;
    permission: PermissionLevel;
    known?: AccessEntry;
    requestedBy: AccessSubject | null;
  },
  tx: TransactionSQL,
): Promise<Result<{ id: string }>> => {
  const { notebook, principal, permission, known } = params;
  const ownAccount = { resourceAccess: resourceAccessOf(notebook.id), requestedBy: params.requestedBy };
  if (known?.atRest) {
    const renewed = await renewAccess({ id: known.id, permission, ...ownAccount }, tx);
    return renewed.ok ? ok({ id: known.id }) : renewed;
  }
  if (known)
    return fail({
      code: "CONFLICT",
      message: "This principal already has access to this notebook",
      status: 409,
    });
  const created = await createAccess(
    { principal, permission, ...ownAccount, object: await notebookObjectFor(notebook, principal, tx) },
    tx,
  );
  if (!created.ok) return created;
  await tx`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${created.data.id}::uuid)`;
  return created;
};

/**
 * Create a new access entry and add it to a notebook.
 */
export const grantNotebookAccess = async (params: {
  notebookId: string;
  principal: Principal;
  permission: PermissionLevel;
  caller?: NotebookAccessCaller;
}): Promise<Result<AccessEntry>> => {
  const { notebookId, principal, permission } = params;
  const result = await accessTransaction(async (tx): Promise<Result<string>> => {
    if (!(await lockAccessMutationAuthority({ subject: params.caller?.accessSubject ?? null, principal }, tx)))
      return fail(err.forbidden("Access denied"));
    const resource = await lockNotebook(notebookId, tx);
    if (!resource) return fail(err.notFound("Notebook"));
    const before = (await readNotebookAccessPage({ notebookId }, tx)).items;
    if (!(await authorizeAccessMutation(notebookId, params.caller, tx))) return fail(err.forbidden("Access denied"));
    const known = before.find(({ principal: existing }) => {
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
    const written = await writeGrant(
      { notebook: resource, principal, permission, known, requestedBy: params.caller?.accessSubject ?? null },
      tx,
    );
    if (!written.ok) return written;
    await invalidated({ notebookId, reason: "permissions", scopes: ["permissions"] }, tx);
    return ok(written.data.id);
  });
  if (!result.ok) return result;
  const viewer = params.caller && requestCaller(params.caller).person;
  const created = (
    await listNotebookAccess(notebookId, sql, {
      canManageTarget: true,
      cloudAdmin: Boolean(viewer && hasRole(viewer, "admin")),
      locale: params.caller?.locale,
    })
  ).find((entry) => entry.id === result.data);
  return created ? ok(created) : fail(err.internal("Failed to retrieve created access entry"));
};

export const ensureNotebookServiceAccountAccess = async (params: {
  notebookId: string;
  serviceAccountId: string;
  permission: PermissionLevel;
}): Promise<Result<AccessEntry>> => {
  const entries = await listNotebookAccess(params.notebookId);
  const existing = entries.find(
    (entry) => entry.principal.type === "service_account" && entry.principal.serviceAccountId === params.serviceAccountId,
  );

  if (!existing) {
    return grantNotebookAccess({
      notebookId: params.notebookId,
      principal: { type: "service_account", serviceAccountId: params.serviceAccountId },
      permission: params.permission,
    });
  }

  if (existing.permission === params.permission) return ok(existing);

  const updated = await updateNotebookAccess({
    notebookId: params.notebookId,
    accessId: existing.id,
    permission: params.permission,
  });
  if (!updated.ok) return fail(updated.error);

  return ok({ ...existing, permission: params.permission });
};

export const listNotebookApiKeys = async (notebookId: string): Promise<NotebookApiKey[]> => {
  const [keys, accessEntries] = await Promise.all([
    (async () => {
      const items: Awaited<ReturnType<typeof serviceAccountCredentials.listOverview>>["items"] = [];
      let page = 1;
      let hasNext = true;

      while (hasNext) {
        const result = await serviceAccountCredentials.listOverview({
          pagination: { page, perPage: 500 },
          filter: {
            serviceAccountKind: "resource_bound",
            credentialStatus: "active",
            appId: NOTEBOOKS_APP_ID,
            resourceType: NOTEBOOK_RESOURCE_TYPE,
            resourceId: notebookId,
          },
        });
        items.push(...result.items);
        hasNext = result.hasNext;
        page += 1;
      }

      return items;
    })(),
    listNotebookAccess(notebookId),
  ]);

  const permissionByServiceAccountId = new Map(
    accessEntries
      .filter((entry) => entry.principal.type === "service_account")
      .map((entry) => [(entry.principal as { type: "service_account"; serviceAccountId: string }).serviceAccountId, entry.permission]),
  );

  return keys.map((item) => {
    const accessPermission = permissionByServiceAccountId.get(item.serviceAccount.id) ?? "none";
    const permission = resolveNotebookApiKeyPermission(accessPermission, item.scopes);
    const { serviceAccount: _serviceAccount, owner: _owner, ...credential } = item;
    return { ...credential, scopes: item.scopes ?? [], permission };
  });
};

/** Current grants of the accounts, independent of credential scopes. */
export const getResourceNotebookPermissions = (notebookId: string, readers: readonly ResourceReader[]): Promise<PermissionLevel[]> =>
  getEffectivePermissions({
    accessIds: sql`SELECT access_id FROM notebooks.notebook_access WHERE notebook_id = ${notebookId}::uuid`,
    subjects: readers.map((reader) => reader.subject),
  });

export const readableNotebookPrincipals = async (
  notebookId: string,
  principals: readonly ResourcePrincipal[],
): Promise<ResourcePrincipal[]> => {
  const readers = await resolveResourceReaders(principals);
  const permissions = await getResourceNotebookPermissions(notebookId, readers);
  return readers.filter((_, index) => permissions[index] !== "none").map((reader) => reader.principal);
};
