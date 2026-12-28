import { sql } from "@k2b/cloud";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { CODE_LIST_MAX_ITEMS } from "@k2b/cloud/contracts";
import {
  type AccessPrincipalColumns,
  type AccessSubject,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  codeAccountPresenter,
  createAccess,
  createPermissionContext,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  grantRule,
  listAccessRecipientUserIds,
  lockAccessMutationAuthority,
  type PermissionContext,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type RequestAuthority,
  updateAccess,
  userFromActor,
} from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { gridsLive, gridsLiveKey } from "./live";

/** The resource as a resource-bound API key names it. */
export const V2_BASE_RESOURCE = { appId: "grids", resourceType: "base" } as const;

/** Request identity: `accessSubject` decides grants, `actor` caps them (credential scopes, resource binding) and audits. */
type BaseIdentity = { actor: RequestActor; accessSubject: AccessSubject };
export type BaseCaller = BaseIdentity & { locale?: string; timeZone?: string } & (
    | { authority: RequestAuthority; permissions: PermissionContext }
    | { destruction: true }
  );
export function baseCaller(authority: RequestAuthority | undefined | null) {
  if (!authority) throw err.forbidden("Access denied");
  return {
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    authority,
    permissions: createPermissionContext(authority, { app: "grids" }),
  };
}

const RANK: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };
const lower = (a: PermissionLevel, b: PermissionLevel): PermissionLevel => (RANK[a] <= RANK[b] ? a : b);
/** The most a credential's scopes allow. */
const permissionFromCredentialScopes = (scopes: readonly string[]): PermissionLevel => {
  if (scopes.includes("admin") || scopes.includes("grids:admin") || scopes.includes("grids:*")) return "admin";
  if (scopes.includes("write") || scopes.includes("grids:write")) return "write";
  if (scopes.includes("read") || scopes.includes("grids:read")) return "read";
  return "none";
};
/**
 * A service account that does not act as its person is capped by its credential scopes; scopes never grant. A stored job
 * was admitted with the real limit of its key, so there a key without scopes sets none.
 */
export const scopeCap = (actor: RequestActor, storedJob = false): PermissionLevel =>
  actor.kind === "service_account" && actor.serviceAccount.kind !== "user_delegated" && !(storedJob && actor.unscoped)
    ? permissionFromCredentialScopes(actor.scopes)
    : "admin";

/** A resource-bound key reaches exactly its own base. */
const boundElsewhere = (actor: RequestActor, baseId: string) => {
  const account = actor.kind === "service_account" ? actor.serviceAccount : null;
  return (
    account?.kind === "resource_bound" &&
    (account.appId !== V2_BASE_RESOURCE.appId || account.resourceType !== V2_BASE_RESOURCE.resourceType || account.resourceId !== baseId)
  );
};

/** A resource-bound key cannot list bases; it names its one base directly. */
export const boundToOneBase = (actor: RequestActor) => actor.kind === "service_account" && actor.serviceAccount.kind === "resource_bound";

const accessIds = async (baseId: string, db: SQL) =>
  (
    await db<
      { access_id: string }[]
    >`SELECT access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id WHERE base_id = ${baseId}::uuid AND b.deleted_at IS NULL`
  ).map((row) => row.access_id);

const binding = ({ actor }: RequestAuthority, id: string) => !boundElsewhere(actor, id);
const activeBase = grantRule({
  name: "grids.base",
  binding,
  accessIds: (id) => sql`SELECT ba.access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id
    WHERE ba.base_id = ${id}::uuid AND b.deleted_at IS NULL`,
});
// Only managers can preview rules. Saving a schema change still requires Admin scope.
export const rulePreview = grantRule({
  name: "grids.base.rule-preview",
  binding,
  accessIds: (id) => sql`SELECT ba.access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id
    JOIN auth.access a ON a.id = ba.access_id
    WHERE ba.base_id = ${id}::uuid AND b.deleted_at IS NULL AND a.permission = 'admin'`,
});
export const includingTrash = grantRule({
  name: "grids.base.including-trash",
  binding,
  accessIds: (id) =>
    sql`SELECT ba.access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id WHERE ba.base_id = ${id}::uuid`,
});
export const memberBase = grantRule({
  name: "grids.base.member",
  binding,
  accessIds: (
    id,
  ) => sql`SELECT ba.access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id JOIN auth.access a ON a.id = ba.access_id
    WHERE ba.base_id = ${id}::uuid AND b.deleted_at IS NULL
      AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)`,
});

