import { busyOnLockConflict, sql } from "@k2b/cloud";
import { type AccessMember, type CloudResourceRef, hasRole, toAccessMember } from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  accessAtRest,
  canBecomeFirstManager,
  createAccess,
  deleteAccess,
  ensureManagerRemains,
  err,
  fail,
  getAccess,
  lockAccessMutationAuthority,
  type ManagerCandidate,
  ok,
  type PermissionLevel,
  type Principal,
  type Result,
  renewAccess,
  requestCaller,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import { get as settingsGet, toPgUuidArray } from "@k2b/cloud/services";
import { type ServiceAccountFactsRow, serviceAccountFacts, serviceAccountFactsSql } from "@k2b/cloud/services/service-accounts";
import { BaseAppearanceSchema, BaseTimezoneSchema } from "../base-settings";
import type { PulseBase } from "../contracts";
import { withShortId } from "../lib/short-id";
import type { BaseRetention, BaseStoreStatus } from "../store/admin-contracts";
import { baseStoreStatuses, insertBaseStore } from "../store/base-status";
import type { baseStore } from "../store/base-store";
import { RetentionStoreUnavailable, retentionPreview } from "../store/retention";
import {
  type AccessScope,
  adminBaseIdsAmong,
  authorizeBase,
  baseIdFor,
  canRequestPermission,
  listBaseIdsVisibleTo,
  PULSE_APP_ID,
  PULSE_BASE_RESOURCE_TYPE,
  PULSE_SOURCE_RESOURCE_TYPE,
  requireBaseActive,
  userIdForScope,
} from "./access-control";
import { submitBaseLifecycleJob } from "./base-lifecycle";
import { readBasePolicy } from "./base-policy";
import { iso, isoNullable } from "./telemetry-values";

type BaseRow = {
  id: string;
  short_id: string;
  icon: string;
  color: string;
  timezone: string;
  name: string;
  description: string | null;
  retention_days: number;
  rollup_retention_days: number;
  sensitive_retention_hours: number;
  created_by: string | null;
  deletion_started_at: Date | string | null;
  deletion_failed_at: Date | string | null;
  deletion_error: string | null;
  data_clear_started_at: Date | string | null;
  data_clear_completed_at: Date | string | null;
  data_clear_failed_at: Date | string | null;
  data_clear_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  updated_at_version?: string;
};

type AccessRow = {
  id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date | string;
  at_rest?: boolean;
};

type BaseUpdateInput = {
  icon?: string;
  color?: string;
  timezone?: string;
  name?: string;
  description?: string | null;
  rawRetentionDays?: number;
  rollupRetentionDays?: number;
  sensitiveRetentionHours?: number;
};

type BaseUpdateValues = {
  icon: string;
  color: string;
  timezone: string;
  name: string;
  description: string | null;
  rawRetentionDays: number;
  rollupRetentionDays: number;
  sensitiveRetentionHours: number;
};

/** Several bases with their member counts and stores: two statements for the whole list, never one per base. */
const mapBases = async (rows: readonly BaseRow[]): Promise<PulseBase[]> => {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [memberships, stores] = await Promise.all([
    // Count configured members, not the people inside a group, a general access rule or an entry at rest.
    sql<{ base_id: string; count: number }[]>`
      SELECT b.base_id::text AS base_id, count(*)::int AS count FROM pulse.base_access b
      JOIN auth.access a ON a.id=b.access_id
      WHERE b.base_id = ANY(${sql.array(ids, "UUID")}) AND a.permission<>'none'
        AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL) AND NOT (${accessAtRest()})
      GROUP BY b.base_id
    `,
    baseStoreStatuses(ids),
  ]);
  const counts = new Map(memberships.map((row) => [row.base_id, row.count]));
  return rows.map((row) => toBase(row, counts.get(row.id) ?? 0, stores.get(row.id)!));
};

const mapBase = async (row: BaseRow): Promise<PulseBase> => (await mapBases([row]))[0]!;

