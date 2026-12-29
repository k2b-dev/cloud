import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, RequestActor, User } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  type Authorized,
  actorCredentialScopeCeiling,
  authorizedId,
  buildAccessPrincipalCondition,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  err,
  fail,
  hasPermission,
  ok,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
  type Result,
} from "@k2b/cloud/server";
import { serviceAccountUsesOwnGrants, toPgUuidArray } from "@k2b/cloud/services";

type Entry = { authority: RequestAuthority; ctx: PermissionContext; signal?: AbortSignal };
export type UserScope = Entry & { id: string; user: User };
export type ResourceScope = Entry & {
  subject: Extract<AccessSubject, { type: "service_account" }>;
  serviceAccount: Extract<RequestActor, { kind: "service_account" }>["serviceAccount"];
  scopes: readonly string[];
};
export type AccessScope = UserScope | ResourceScope;
export const PULSE_BASE_RESOURCE_TYPE = "pulse_base";

export const accessScopeFor = (actor: RequestActor, accessSubject: AccessSubject) =>
  scopeFromAuthority({
    actor,
    accessSubject,
    credentialKind: actor.delegation
      ? "invocation"
      : actor.kind === "user"
        ? actor.oauthScopes
          ? "oauth"
          : "session"
        : actor.credentialId
          ? "api_key"
          : "oauth",
    scopes: actor.kind === "user" ? [...(actor.oauthScopes ?? [])] : actor.scopes,
  });

export const scopeFromAuthority = (authority: RequestAuthority, signal?: AbortSignal): Result<AccessScope> => {
  const { actor, accessSubject: subject } = authority;
  const denied = fail(err.forbidden("Resource access subject does not match the authenticated actor"));
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  const entry = { authority, ctx: createPermissionContext(authority, { signal }), signal };
  if (subject.type === "user") {
    if (!user || user.id !== subject.userId || (actor.kind === "service_account" && actor.serviceAccount.kind !== "user_delegated"))
      return denied;
    return ok({ ...entry, id: user.id, user });
  }
  if (actor.kind !== "service_account" || user || subject.serviceAccountId !== actor.serviceAccount.id) return denied;
  return ok({ ...entry, subject, serviceAccount: actor.serviceAccount, scopes: actor.scopes });
};

export const capabilityScope = (context: CapabilityExecutionContext) => {
  const authority = context.authority;
  if (!authority) return fail(err.forbidden("Missing request authority"));
  // The dispatcher supplies the same actor and subject to the handler and the authority.
  if (authority.actor !== context.actor || authority.accessSubject !== context.accessSubject)
    return fail(err.forbidden("Capability identity does not match the request authority"));
  return scopeFromAuthority(authority, context.signal);
};

export type BaseIdentity = { actor: RequestActor; accessSubject: AccessSubject; scope?: Result<AccessScope> };
export const identityScope = (input: BaseIdentity): Result<AccessScope> => {
  if (!input.scope) return accessScopeFor(input.actor, input.accessSubject);
  if (!input.scope.ok) return input.scope;
  const { authority } = input.scope.data;
  if (authority.actor !== input.actor || authority.accessSubject !== input.accessSubject) return fail(err.forbidden("Access denied"));
  return input.scope;
};

export const userIdForScope = (scope: AccessScope) => ("id" in scope ? scope.id : null);
export const canRequestPermission = (scope: AccessScope, minimum: PermissionLevel) =>
  hasPermission(actorCredentialScopeCeiling(scope.authority, null), minimum);

const visibilityFor = ({ actor, accessSubject }: RequestAuthority) => {
  if (actor.kind !== "service_account" || actor.delegatedUser || serviceAccountUsesOwnGrants(actor.serviceAccount.kind))
    return { subject: accessSubject, boundBaseShortId: null };
  const account = actor.serviceAccount;
  if (
    account.kind !== "resource_bound" ||
    account.appId !== "pulse" ||
    account.resourceType !== PULSE_BASE_RESOURCE_TYPE ||
    !account.resourceId
  )
    return null;
  return { subject: accessSubject, boundBaseShortId: account.resourceId };
};
export const readableScopeFilter = (scope: AccessScope) => (canRequestPermission(scope, "read") ? visibilityFor(scope.authority) : null);