/** Preserve the distinction between an invisible base and a visible one without the required grant. */
export async function requireBase(
  id: string,
  caller: BaseCaller,
  need: Exclude<PermissionLevel, "none">,
  db?: SQL,
  rule: typeof activeBase | typeof includingTrash | typeof memberBase | typeof rulePreview = activeBase,
) {
  if ("destruction" in caller) {
    if (!db || need !== "admin" || rule !== activeBase) return null;
    const [permission] = await basePermissions(id, [caller], db);
    return !permission || permission === "none" ? null : { id: permission === "admin" ? id : null, permission };
  }
  const permissions = db ? createPermissionContext(caller.authority, { app: "grids", db }) : caller.permissions;
  const grant = await permissions.require(rule, id, need);
  const permission = await permissions.level(rule, id);
  return permission === "none" ? null : { id: grant.ok ? authorizedId(grant.data, rule, need) : null, permission };
}

/** Batch projection of the admin tier, with the same grant, binding and credential rules. */
export const managedV2Bases = async (ids: string[], caller: BaseIdentity) => {
  if (scopeCap(caller.actor) !== "admin") return [];
  const allowed = ids.filter((id) => !boundElsewhere(caller.actor, id));
  if (!allowed.length) return [];
  return sql<{ id: string; name: string }[]>`SELECT b.id, b.name FROM grids.bases b
    WHERE b.id=ANY(${sql.array(allowed, "uuid")}) AND b.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id=ba.access_id
      WHERE ba.base_id=b.id AND ${baseGrantLevel(caller.accessSubject)}='admin' AND ${basePrincipalCondition(caller.accessSubject)}) ORDER BY b.id`;
};

/** Exact ID or case-insensitive name, restricted to live management before bounding the result. */
export const lookupManagedV2Bases = async (reference: string, caller: BaseIdentity) => {
  if (scopeCap(caller.actor) !== "admin") return [];
  const boundId =
    caller.actor.kind === "service_account" && caller.actor.serviceAccount.kind === "resource_bound"
      ? caller.actor.serviceAccount.resourceId
      : null;
  if (boundId && boundElsewhere(caller.actor, boundId)) return [];
  const managed = sql`b.deleted_at IS NULL
      AND (${boundId}::text IS NULL OR b.id::text=${boundId}) AND EXISTS (
        SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id=ba.access_id
        WHERE ba.base_id=b.id AND ${baseGrantLevel(caller.accessSubject)}='admin' AND ${basePrincipalCondition(caller.accessSubject)})`;
  if (z.uuid().safeParse(reference).success) {
    const exact = await sql<{ id: string; name: string }[]>`SELECT b.id,b.name FROM grids.bases b
      WHERE b.id=${reference}::uuid AND ${managed}`;
    if (exact.length) return exact;
  }
  return sql<{ id: string; name: string }[]>`SELECT b.id,b.name FROM grids.bases b
    WHERE lower(b.name)=lower(${reference}) AND ${managed}
    ORDER BY b.id LIMIT ${CODE_LIST_MAX_ITEMS + 1}`;
};

/** Batched live viewer projection. The destruction worker also reads current grants under its transaction lock. */
export const basePermissions = async (baseId: string, callers: readonly BaseIdentity[], db: SQL = sql): Promise<PermissionLevel[]> => {
  // The base's grants as a subquery: the permission is one statement, and a base that does not exist has none.
  const granted = await getEffectivePermissions(
    {
      accessIds: db`SELECT access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id WHERE base_id = ${baseId}::uuid AND b.deleted_at IS NULL`,
      subjects: callers.map((caller) => caller.accessSubject),
    },
    db,
  );
  return callers.map((caller, n) =>
    boundElsewhere(caller.actor, baseId) ? "none" : lower(granted[n] ?? "none", scopeCap(caller.actor, "destruction" in caller)),
  );
};