const toBase = (row: BaseRow, memberCount: number, store: BaseStoreStatus): PulseBase => {
  return {
    memberCount,
    store,
    id: row.id,
    shortId: row.short_id,
    icon: row.icon,
    color: row.color,
    timezone: row.timezone,
    name: row.name,
    description: row.description,
    rawRetentionDays: row.retention_days,
    rollupRetentionDays: row.rollup_retention_days,
    sensitiveRetentionHours: row.sensitive_retention_hours,
    createdBy: row.created_by,
    deletionStartedAt: isoNullable(row.deletion_started_at),
    deletionFailedAt: isoNullable(row.deletion_failed_at),
    deletionError: row.deletion_error,
    dataClearStartedAt: isoNullable(row.data_clear_started_at),
    dataClearCompletedAt: isoNullable(row.data_clear_completed_at),
    dataClearFailedAt: isoNullable(row.data_clear_failed_at),
    dataClearError: row.data_clear_error,
    createdAt: iso(row.created_at),
    updatedAt: row.updated_at_version ?? iso(row.updated_at),
  };
};

const principalFromAccessRow = (row: Pick<AccessRow, "user_id" | "group_id" | "service_account_id" | "authenticated_only">): Principal => {
  if (row.user_id) return { type: "user", userId: row.user_id };
  if (row.group_id) return { type: "group", groupId: row.group_id };
  if (row.service_account_id) return { type: "service_account", serviceAccountId: row.service_account_id };
  if (row.authenticated_only) return { type: "authenticated" };
  return { type: "public" };
};

const mapAccessRow = (row: AccessRow): AccessEntry => ({
  id: row.id,
  principal: principalFromAccessRow(row),
  permission: row.permission,
  createdAt: iso(row.created_at),
  ...(row.at_rest ? { atRest: true as const } : {}),
});

/** Who owns the account of an entry, which decides whether the entry keeps the base manageable. Empty for every other entry. */
type OwnerColumns = ServiceAccountFactsRow | { [Column in keyof ServiceAccountFactsRow]: null };
const accessRowsOf = (baseId: string, db: typeof sql = sql) => db<(AccessRow & OwnerColumns)[]>`
  SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at, ${accessAtRest()} AS at_rest,
    ${serviceAccountFactsSql()}
  FROM pulse.base_access ba
  JOIN auth.access a ON a.id = ba.access_id
  LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
  WHERE ba.base_id = ${baseId}::uuid
  ORDER BY a.created_at, a.id
`;
/** The entries of the base. Bases inherit none. */
const resourceAccessOf = (baseId: string) => ({
  own: sql`SELECT access_id FROM pulse.base_access WHERE base_id = ${baseId}::uuid`,
  inherited: null,
});
/** The base as Cloud names it for its accounts. */
const baseObject = (shortId: string): CloudResourceRef => ({ type: `${PULSE_APP_ID}.base`, id: shortId });
const samePrincipal = (one: Principal, other: Principal) => {
  switch (one.type) {
    case "user":
      return other.type === "user" && other.userId === one.userId;
    case "group":
      return other.type === "group" && other.groupId === one.groupId;
    case "service_account":
      return other.type === "service_account" && other.serviceAccountId === one.serviceAccountId;
    default:
      return other.type === one.type;
  }
};
/**
 * For every change of who has access. It holds the account first and then waits for the base, while the deletion of a base
 * holds the base and then waits for its accounts. When PostgreSQL ends one of them, the person can try again.
 */
const accessTransaction = <T>(run: (tx: typeof sql) => Promise<Result<T>>): Promise<Result<T>> => busyOnLockConflict(() => sql.begin(run));
const lockBase = async (baseId: string, tx: typeof sql) => {
  const [base] = await tx<{ short_id: string }[]>`SELECT short_id FROM pulse.bases WHERE id = ${baseId}::uuid FOR UPDATE`;
  return base?.short_id ?? "";
};

