import { busyOnLockConflict, sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudResourceRef, RequestActor, User } from "@k2b/cloud/contracts";
import {
  type AccessPrincipalColumns,
  type AccessSubject,
  type Authorized,
  actorCredentialScopeCeiling,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  err,
  fail,
  hasPermission,
  objectOfAccount,
  ok,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
  type Result,
  requestCaller,
} from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { SQLQuery, TransactionSQL } from "bun";

type Entry = { authority: RequestAuthority; ctx: PermissionContext; signal?: AbortSignal };
export type UserScope = Entry & { id: string; user: User };
export type ResourceScope = Entry & { subject: Extract<AccessSubject, { type: "service_account" }> };
export type AccessScope = UserScope | ResourceScope;
export const PULSE_APP_ID = "pulse";
/** A base and a source as Cloud names them for their accounts: always with the short ID. */
export const baseRef = (shortId: string): CloudResourceRef => ({ type: `${PULSE_APP_ID}.base`, id: shortId });
export const sourceRef = (shortId: string): CloudResourceRef => ({ type: `${PULSE_APP_ID}.source`, id: shortId });

/** The short ID of the source that the calling account belongs to. Such an account sends to its source and reads nothing. */
export const sourceOfAccount = (authority: RequestAuthority): string | null => {
  const object = objectOfAccount(authority);
  return object && object.type === sourceRef(object.id).type ? object.id : null;
};

/** The scopes that let a sign-in send measurements. */
export const SENDING_SCOPES = ["pulse:ingest", "write", "admin"] as const;
/** Whether the sign-in itself allows to send. An API key sets no limit, an OAuth sign-in has to name one of the scopes. */
export const signInMaySend = (authority: RequestAuthority): boolean => {
  const { credential } = requestCaller(authority);
  return credential !== null && (credential.scopes === null || SENDING_SCOPES.some((scope) => credential.scopes?.includes(scope)));
};

/** The account that acts, as Pulse stores it: a person as `user`. Whose rights apply is another question. */
export const actingAccount = (authority: RequestAuthority): { kind: "user" | "service_account"; id: string } => {
  const { account } = requestCaller(authority);
  return { kind: account.kind === "person" ? "user" : account.kind, id: account.id };
};

export const scopeFromAuthority = (authority: RequestAuthority, signal?: AbortSignal): Result<AccessScope> => {
  const { accessSubject: subject } = authority;
  const denied = fail(err.forbidden("Resource access subject does not match the authenticated actor"));
  const { account, person: user } = requestCaller(authority);
  const entry = { authority, ctx: createPermissionContext(authority, { app: PULSE_APP_ID, signal }), signal };
  if (subject.type === "user") {
    if (!user || user.id !== subject.userId) return denied;
    return ok({ ...entry, id: user.id, user });
  }
  if (account.kind !== "service_account" || user || subject.serviceAccountId !== account.id) return denied;
  return ok({ ...entry, subject });
};

export const capabilityScope = (context: CapabilityExecutionContext) => {
  const authority = context.authority;
  if (!authority) return fail(err.forbidden("Missing request authority"));
  // The dispatcher supplies the same actor and subject to the handler and the authority.
  if (authority.actor !== context.actor || authority.accessSubject !== context.accessSubject)
    return fail(err.forbidden("Capability identity does not match the request authority"));
  return scopeFromAuthority(authority, context.signal);
};

export type BaseIdentity = { actor: RequestActor; accessSubject: AccessSubject; scope: Result<AccessScope> };
export const identityScope = (input: BaseIdentity): Result<AccessScope> => {
  if (!input.scope.ok) return input.scope;
  const { authority } = input.scope.data;
  if (authority.actor !== input.actor || authority.accessSubject !== input.accessSubject) return fail(err.forbidden("Access denied"));
  return input.scope;
};

export const userIdForScope = (scope: AccessScope) => ("id" in scope ? scope.id : null);
export const canRequestPermission = (scope: AccessScope, minimum: PermissionLevel) =>
  hasPermission(actorCredentialScopeCeiling(scope.authority, PULSE_APP_ID), minimum);

/** Whose entries in `pulse.base_access` decide what this account reads, or null for one that reads nothing. */
const readingSubject = (authority: RequestAuthority): AccessSubject | null =>
  sourceOfAccount(authority) === null ? authority.accessSubject : null;
export const readableSubject = (scope: AccessScope) => (canRequestPermission(scope, "read") ? readingSubject(scope.authority) : null);

/** Whether a joined `auth.access a` row applies to the subject, and the level it gives. */
export const grantOf = (subject: AccessSubject) => {
  const columns: AccessPrincipalColumns & { permission: SQLQuery } = {
    userId: sql`a.user_id`,
    groupId: sql`a.group_id`,
    serviceAccountId: sql`a.service_account_id`,
    authenticatedOnly: sql`a.authenticated_only`,
    basisId: sql`a.basis_id`,
    basisInherited: sql`a.basis_inherited`,
    permission: sql`a.permission`,
  };
  return { matches: buildAccessPrincipalCondition({ subject, columns }), level: buildAccessPrincipalPermission({ subject, columns }) };
};

