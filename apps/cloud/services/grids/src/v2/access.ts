import { busyOnLockConflict, sql } from "@k2b/cloud";
import { AccessEntrySchema, CODE_LIST_MAX_ITEMS } from "@k2b/cloud/contracts";
import {
  type AccessPrincipalColumns,
  type AccessSubject,
  accessAtRest,
  actorCredentialScopeCeiling,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  canBecomeFirstManager,
  codeAccountPresenter,
  createAccess,
  createPermissionContext,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  grantRule,
  listAccessRecipientUserIds,
  lockAccessMutationAuthority,
  managedAccountDisplay,
  type PermissionContext,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type RequestAuthority,
  renewAccess,
  serviceAccountOwnerWordSql,
  updateAccess,
} from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, i18n, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL, SQLQuery, TransactionSQL } from "bun";
import { z } from "zod";
import { gridsLive, gridsLiveKey } from "./live";
import { actorIdOf, personIdOf } from "./people";

/** Request identity: `accessSubject` decides grants, `actor` caps them (credential scopes) and audits. */
type BaseIdentity = { actor: RequestActor; accessSubject: AccessSubject };
export type BaseCaller = BaseIdentity & { locale?: string; timeZone?: string } & (
    | { authority: RequestAuthority; permissions: PermissionContext }
    /**
     * A stored destruction job. `confirmedBy` keeps who confirmed it, also when somebody else started it again, and
     * `actorId` is the account that runs it now. Both are ids as `actorIdOf` writes them.
     */
    | { destruction: true; confirmedBy: string; actorId: string }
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

/** Whose confirmation a destruction belongs to: that of the stored job, or that of the caller. */
export const confirmedByOf = (caller: BaseCaller) => ("destruction" in caller ? caller.confirmedBy : actorIdOf(caller));

const RANK: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };
const lower = (a: PermissionLevel, b: PermissionLevel): PermissionLevel => (RANK[a] <= RANK[b] ? a : b);
/** The most that the sign-in allows, for people and for every account; it never grants anything. */
export const scopeCap = (actor: RequestActor): PermissionLevel => actorCredentialScopeCeiling(actor, "grids");

/**
 * A transaction of a request that locks a base and writes to Postgres alone. Another one can hold the base and wait for
 * what this one holds; then nothing of it is saved, and the answer is "Try again". A transaction that also changes the
 * base's contents converts only the conflict at its lock on the base: what it wrote there stays when Postgres ends it.
 * The steps of a confirmed destruction may use this one, because their stored intent lets the same step finish later.
 */
export const baseTransaction = <T>(run: (tx: TransactionSQL) => Promise<T>): Promise<T> => busyOnLockConflict(() => sql.begin(run));

const accessIds = async (baseId: string, db: SQL) =>
  (
    await db<
      { access_id: string }[]
    >`SELECT access_id FROM grids.base_access ba JOIN grids.bases b ON b.id = ba.base_id WHERE base_id = ${baseId}::uuid AND b.deleted_at IS NULL`
  ).map((row) => row.access_id);

/** Only the entries of a base decide who reaches it. The platform says which of them count for an account. */
const binding = () => true;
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

/**
 * What somebody may do with a base in the trash is kept for those who may restore it: people, also through a program with
 * all their rights, and accounts of the organization. Every other account loses the base until somebody restores it.
 */
export const reachesTrash = (actor: RequestActor) => canBecomeFirstManager(actor);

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
  if (rule === includingTrash && !reachesTrash(caller.actor)) rule = activeBase;
  const permissions = db ? createPermissionContext(caller.authority, { app: "grids", db }) : caller.permissions;
  const grant = await permissions.require(rule, id, need);
  const permission = await permissions.level(rule, id);
  return permission === "none" ? null : { id: grant.ok ? authorizedId(grant.data, rule, need) : null, permission };
}