/**
 * The first three members of each base the scope administers, admins first, named as the access list names them.
 * Who has access is the admins' list, so everyone else keeps only the member count. An entry at rest gives no access, so
 * only the access list shows it.
 */
const withMembers = async (bases: PulseBase[], scope: AccessScope): Promise<PulseBase[]> => {
  const administered = await adminBaseIdsAmong(
    scope,
    bases.map((base) => base.id),
  );
  if (administered.size === 0) return bases;
  const rows = await sql<(AccessRow & { base_id: string })[]>`
    SELECT ranked.base_id, ranked.id, ranked.user_id, ranked.group_id, ranked.service_account_id, ranked.authenticated_only,
      ranked.permission, ranked.created_at
    FROM (
      SELECT ba.base_id, a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
        row_number() OVER (PARTITION BY ba.base_id ORDER BY (a.permission = 'admin') DESC, a.created_at) AS rank
      FROM pulse.base_access ba
      JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = ANY(${sql.array([...administered], "UUID")}) AND a.permission <> 'none'
        AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL) AND NOT (${accessAtRest()})
    ) ranked
    WHERE ranked.rank <= 3
    ORDER BY ranked.base_id, ranked.rank
  `;
  const named = await resolveDisplayNames(rows.map(mapAccessRow), { permission: "admin" });
  const members = new Map<string, AccessMember[]>();
  rows.forEach((row, index) => {
    const entry = named[index];
    if (entry) members.set(row.base_id, [...(members.get(row.base_id) ?? []), toAccessMember(entry)]);
  });
  return bases.map((base) => (administered.has(base.id) ? { ...base, members: members.get(base.id) ?? [] } : base));
};

const deleteBoundServiceAccounts = async (baseId: string, db: typeof sql = sql): Promise<void> => {
  await db`
    DELETE FROM auth.service_accounts
    WHERE kind = 'resource_bound'
      AND app_id = ${PULSE_APP_ID}
      AND (
        (
          resource_type = ${PULSE_BASE_RESOURCE_TYPE}
          AND resource_id = (SELECT short_id FROM pulse.bases WHERE id = ${baseId}::uuid)
        )
        OR (
          resource_type = ${PULSE_SOURCE_RESOURCE_TYPE}
          AND resource_id IN (
            SELECT short_id
            FROM pulse.sources
            WHERE base_id = ${baseId}::uuid
          )
        )
      )
  `;
};

export const listBases = async (
  user: AccessScope,
  params: { query?: string | null; limit?: number; offset?: number } = {},
): Promise<Result<PulseBase[]>> => {
  const baseIds = await listBaseIdsVisibleTo(user, params);
  if (baseIds.length === 0) return ok([]);
  const rows = await sql<BaseRow[]>`
    SELECT b.*
    FROM pulse.bases b
    WHERE b.deletion_started_at IS NULL
      AND b.id = ANY(${toPgUuidArray(baseIds)}::uuid[])
    ORDER BY b.updated_at DESC, b.name ASC, b.id ASC
  `;
  return ok(await withMembers(await mapBases(rows), user));
};

/** Bases the scope administers whose deletion still runs or failed; the overview keeps them until the deletion finishes. */
export const listDeletingBases = async (user: AccessScope): Promise<Result<PulseBase[]>> => {
  const baseIds = await listBaseIdsVisibleTo(user, { deleting: true, limit: 100 });
  if (baseIds.length === 0) return ok([]);
  const rows = await sql<BaseRow[]>`
    SELECT b.*
    FROM pulse.bases b
    WHERE b.deletion_started_at IS NOT NULL
      AND b.id = ANY(${toPgUuidArray(baseIds)}::uuid[])
    ORDER BY b.updated_at DESC, b.name ASC, b.id ASC
  `;
  return ok(await mapBases(rows));
};