const baseGrants = defineFactLoader<string, PermissionLevel>({
  name: "pulse.base",
  canonicalize: (id) => (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : null),
  load: async (authority, ids, db) => {
    const subject = readingSubject(authority);
    if (!subject) return new Map();
    const { matches, level } = grantOf(subject);
    const rows = await db<{ base_id: string; permission: PermissionLevel }[]>`
      SELECT ba.base_id,MAX(${level})::text AS permission
      FROM pulse.base_access ba
      JOIN auth.access a ON a.id=ba.access_id
      WHERE ba.base_id=ANY(${toPgUuidArray([...ids])}::uuid[])
        AND ${matches}
      GROUP BY ba.base_id`;
    return new Map(rows.map((row) => [row.base_id, row.permission]));
  },
});
const baseRule = defineRule({ name: "pulse.base", loader: baseGrants, decide: (level) => level });
type Minimum = Exclude<PermissionLevel, "none">;
export const baseIdFor = <L extends Minimum>(proof: Authorized<typeof baseRule, L>, minimum: L) => authorizedId(proof, baseRule, minimum);
const contextIn = (scope: AccessScope, db: typeof sql) =>
  db === sql ? scope.ctx : createPermissionContext(scope.authority, { app: PULSE_APP_ID, db, signal: scope.signal });
export const authorizeBase = <L extends Minimum>(id: string, scope: AccessScope, minimum: L, db: typeof sql = sql) =>
  contextIn(scope, db).require(baseRule, id, minimum, err.forbidden("Access denied"));
export const mayAdministerBase = async (id: string, scope: AccessScope) => (await authorizeBase(id, scope, "admin")).ok;
export const baseLevel = (id: string, scope: AccessScope, db: typeof sql = sql) => contextIn(scope, db).level(baseRule, id);

// This is a partial projection. A single unreadable member list must not hide the other bases.
export const adminBaseIdsAmong = async (scope: AccessScope, ids: readonly string[]) => {
  if (!canRequestPermission(scope, "admin")) return new Set<string>();
  const levels = await scope.ctx.factsMany(baseGrants, ids);
  const candidates = [...levels].flatMap(([id, level]) => (level === "admin" ? [id] : []));
  const admins = await scope.ctx.requireMany(baseRule, candidates, "admin");
  return new Set(admins.ok ? admins.data.map((proof) => baseIdFor(proof, "admin")) : []);
};

export const listBaseIdsVisibleTo = async (
  scope: AccessScope,
  /** `deleting` lists only bases in deletion that the scope administers, so their admin can follow or resume it. */
  params: { query?: string | null; limit?: number; offset?: number; deleting?: boolean } = {},
): Promise<string[]> => {
  const subject = readableSubject(scope);
  if (!subject || (params.deleting && !canRequestPermission(scope, "admin"))) return [];

  const { matches, level } = grantOf(subject);
  const query = params.query?.trim() || null;
  const pattern = query ? `%${query.replace(/([\\%_])/g, "\\$1")}%` : null;
  const limit = params.limit === undefined ? null : Math.min(1_000, Math.max(1, params.limit));
  const offset = Math.max(0, params.offset ?? 0);
  const rows = await sql<{ id: string }[]>`
    SELECT visible.id
    FROM (
      SELECT DISTINCT ba.base_id AS id, b.updated_at, b.name
      FROM pulse.base_access ba
      JOIN auth.access a ON a.id = ba.access_id
      JOIN pulse.bases b ON b.id = ba.base_id
      WHERE ${matches}
        AND a.permission <> 'none'
        AND ${params.deleting ? sql`b.deletion_started_at IS NOT NULL AND ${level} = 'admin'` : sql`b.deletion_started_at IS NULL`}
        AND (${pattern}::text IS NULL OR b.name ILIKE ${pattern} ESCAPE '\\' OR b.description ILIKE ${pattern} ESCAPE '\\')
    ) visible
    ORDER BY visible.updated_at DESC, visible.name ASC, visible.id ASC
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  return rows.map((row) => row.id);
};

/**
 * For every request that locks a base. A change of access holds an account and then waits for the base, while the deletion of
 * a base holds the base and then waits for its accounts. When PostgreSQL ends one of the requests that wait, the answer is
 * 409 and the person can try again.
 */
export const baseTransaction = <T>(run: (tx: TransactionSQL) => Promise<T>): Promise<T> => busyOnLockConflict(() => sql.begin(run));

/** Locks the base, so it belongs into `baseTransaction` or into a transaction that handles a lock conflict itself. */
export const requireBaseActive = async (baseId: string, db: typeof sql): Promise<Result<void>> => {
  const [base] = await db`SELECT id FROM pulse.bases WHERE id=${baseId}::uuid FOR SHARE`;
  if (!base) return fail(err.notFound("Pulse base"));
  const [row] = await db<{ state: string }[]>`SELECT state FROM pulse.base_stores WHERE base_id=${baseId}::uuid FOR SHARE`;
  return row?.state === "active"
    ? ok()
    : fail(err.conflict("Pulse base is not active. Wait for its operation or retry the failed operation."));
};
export const requireBaseWritable = async (baseId: string, db: typeof sql): Promise<Result<void>> => {
  const active = await requireBaseActive(baseId, db);
  if (!active.ok) return active;
  const [row] = await db`SELECT write_block_reason FROM pulse.base_stores WHERE base_id=${baseId}::uuid FOR SHARE`;
  return row?.write_block_reason
    ? fail({
        code: "PULSE_BASE_WRITE_BLOCKED",
        status: 409,
        message: "Pulse base writes are blocked. A Cloud admin must recheck or recreate its data store.",
      })
    : ok();
};

/** A shared store outage remains relevant while any active base is administered. */
export const hasBaseAdminRecipient = async (userId: string, baseId?: string): Promise<boolean> => {
  const { matches } = grantOf({ type: "user", userId });
  const rows = await sql`SELECT 1 FROM pulse.base_access ba JOIN pulse.bases b ON b.id=ba.base_id JOIN auth.access a ON a.id=ba.access_id
    WHERE (${baseId ?? null}::uuid IS NULL AND b.deletion_started_at IS NULL OR b.id=${baseId ?? null}::uuid) AND a.permission='admin' AND ${matches} LIMIT 1`;
  return rows.length > 0;
};