// Pulse binds a credential to the public short ID while grants belong to the UUID.
const baseGrants = defineFactLoader<string, PermissionLevel>({
  name: "pulse.base",
  canonicalize: (id) => (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : null),
  load: async (authority, ids, db) => {
    const visibility = visibilityFor(authority);
    if (!visibility) return new Map();
    const bound = visibility.boundBaseShortId;
    const principalMatch = buildAccessPrincipalCondition({
      subject: visibility.subject,
      columns: {
        userId: sql`a.user_id`,
        groupId: sql`a.group_id`,
        serviceAccountId: sql`a.service_account_id`,
        authenticatedOnly: sql`a.authenticated_only`,
      },
    });
    const rows = await db<{ base_id: string; permission: PermissionLevel }[]>`
      SELECT ba.base_id,MAX(a.permission)::text AS permission
      FROM pulse.base_access ba
      JOIN pulse.bases b ON b.id=ba.base_id
      JOIN auth.access a ON a.id=ba.access_id
      WHERE ba.base_id=ANY(${toPgUuidArray([...ids])}::uuid[])
        AND (${bound}::text IS NULL OR b.short_id=${bound})
        AND ${principalMatch}
      GROUP BY ba.base_id`;
    return new Map(rows.map((row) => [row.base_id, row.permission]));
  },
});
const baseRule = defineRule({ name: "pulse.base", loader: baseGrants, decide: (level) => level });
type Minimum = Exclude<PermissionLevel, "none">;
export const baseIdFor = <L extends Minimum>(proof: Authorized<typeof baseRule, L>, minimum: L) => authorizedId(proof, baseRule, minimum);
export const authorizeBase = <L extends Minimum>(id: string, scope: AccessScope, minimum: L, db: typeof sql = sql) => {
  const ctx = db === sql ? scope.ctx : createPermissionContext(scope.authority, { db, signal: scope.signal });
  return ctx.require(baseRule, id, minimum, err.forbidden("Access denied"));
};
export const mayAdministerBase = async (id: string, scope: AccessScope) => (await authorizeBase(id, scope, "admin")).ok;
export const baseLevel = (id: string, scope: AccessScope) => scope.ctx.level(baseRule, id);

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
  const visibility = readableScopeFilter(scope);
  if (!visibility || (params.deleting && !canRequestPermission(scope, "admin"))) return [];

  const principalMatch = buildAccessPrincipalCondition({
    subject: visibility.subject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
    },
  });
  const query = params.query?.trim() || null;
  const pattern = query ? `%${query.replace(/([\\%_])/g, "\\$1")}%` : null;
  // Only the filters in use: `NULL OR …` makes PostgreSQL expect a single base and look up every access entry of Pulse.
  const bindingMatch = visibility.boundBaseShortId ? sql`b.short_id = ${visibility.boundBaseShortId}` : sql`true`;
  const queryMatch = pattern ? sql`(b.name ILIKE ${pattern} ESCAPE '\\' OR b.description ILIKE ${pattern} ESCAPE '\\')` : sql`true`;
  const limit = params.limit === undefined ? null : Math.min(1_000, Math.max(1, params.limit));
  const offset = Math.max(0, params.offset ?? 0);
  const rows = await sql<{ id: string }[]>`
    SELECT visible.id
    FROM (
      SELECT DISTINCT ba.base_id AS id, b.updated_at, b.name
      FROM pulse.base_access ba
      JOIN auth.access a ON a.id = ba.access_id
      JOIN pulse.bases b ON b.id = ba.base_id
      WHERE ${principalMatch}
        AND a.permission <> 'none'
        AND ${bindingMatch}
        AND ${params.deleting ? sql`b.deletion_started_at IS NOT NULL AND a.permission = 'admin'` : sql`b.deletion_started_at IS NULL`}
        AND ${queryMatch}
    ) visible
    ORDER BY visible.updated_at DESC, visible.name ASC, visible.id ASC
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  return rows.map((row) => row.id);
};

export const requireBaseActive = async (baseId: string, db: typeof sql = sql): Promise<Result<void>> => {
  const [base] = await db`SELECT id FROM pulse.bases WHERE id=${baseId}::uuid FOR SHARE`;
  if (!base) return fail(err.notFound("Pulse base"));
  const [row] = await db<{ state: string }[]>`SELECT state FROM pulse.base_stores WHERE base_id=${baseId}::uuid FOR SHARE`;
  return row?.state === "active"
    ? ok()
    : fail(err.conflict("Pulse base is not active. Wait for its operation or retry the failed operation."));
};
export const requireBaseWritable = async (baseId: string, db: typeof sql = sql): Promise<Result<void>> => {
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
  const principalMatch = buildAccessPrincipalCondition({
    subject: { type: "user", userId },
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
    },
  });
  const rows = await sql`SELECT 1 FROM pulse.base_access ba JOIN pulse.bases b ON b.id=ba.base_id JOIN auth.access a ON a.id=ba.access_id
    WHERE ${baseId ? sql`b.id=${baseId}::uuid` : sql`b.deletion_started_at IS NULL`} AND a.permission='admin' AND ${principalMatch} LIMIT 1`;
  return rows.length > 0;
};