export const checkBaseCreation = async (params: { user: AccessScope }) => {
  const policy = await readBasePolicy();
  const { authority } = params.user;
  const { account, person } = requestCaller(authority);
  const program = account.kind !== "person";
  const isCloudAdmin = !program && person !== null && hasRole(person, "admin");
  if (
    !canRequestPermission(params.user, "write") ||
    !canBecomeFirstManager(authority.actor) ||
    (policy.baseCreation === "people" && program) ||
    (policy.baseCreation === "admins" && !isCloudAdmin)
  )
    return fail({
      code: "PULSE_BASE_CREATION_NOT_ALLOWED",
      status: 403,
      message: "Creating bases is restricted by policy. A Cloud admin can change this under Administration -> Pulse -> Bases.",
    });
  return ok(policy);
};

export const createBase = async (params: { name: string; description?: string | null; user: AccessScope }): Promise<Result<PulseBase>> => {
  const allowed = await checkBaseCreation(params);
  if (!allowed.ok) return allowed;
  const policy = allowed.data;
  const creator = userIdForScope(params.user);
  const serviceAccountId = "subject" in params.user ? params.user.subject.serviceAccountId : null;
  const name = params.name.trim();
  if (!name) return fail(err.badInput("Base name is required"));

  const timezone = BaseTimezoneSchema.parse((await settingsGet<string>("app.timezone")) || "UTC");
  const created = await withShortId("base", (shortId) =>
    sql.begin(async (tx): Promise<Result<BaseRow>> => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('pulse.base.creation',0))`;
      const [count] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM pulse.bases WHERE deletion_started_at IS NULL`;
      if ((count?.count ?? 0) >= policy.maxBases)
        return fail({
          code: "PULSE_BASE_LIMIT_REACHED",
          status: 409,
          message: "Base limit reached. A Cloud admin can raise the maximum under Administration -> Pulse -> Bases.",
        });
      const [base] = await tx<BaseRow[]>`
      INSERT INTO pulse.bases (short_id, name, description, created_by,retention_days,timezone)
      VALUES (${shortId}, ${name}, ${params.description?.trim() || null}, ${creator}::uuid,${Math.min(30, policy.maxRawRetentionDays)},${timezone})
      RETURNING *
    `;
      if (!base) return fail(err.internal("Failed to create Pulse base"));

      const [access] = await tx<{ id: string }[]>`
      INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${creator}::uuid, ${serviceAccountId}::uuid, 'admin'::auth.permission_level)
      RETURNING id
    `;
      if (!access) return fail(err.internal("Failed to create base access"));
      await tx`
      INSERT INTO pulse.base_access (base_id, access_id)
      VALUES (${base.id}::uuid, ${access.id}::uuid)
    `;
      await insertBaseStore(base.id, policy, tx);
      return ok(base);
    }),
  );

  if (!created.ok) return created;
  await submitBaseLifecycleJob(created.data.id, created.data.short_id);
  return ok(await mapBase(created.data));
};

export const listBaseAccess = async (baseId: string, user: AccessScope): Promise<Result<AccessEntry[]>> => {
  const access = await authorizeBase(baseId, user, "admin");
  if (!access.ok) return fail(access.error);
  const rows = await accessRowsOf(baseIdFor(access.data, "admin"));
  return ok(await resolveDisplayNames(rows.map(mapAccessRow), { permission: "admin" }));
};

/**
 * Gives access to somebody who has none. The account of a person can have an entry at rest, because that person did not
 * manage the base for a while: when they share with it again, this entry is renewed. An entry that counts is changed, not
 * added again.
 * The lock on the base makes two requests at the same moment see each other.
 */