/** Batch projection of the admin tier, with the same grant and credential rules. */
export const managedV2Bases = async (ids: string[], caller: BaseIdentity) => {
  if (scopeCap(caller.actor) !== "admin") return [];
  if (!ids.length) return [];
  return sql<{ id: string; name: string }[]>`SELECT b.id, b.name FROM grids.bases b
    WHERE b.id=ANY(${sql.array(ids, "uuid")}) AND b.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id=ba.access_id
      WHERE ba.base_id=b.id AND ${baseGrantLevel(caller.accessSubject)}='admin' AND ${basePrincipalCondition(caller.accessSubject)}) ORDER BY b.id`;
};

/** Exact ID or case-insensitive name, restricted to live management before bounding the result. */
export const lookupManagedV2Bases = async (reference: string, caller: BaseIdentity) => {
  if (scopeCap(caller.actor) !== "admin") return [];
  const managed = sql`b.deleted_at IS NULL AND EXISTS (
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
  return callers.map((caller, n) => lower(granted[n] ?? "none", scopeCap(caller.actor)));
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
  user_display_name: string | null;
  user_uid: string | null;
  user_avatar_hash: string | null;
  group_name: string | null;
  service_account_name: string | null;
  service_account_title: string | null;
  service_account_handle: string | null;
  service_account_status: string | null;
  managed_by_app: string | null;
  managed_for_type: string | null;
  of_base: boolean | null;
  service_account_owner_name: string | null;
  whose_account: Pick<BaseAccessEntry, "serviceAccountOwner" | "serviceAccountAccess">;
  at_rest: boolean;
};

/** `ofBase`: the entry of a service account that belongs to this base, its Code included. */
export const BaseAccessEntrySchema = AccessEntrySchema.extend({ ofBase: z.literal(true).optional() });
export type BaseAccessEntry = z.infer<typeof BaseAccessEntrySchema>;

/** Every grant of a base with display names, people first, the public tier last. */
export const listBaseAccess = async (baseId: string, db: SQL = sql, locale?: string): Promise<BaseAccessEntry[]> => {
  const rows = await db<AccessRow[]>`
    SELECT a.id AS access_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      u.display_name AS user_display_name, u.uid AS user_uid,
      u.avatar_hash AS user_avatar_hash, g.name AS group_name, account.name AS service_account_name,
      account.title AS service_account_title, account.handle AS service_account_handle,
      account.status AS service_account_status,
      account.managed_by_app, account.managed_for_type,
      account.owned_by_type = 'grids.base' AND account.owned_by_id = ba.base_id::text AS of_base,
      COALESCE(NULLIF(owner.display_name, ''), owner.uid) AS service_account_owner_name,
      jsonb_strip_nulls(jsonb_build_object(
        'serviceAccountOwner', ${serviceAccountOwnerWordSql(sql`account`)}, 'serviceAccountAccess', account.account_access
      )) AS whose_account,
      ${accessAtRest()} AS at_rest
    FROM grids.base_access ba
    JOIN auth.access a ON a.id = ba.access_id
    LEFT JOIN auth.service_accounts account ON account.id = a.service_account_id
    LEFT JOIN auth.users owner ON owner.id = account.owned_by_user_id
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
    rows.map(async (row): Promise<BaseAccessEntry> => {
      const entry: BaseAccessEntry = {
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
        ...(row.at_rest ? { atRest: true as const } : {}),
        ...(row.of_base ? { ofBase: true as const } : {}),
        createdAt: row.created_at.toISOString(),
        ...row.whose_account,
        displayName: row.user_id
          ? row.user_display_name || row.user_uid || undefined
          : row.group_id
            ? row.group_name || undefined
            : row.service_account_name || undefined,
        ...(row.user_id ? { avatarHash: row.user_avatar_hash } : {}),
        ...managedAccountDisplay(row, locale),
        ...(row.service_account_owner_name ? { serviceAccountOwnerName: row.service_account_owner_name } : {}),
      };
      return row.whose_account.serviceAccountOwner === "code"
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

/** The same list for everyone with access of their own, or `null`. Who owns a service account is for the people who manage the base. */
export const readBaseAccess = async (id: string, caller: BaseCaller, locale?: string): Promise<BaseAccessEntry[] | null> => {
  const access = await requireBase(id, caller, "read", undefined, memberBase);
  if (!access?.id) return null;
  const entries = await listBaseAccess(access.id, undefined, locale);
  return access.permission === "admin" ? entries : entries.map(({ serviceAccountOwnerName: _owner, ...entry }) => entry);
};

const auditAccess = (caller: BaseCaller, baseId: string, action: string, accessId: string, db: SQL) =>
  audit.record(
    {
      action,
      outcome: "allowed",
      actor: { userId: personIdOf(caller) },
      // Stored audit entries carry this target type; it keeps the preview's name so a base's history stays one.
      target: { type: "grids_v2_base", id: baseId },
      metadata: { accessId },
    },
    db,
  );

/** Every entry of a base. Nothing passes entries down to it. */
const resourceAccessOf = (baseId: string) => ({
  own: sql`SELECT access_id FROM grids.base_access WHERE base_id = ${baseId}::uuid`,
  inherited: null,
});
/** A base as its own accounts name their owner. */
const baseRef = (id: string) => ({ type: "grids.base", id });

const refusalMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      base: "This base does not exist any more, or you cannot open it.",
      entry: "Somebody has removed this access already. Reload the list.",
      user: "This person does not exist any more.",
      group: "This group does not exist any more.",
      ACCOUNT_ONLY_SIGNS_APP_IN:
        "An app only signs in with this service account, so nothing can be shared with it. The app gives the work that needs access an account of its own.",
      ACCOUNT_OWNER_DOES_NOT_MANAGE:
        "You do not manage this base through a share with you or your group. Add yourself with Manage first, then your service account.",
      ACCOUNT_MANAGES_ONLY_ITS_OBJECT: "This service account belongs to something else, so it can edit this base at most.",
      ACCOUNT_NOT_AVAILABLE:
        "This service account cannot be added here. It may be disabled, or it belongs to a person, and only that person can add it.",
      ACCOUNT_USES_RIGHTS_OF_ITS_PERSON:
        "This service account already has all rights of the person who owns it, so it gets no access of its own.",
    },
    de: {
      base: "Diese Base gibt es nicht mehr, oder du kannst sie nicht öffnen.",
      entry: "Jemand hat diesen Zugriff schon entfernt. Lade die Liste neu.",
      user: "Diese Person gibt es nicht mehr.",
      group: "Diese Gruppe gibt es nicht mehr.",
      ACCOUNT_ONLY_SIGNS_APP_IN:
        "Mit diesem Dienstkonto meldet sich nur eine App an, deshalb lässt sich nichts mit ihm teilen. Für Arbeit, die Zugriff braucht, legt die App ein eigenes Konto an.",
      ACCOUNT_OWNER_DOES_NOT_MANAGE:
        "Du verwaltest diese Base nicht über eine Freigabe für dich oder deine Gruppe. Füge zuerst dich mit „Verwalten“ hinzu, dann dein Dienstkonto.",
      ACCOUNT_MANAGES_ONLY_ITS_OBJECT: "Dieses Dienstkonto gehört zu etwas anderem und kann diese Base deshalb höchstens bearbeiten.",
      ACCOUNT_NOT_AVAILABLE:
        "Dieses Dienstkonto lässt sich hier nicht hinzufügen. Vielleicht ist es deaktiviert, oder es gehört einer Person. Dann kann nur sie es hinzufügen.",
      ACCOUNT_USES_RIGHTS_OF_ITS_PERSON:
        "Dieses Dienstkonto hat schon alle Rechte der Person, der es gehört, und bekommt deshalb keinen eigenen Zugriff.",
    },
  },
});