const accessRow = (): AccessPrincipalColumns & Required<Pick<AccessPrincipalColumns, "permission">> => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});

/**
 * Canonical principal predicate over joined `auth.access a` rows, for list queries. A query that needs more than read
 * takes the level from `baseGrantLevel()`, never from the row.
 */
export const basePrincipalCondition = (subject: AccessSubject) => buildAccessPrincipalCondition({ subject, columns: accessRow() });

/** The level that a matching `auth.access a` row gives the subject. */
export const baseGrantLevel = (subject: AccessSubject) => buildAccessPrincipalPermission({ subject, columns: accessRow() });

type AccessRow = {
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
};

/** Every grant of a base with display names, people first, the public tier last. */
export const listBaseAccess = async (baseId: string, db: SQL = sql, locale?: string): Promise<AccessEntry[]> => {
  const rows = await db<AccessRow[]>`
    SELECT a.id AS access_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      account.kind AS service_account_kind, u.display_name AS user_display_name, u.uid AS user_uid,
      u.avatar_hash AS user_avatar_hash, g.name AS group_name, account.name AS service_account_name,
      account.title AS service_account_title, account.handle AS service_account_handle,
      account.status AS service_account_status
    FROM grids.base_access ba
    JOIN auth.access a ON a.id = ba.access_id
    LEFT JOIN auth.service_accounts account ON account.id = a.service_account_id
    LEFT JOIN auth.users u ON u.id = a.user_id
    LEFT JOIN auth.groups g ON g.id = a.group_id
    WHERE ba.base_id = ${baseId}::uuid
    ORDER BY
      CASE
        WHEN a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false THEN 4
        WHEN a.authenticated_only THEN 3
        WHEN a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL THEN 2
        ELSE 1
      END,
      a.created_at, a.id
  `;
  const presentCode = codeAccountPresenter({ locale });
  return Promise.all(
    rows.map(async (row): Promise<AccessEntry> => {
      const entry: AccessEntry = {
        id: row.access_id,
        principal: row.user_id
          ? { type: "user", userId: row.user_id }
          : row.group_id
            ? { type: "group", groupId: row.group_id }
            : row.service_account_id
              ? { type: "service_account", serviceAccountId: row.service_account_id }
              : row.authenticated_only
                ? { type: "authenticated" }
                : { type: "public" },
        permission: row.permission,
        createdAt: row.created_at.toISOString(),
        serviceAccountKind: row.service_account_kind ?? undefined,
        displayName: row.user_id
          ? row.user_display_name || row.user_uid || undefined
          : row.group_id
            ? row.group_name || undefined
            : row.service_account_name || undefined,
        ...(row.user_id ? { avatarHash: row.user_avatar_hash } : {}),
      };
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

const auditAccess = (caller: BaseCaller, baseId: string, action: string, accessId: string, db: SQL) =>
  audit.record(
    {
      action,
      outcome: "allowed",
      actor: { userId: userFromActor(caller.actor)?.id },
      // Stored audit entries carry this target type; it keeps the preview's name so a base's history stays one.
      target: { type: "grids_v2_base", id: baseId },
      metadata: { accessId },
    },
    db,
  );

/** Grant access on a base. Needs Manage; the new entry is linked in the same transaction or not at all. */
export const grantBaseAccess = async ({
  baseId: requestedId,
  principal,
  permission,
  caller,
}: {
  baseId: string;
  principal: Principal;
  permission: Exclude<PermissionLevel, "none">;
  caller: BaseCaller;
}): Promise<Result<AccessEntry>> =>
  sql.begin(async (tx): Promise<Result<AccessEntry>> => {
    // As for changes and revocations: the caller's and the recipient's standing is locked first, so an expiring
    // account or a group change cannot slip between the check and the new grant.
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx))) return fail(err.forbidden("Access denied"));
    const [base] = await tx`SELECT id FROM grids.bases WHERE id = ${requestedId}::uuid FOR UPDATE`;
    if (!base) return fail(err.notFound("Base"));
    const admitted = await requireBase(requestedId, caller, "admin", tx);
    if (!admitted?.id) return fail(err.forbidden("Access denied"));
    const baseId = admitted.id;
    const created = await createAccess({ principal, permission }, tx);
    if (!created.ok) return created;
    await tx`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${created.data.id}::uuid)`;
    await auditAccess(caller, baseId, "grids.base.access.grant", created.data.id, tx);
    const entry = (await listBaseAccess(baseId, tx, caller.locale)).find((row) => row.id === created.data.id);
    return entry ? ok(entry) : fail(err.notFound("Access entry"));
  });

/** Change or revoke a grant. Serialized on the base; the caller needs Manage and one manager always remains. */
const mutate = async ({
  baseId: requestedId,
  accessId,
  permission,
  caller,
}: {
  baseId: string;
  accessId: string;
  permission?: Exclude<PermissionLevel, "none">;
  caller: BaseCaller;
}): Promise<Result<void>> =>
  sql
    .begin(async (tx): Promise<Result<void>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, accessId }, tx)))
        return fail(err.forbidden("Access denied"));
      const [base] = await tx`SELECT id FROM grids.bases WHERE id = ${requestedId}::uuid FOR UPDATE`;
      if (!base) return fail(err.notFound("Base"));
      const admitted = await requireBase(requestedId, caller, "admin", tx);
      if (!admitted?.id) return fail(err.forbidden("Access denied"));
      const baseId = admitted.id;
      const before = await listBaseAccess(baseId, tx);
      if (!before.some((entry) => entry.id === accessId)) return fail(err.notFound("Access entry for this base"));
      const after =
        permission === undefined
          ? before.filter((entry) => entry.id !== accessId)
          : before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
      const guarded = ensureManagerRemains({ before, after, locale: caller.locale });
      if (!guarded.ok) return guarded;
      const changed =
        permission === undefined ? await deleteAccess({ id: accessId }, tx) : await updateAccess({ id: accessId, permission }, tx);
      if (changed.ok) {
        // Open live screens of the base check their viewers again before the next update reaches them.
        await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), access: true });
        await auditAccess(caller, baseId, permission === undefined ? "grids.base.access.revoke" : "grids.base.access.update", accessId, tx);
      }
      return changed;
    })
    .then((result) => {
      if (result.ok) gridsLive.wake();
      return result;
    });