export const grantBaseAccess = async (params: {
  baseId: string;
  user: AccessScope;
  principal: Principal;
  permission: Exclude<PermissionLevel, "none">;
}): Promise<Result<AccessEntry>> => {
  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);

  const created = await accessTransaction(async (tx): Promise<Result<AccessEntry>> => {
    if (
      !(await lockAccessMutationAuthority(
        {
          subject: params.user.authority.accessSubject,
          principal: params.principal,
        },
        tx,
      ))
    )
      return fail(err.forbidden("Access denied"));
    const shortId = await lockBase(params.baseId, tx);
    const active = await requireBaseActive(params.baseId, tx);
    if (!active.ok) return active;
    const authorized = await authorizeBase(params.baseId, params.user, "admin", tx);
    if (!authorized.ok) return authorized;
    const baseId = baseIdFor(authorized.data, "admin");
    const { principal, permission } = params;
    // Only the person who owns an account adds it or makes its entry count again.
    const ownAccount = { resourceAccess: resourceAccessOf(baseId), requestedBy: params.user.authority.accessSubject };
    const known = (await accessRowsOf(baseId, tx)).map(mapAccessRow).filter((entry) => samePrincipal(principal, entry.principal));
    if (known.some((entry) => !entry.atRest)) return fail(err.conflict("This principal already has access to this base"));
    const [resting] = known;
    if (resting) {
      const renewed = await renewAccess({ id: resting.id, permission, ...ownAccount }, tx);
      if (!renewed.ok) return renewed;
      const row = await getAccess({ id: resting.id }, tx);
      return row ? ok(row) : fail(err.internal("Failed to renew access entry"));
    }
    const created = await createAccess({ principal, permission, ...ownAccount, object: baseObject(shortId) }, tx);
    if (!created.ok) return created;
    const row = await getAccess({ id: created.data.id }, tx);
    if (!row) return fail(err.internal("Failed to create access entry"));
    await tx`
      INSERT INTO pulse.base_access (base_id, access_id)
      VALUES (${baseId}::uuid, ${row.id}::uuid)
    `;
    return ok(row);
  });

  if (!created.ok) return fail(created.error);
  const [entry] = await resolveDisplayNames([created.data], { permission: "admin" });
  return entry ? ok(entry) : fail(err.internal("Failed to resolve access entry"));
};

/**
 * Change or remove one base grant under the base row lock, so concurrent changes
 * see each other: the actor must still manage the base, and none of the changes
 * leaves it without a manager.
 */