/** Why the server refuses, in the reader's language. `missing` names what a "not found" is about. */
const refused = (error: ServiceError, missing: "base" | "entry" | Principal["type"], locale?: string) => {
  const reasons: Partial<Record<string, string>> = refusalMessages.resolve(locale ? [locale] : []).t;
  return fail({ ...error, message: reasons[error.code === "NOT_FOUND" ? missing : error.code] ?? error.message });
};
/** The base does not exist for this caller. */
export const baseMissing = (locale?: string) => refused(err.notFound("Base"), "base", locale);

/**
 * Grant access on a base. Needs Manage; the new entry is linked in the same transaction or not at all. An account of a
 * person with rights of its own has one entry at a base: a second grant by that person wakes the one at rest.
 */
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
}): Promise<Result<BaseAccessEntry>> =>
  baseTransaction(async (tx): Promise<Result<BaseAccessEntry>> => {
    // As for changes and revocations: the caller's and the recipient's standing is locked first, so an expiring
    // account or a group change cannot slip between the check and the new grant.
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx))) return fail(err.forbidden("Access denied"));
    const [base] = await tx`SELECT id FROM grids.bases WHERE id = ${requestedId}::uuid FOR UPDATE`;
    if (!base) return baseMissing(caller.locale);
    const admitted = await requireBase(requestedId, caller, "admin", tx);
    if (!admitted?.id) return fail(err.forbidden("Access denied"));
    const baseId = admitted.id;
    const ownAccount = { resourceAccess: resourceAccessOf(baseId), requestedBy: caller.accessSubject };
    // Only the entry of an account of a person with rights of its own rests on another one.
    const [known] =
      principal.type === "service_account"
        ? await tx<{ id: string }[]>`SELECT a.id FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id
            WHERE ba.base_id = ${baseId}::uuid AND a.service_account_id = ${principal.serviceAccountId}::uuid AND a.basis_id IS NOT NULL`
        : [];
    let accessId = known?.id;
    if (accessId) {
      const renewed = await renewAccess({ id: accessId, permission, ...ownAccount }, tx);
      if (!renewed.ok) return refused(renewed.error, "entry", caller.locale);
      await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), access: true });
    } else {
      const created = await createAccess({ principal, permission, ...ownAccount, object: baseRef(baseId) }, tx);
      if (!created.ok) return refused(created.error, principal.type, caller.locale);
      accessId = created.data.id;
      await tx`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${accessId}::uuid)`;
    }
    await auditAccess(caller, baseId, "grids.base.access.grant", accessId, tx);
    const entry = (await listBaseAccess(baseId, tx, caller.locale)).find((row) => row.id === accessId);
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
  baseTransaction(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, accessId }, tx))) return fail(err.forbidden("Access denied"));
    const [base] = await tx`SELECT id FROM grids.bases WHERE id = ${requestedId}::uuid FOR UPDATE`;
    if (!base) return baseMissing(caller.locale);
    const admitted = await requireBase(requestedId, caller, "admin", tx);
    if (!admitted?.id) return fail(err.forbidden("Access denied"));
    const baseId = admitted.id;
    const before = await listBaseAccess(baseId, tx);
    if (!before.some((entry) => entry.id === accessId)) return refused(err.notFound("Access entry"), "entry", caller.locale);
    const after =
      permission === undefined
        ? before.filter((entry) => entry.id !== accessId)
        : before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: caller.locale });
    if (!guarded.ok) return guarded;
    const changed =
      permission === undefined
        ? await deleteAccess({ id: accessId }, tx)
        : await updateAccess({ id: accessId, permission, object: baseRef(baseId) }, tx);
    if (changed.ok) {
      // Open live screens of the base check their viewers again before the next update reaches them.
      await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), access: true });
      await auditAccess(caller, baseId, permission === undefined ? "grids.base.access.revoke" : "grids.base.access.update", accessId, tx);
    }
    return changed.ok ? changed : refused(changed.error, "entry", caller.locale);
  }).then((result) => {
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