export const updateBaseAccess = (params: {
  baseId: string;
  accessId: string;
  permission: Exclude<PermissionLevel, "none">;
  caller: BaseCaller;
}) => mutate(params);

export const revokeBaseAccess = (params: { baseId: string; accessId: string; caller: BaseCaller }) => mutate(params);

/**
 * People who manage a base, one bounded page after `afterId`: candidates from the base's grants (groups expanded by
 * the platform), kept when their effective permission is Manage. Core asks for them to resolve who may grant access.
 */
export async function listV2BaseManagers(input: { id: string; afterId?: string; userId?: string; limit: number }, signal: AbortSignal) {
  if (!z.uuid().safeParse(input.id).success) return [];
  const ids = await accessIds(input.id, sql);
  const result: string[] = [];
  let afterId = input.afterId ?? "00000000-0000-0000-0000-000000000000";
  while (ids.length && result.length < input.limit) {
    signal.throwIfAborted();
    const candidates = await listAccessRecipientUserIds({
      accessIds: ids,
      afterId,
      userId: input.userId,
      limit: input.limit - result.length,
    });
    if (!candidates.length) break;
    const levels = await getEffectivePermissions({ accessIds: ids, subjects: candidates.map((userId) => ({ type: "user", userId })) });
    result.push(...candidates.filter((_, index) => levels[index] === "admin"));
    afterId = candidates.at(-1)!;
  }
  return result;
}