const changeBaseAccess = (
  params: { baseId: string; accessId: string; user: AccessScope; locale?: string },
  permission: Exclude<PermissionLevel, "none"> | null,
): Promise<Result<void>> =>
  accessTransaction(async (tx): Promise<Result<void>> => {
    if (
      !(await lockAccessMutationAuthority(
        {
          subject: params.user.authority.accessSubject,
          accessId: params.accessId,
        },
        tx,
      ))
    )
      return fail(err.forbidden("Access denied"));
    const shortId = await lockBase(params.baseId, tx);
    const access = await authorizeBase(params.baseId, params.user, "admin", tx);
    if (!access.ok) return fail(access.error);
    const baseId = baseIdFor(access.data, "admin");
    const active = await requireBaseActive(baseId, tx);
    if (!active.ok) return active;
    const before = (await accessRowsOf(baseId, tx)).map((row): AccessEntry & ManagerCandidate => ({
      ...mapAccessRow(row),
      ...(row.account_access ? { serviceAccountFacts: serviceAccountFacts(row) } : {}),
    }));
    if (!before.some((entry) => entry.id === params.accessId)) return fail(err.notFound("Access entry"));
    const after =
      permission === null
        ? before.filter((entry) => entry.id !== params.accessId)
        : before.map((entry) => (entry.id === params.accessId ? { ...entry, permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale: params.locale });
    if (!guarded.ok) return fail(guarded.error);
    return permission === null
      ? deleteAccess({ id: params.accessId }, tx)
      : updateAccess({ id: params.accessId, permission, object: baseObject(shortId) }, tx);
  });

export const updateBaseAccess = (params: {
  baseId: string;
  accessId: string;
  user: AccessScope;
  permission: Exclude<PermissionLevel, "none">;
  locale?: string;
}): Promise<Result<void>> => changeBaseAccess(params, params.permission);

export const revokeBaseAccess = (params: { baseId: string; accessId: string; user: AccessScope; locale?: string }): Promise<Result<void>> =>
  changeBaseAccess(params, null);

export const getBase = async (baseId: string, user: AccessScope): Promise<Result<PulseBase>> => {
  const access = await authorizeBase(baseId, user, "read");
  if (!access.ok) return fail(access.error);
  const [row] = await sql<BaseRow[]>`
    SELECT *, to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_version
    FROM pulse.bases
    WHERE id = ${baseIdFor(access.data, "read")}::uuid
  `;
  return row ? ok((await withMembers([await mapBase(row)], user))[0]!) : fail(err.notFound("Pulse base"));
};

const normalizeBaseName = (input: BaseUpdateInput, existing: BaseRow): string => input.name?.trim() || existing.name;

const normalizeBaseDescription = (input: BaseUpdateInput, existing: BaseRow): string | null =>
  input.description === undefined ? existing.description : input.description?.trim() || null;

const validateRetentionDays = (value: number, label: string): Result<number> =>
  Number.isInteger(value) && value >= 1 && value <= 3650 ? ok(value) : fail(err.badInput(`${label} must be between 1 and 3650 days`));

const validateSensitiveRetentionHours = (value: number): Result<number> =>
  Number.isInteger(value) && value >= 1 && value <= 8760
    ? ok(value)
    : fail(err.badInput("Sensitive retention must be between 1 and 8760 hours"));

const normalizeBaseUpdateValues = (input: BaseUpdateInput, existing: BaseRow): Result<BaseUpdateValues> => {
  const raw = validateRetentionDays(input.rawRetentionDays ?? existing.retention_days, "Raw retention");
  if (!raw.ok) return fail(raw.error);
  const rollup = validateRetentionDays(input.rollupRetentionDays ?? existing.rollup_retention_days, "Rollup retention");
  if (!rollup.ok) return fail(rollup.error);
  const sensitive = validateSensitiveRetentionHours(input.sensitiveRetentionHours ?? existing.sensitive_retention_hours);
  if (!sensitive.ok) return fail(sensitive.error);
  const appearance = BaseAppearanceSchema.safeParse({
    icon: input.icon ?? existing.icon,
    color: input.color ?? existing.color,
    timezone: input.timezone ?? existing.timezone,
  });
  if (!appearance.success) return fail(err.badInput("Use a supported base icon, color and IANA timezone"));
  return ok({
    ...appearance.data,
    name: normalizeBaseName(input, existing),
    description: normalizeBaseDescription(input, existing),
    rawRetentionDays: raw.data,
    rollupRetentionDays: rollup.data,
    sensitiveRetentionHours: sensitive.data,
  });
};

const persistBaseUpdate = async (baseId: string, values: BaseUpdateValues, db: typeof sql = sql): Promise<Result<BaseRow>> => {
  const [row] = await db<BaseRow[]>`
    UPDATE pulse.bases
    SET name = ${values.name},
        icon = ${values.icon}, color = ${values.color}, timezone = ${values.timezone},
        description = ${values.description},
        retention_days = ${values.rawRetentionDays},
        rollup_retention_days = ${values.rollupRetentionDays},
        sensitive_retention_hours = ${values.sensitiveRetentionHours},
        updated_at = now()
    WHERE id = ${baseId}::uuid
    RETURNING *
  `;
  return row ? ok(row) : fail(err.internal("Failed to update Pulse base"));
};

export const updateBase = async (params: {
  baseId: string;
  user: AccessScope;
  icon?: string;
  color?: string;
  timezone?: string;
  name?: string;
  description?: string | null;
  rawRetentionDays?: number;
  rollupRetentionDays?: number;
  sensitiveRetentionHours?: number;
  confirmShorterRetention?: boolean;
  expectedRetention?: BaseRetention;
  clock?: () => Date;
  store?: typeof baseStore;
}): Promise<Result<PulseBase>> => {
  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return access;
  const baseId = baseIdFor(access.data, "admin");
  const active = await requireBaseActive(baseId);
  if (!active.ok) return active;
  const [before] = await sql<BaseRow[]>`SELECT * FROM pulse.bases WHERE id=${baseId}::uuid`;
  if (!before) return fail(err.notFound("Pulse base"));
  const proposed = normalizeBaseUpdateValues(params, before);
  if (!proposed.ok) return proposed;
  const policy = await readBasePolicy();
  if (proposed.data.rawRetentionDays !== before.retention_days && proposed.data.rawRetentionDays > policy.maxRawRetentionDays)
    return fail(err.badInput(`Raw retention must be between 1 and ${policy.maxRawRetentionDays} days`));
  // ClickHouse scans must not hold the row lock that ingest and scrapes share.
  // A confirmed save needs no preview, and so no data store.
  const preview = params.confirmShorterRetention
    ? []
    : await retentionPreview(baseId, before, proposed.data, params.clock, params.store).catch(() => {
        throw new RetentionStoreUnavailable();
      });
  const result = await sql.begin(async (tx): Promise<Result<BaseRow>> => {
    await tx`SELECT id FROM pulse.bases WHERE id=${params.baseId}::uuid FOR UPDATE`;
    const access = await authorizeBase(params.baseId, params.user, "admin", tx);
    if (!access.ok) return access;
    const baseId = baseIdFor(access.data, "admin");
    const active = await requireBaseActive(baseId, tx);
    if (!active.ok) return active;
    const [existing] = await tx<BaseRow[]>`SELECT * FROM pulse.bases WHERE id=${baseId}::uuid`;
    if (!existing) return fail(err.notFound("Pulse base"));
    if (
      existing.retention_days !== before.retention_days ||
      existing.rollup_retention_days !== before.rollup_retention_days ||
      existing.sensitive_retention_hours !== before.sensitive_retention_hours ||
      (params.expectedRetention !== undefined &&
        (existing.retention_days !== params.expectedRetention.rawRetentionDays ||
          existing.rollup_retention_days !== params.expectedRetention.rollupRetentionDays ||
          existing.sensitive_retention_hours !== params.expectedRetention.sensitiveRetentionHours))
    )
      return fail({
        code: "PULSE_BASE_CHANGED",
        status: 409,
        message: "The base changed while the preview was computed. Review the preview again.",
      });
    if (preview.length && !params.confirmShorterRetention)
      return fail({
        code: "PULSE_RETENTION_CONFIRMATION_REQUIRED",
        status: 409,
        message: "Shorter retention removes older data. Confirm the preview to continue.",
        preview,
        previewedFrom: {
          rawRetentionDays: before.retention_days,
          rollupRetentionDays: before.rollup_retention_days,
          sensitiveRetentionHours: before.sensitive_retention_hours,
        },
      });
    // Preserve unrelated concurrent name/description changes when those fields were omitted.
    const values = normalizeBaseUpdateValues(params, existing);
    if (!values.ok) return values;
    const row = await persistBaseUpdate(baseId, values.data, tx);
    if (row.ok) await tx`UPDATE pulse.base_stores SET reconcile_needed=true,updated_at=now() WHERE base_id=${baseId}::uuid`;
    return row;
  });
  if (!result.ok) return result;
  await submitBaseLifecycleJob(result.data.id, result.data.short_id);
  return ok(await mapBase(result.data));
};

export const deleteBase = async (params: { baseId: string; user: AccessScope; expectedUpdatedAt?: string }): Promise<Result<void>> => {
  const [existing] = await sql<BaseRow[]>`SELECT * FROM pulse.bases WHERE id = ${params.baseId}::uuid`;
  if (!existing) return fail(err.notFound("Pulse base"));

  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);

  // Settings reads use the global pool: never wait for a second connection inside the locked transaction.
  const policy = await readBasePolicy();
  const queued = await accessTransaction(async (tx): Promise<Result<void>> => {
    const [locked] = await tx<
      { version: string }[]
    >`SELECT to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS version FROM pulse.bases WHERE id=${params.baseId}::uuid FOR UPDATE`;
    if (params.expectedUpdatedAt !== undefined && locked?.version !== params.expectedUpdatedAt)
      return fail(err.conflict("Base changed; read its current updatedAt and retry."));
    const authorized = await authorizeBase(params.baseId, params.user, "admin", tx);
    if (!authorized.ok) return authorized;
    const baseId = baseIdFor(authorized.data, "admin");
    await insertBaseStore(baseId, policy, tx);
    await tx`UPDATE pulse.base_stores SET reset_generation=reset_generation+1,state='deleting',operation='delete',attempts=0,updated_at=now() WHERE base_id=${baseId}::uuid`;
    await tx`
      UPDATE pulse.bases
      SET deletion_started_at = now(),
          deletion_failed_at = NULL,
          deletion_error = NULL,
          updated_at = now()
      WHERE id = ${baseId}::uuid
    `;
    await tx`
      UPDATE pulse.sources
      SET enabled = FALSE, updated_at = greatest(now(), updated_at)
      WHERE base_id = ${baseId}::uuid
    `;
    await deleteBoundServiceAccounts(baseId, tx);
    return ok();
  });

  if (!queued.ok) return fail(queued.error);
  await submitBaseLifecycleJob(params.baseId, existing.short_id);
  return ok();
};

export const clearBaseData = async (params: { baseId: string; user: AccessScope; expectedUpdatedAt?: string }): Promise<Result<void>> => {
  const [existing] = await sql<BaseRow[]>`SELECT * FROM pulse.bases WHERE id = ${params.baseId}::uuid`;
  if (!existing) return fail(err.notFound("Pulse base"));

  const access = await authorizeBase(params.baseId, params.user, "admin");
  if (!access.ok) return fail(access.error);

  const queued = await sql.begin(async (tx): Promise<Result<void>> => {
    const [locked] = await tx<
      { version: string }[]
    >`SELECT to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS version FROM pulse.bases WHERE id=${params.baseId}::uuid FOR UPDATE`;
    if (params.expectedUpdatedAt !== undefined && locked?.version !== params.expectedUpdatedAt)
      return fail(err.conflict("Base changed; read its current updatedAt and retry."));
    const active = await requireBaseActive(params.baseId, tx);
    if (!active.ok) return active;
    const authorized = await authorizeBase(params.baseId, params.user, "admin", tx);
    if (!authorized.ok) return authorized;
    const baseId = baseIdFor(authorized.data, "admin");
    const [store] = await tx`SELECT write_block_reason FROM pulse.base_stores WHERE base_id=${baseId}::uuid`;
    if (store?.write_block_reason != null)
      return fail({
        code: "PULSE_BASE_WRITE_BLOCKED",
        status: 409,
        message:
          "Writes to this base are blocked after a checkpoint mismatch. A Cloud admin decides under Administration -> Pulse -> Bases.",
      });
    // A clear gets a fresh checkpoint identity; retries of this clear keep the one its first run prepared.
    await tx`UPDATE pulse.base_stores SET reset_generation=reset_generation+1,state='clearing',operation='clear',pending_checkpoint_id=NULL,attempts=0,updated_at=now() WHERE base_id=${baseId}::uuid`;
    await tx`
      UPDATE pulse.bases
      SET data_clear_started_at = now(),
          data_clear_completed_at = NULL,
          data_clear_failed_at = NULL,
          data_clear_error = NULL,
          updated_at = now()
      WHERE id = ${baseId}::uuid
    `;
    return ok();
  });

  if (!queued.ok) return fail(queued.error);
  await submitBaseLifecycleJob(params.baseId, existing.short_id);
  return ok();
};
