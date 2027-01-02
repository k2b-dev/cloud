import { busyOnLockConflict, sql } from "@k2b/cloud";
import {
  type AccessMember,
  type CapabilityExecutionContext,
  CODE_LIST_MAX_ITEMS,
  type ResourcePrincipal,
  toAccessMember,
} from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  type AccessSubject,
  type Authorized,
  accessAtRest,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessServiceAccountCondition,
  createAccess,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  hasPermission,
  listUsersWithAccess,
  lockAccessMutationAuthority,
  type PermissionContext,
  type PermissionLevel,
  type Principal,
  type RequestAuthority,
  renewAccess,
  resolveDisplayNames,
  updateAccess,
  userFromActor,
} from "@k2b/cloud/server";
import { accounts, audit, toPgTextArray } from "@k2b/cloud/services";
import { organizationAccountSql } from "@k2b/cloud/services/accounts/group-sql";
import { resolveResourceReaders } from "@k2b/cloud/services/identity";
import { type ServiceAccountFactsRow, serviceAccountFacts, serviceAccountFactsSql } from "@k2b/cloud/services/service-accounts";
import { err, fail, ok, type Result, tryCatch, unwrap } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { z } from "zod";
import { MAIL_APP_ID, MAILBOX_RESOURCE_TYPE } from "../app-identity";
import { auditActorFromRequest, capByCredentialScopes, type MailRequestContext, userBackedActor, type WholeMailRequest } from "./auth";

type SqlClient = typeof sql;

/**
 * For a request that locks a mailbox. The deletion of a mailbox holds it and waits for its service accounts, while a change
 * of access holds an account and waits for the mailbox. PostgreSQL can end any request that waits with them. It has
 * changed nothing then, and the person can try again.
 */
export const mailboxTransaction = <T>(run: (tx: TransactionSQL) => Promise<T>): Promise<T> => busyOnLockConflict(() => sql.begin(run));

/**
 * Matches an `auth.access` row (aliased `a`) against the subject making the
 * request.
 *
 * Mail used to spell this out per query as a recursive group CTE plus three
 * `OR`ed columns. That covered direct user, service-account and group grants
 * and silently ignored the other two principal tiers the platform supports, so
 * a mailbox shared with every authenticated user was invisible to everybody.
 * The shared builder covers all five tiers and resolves nested membership from
 * the subject, which is the only trustworthy source.
 */
export const mailboxAccessPrincipalCondition = (subject: AccessSubject | null) =>
  buildAccessPrincipalCondition({
    subject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      // A mailbox has no public entry, see `assertShareablePrincipal()`.
      permission: null,
    },
  });

type DbAccess = {
  id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date | string;
  at_rest: boolean;
  scope: MailboxAccessScope;
};

/**
 * Where a mailbox grant applies: `mailbox` covers every conversation, `assigned` only the
 * conversations assigned to the principal. Assigned grants live in `mail.mailbox_assigned_access`
 * and allow read or write; they never manage the mailbox.
 */
export type MailboxAccessScope = "mailbox" | "assigned";

/** A mailbox grant as the access API returns it; `scope` is present only for an assigned-only grant. */
export type MailboxAccessEntry = AccessEntry & { scope?: "assigned" };

const principalFromRow = (row: DbAccess): Principal => {
  if (row.user_id) return { type: "user", userId: row.user_id };
  if (row.group_id) return { type: "group", groupId: row.group_id };
  if (row.service_account_id) return { type: "service_account", serviceAccountId: row.service_account_id };
  if (row.authenticated_only) return { type: "authenticated" };
  return { type: "public" };
};

const mapAccess = (row: DbAccess): MailboxAccessEntry => ({
  id: row.id,
  principal: principalFromRow(row),
  permission: row.permission,
  createdAt: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString(),
  ...(row.at_rest ? { atRest: true as const } : {}),
  ...(row.scope === "assigned" ? { scope: "assigned" as const } : {}),
});

const assertShareablePrincipal = (principal: Principal): Result<void> => {
  if (principal.type === "user" || principal.type === "group" || principal.type === "service_account") return ok();
  return fail(err.badInput("Mailboxes can be shared only with users, groups, or service accounts"));
};

/** Assigned-only grants cover a principal's assignments; they never confer mailbox administration. */
const assertGrantShape = (principal: Principal, permission: Exclude<PermissionLevel, "none">, scope: MailboxAccessScope): Result<void> => {
  const shareable = assertShareablePrincipal(principal);
  if (!shareable.ok || scope === "mailbox") return shareable;
  if (permission === "admin") return fail(err.badInput("Access to assigned conversations allows read or write, not administration"));
  return ok();
};

/** Both grant tables of one mailbox, each row with the scope it applies to. */
export const accessRows = (mailboxId: string) => sql`
  SELECT ma.access_id, 'mailbox'::text AS scope
  FROM mail.mailbox_access ma
  WHERE ma.mailbox_id = ${mailboxId}::uuid
  UNION ALL
  SELECT assigned.access_id, 'assigned'::text AS scope
  FROM mail.mailbox_assigned_access assigned
  WHERE assigned.mailbox_id = ${mailboxId}::uuid
`;

/**
 * What the grant of an account with rights of its own can rest on: only entries for the whole mailbox. An assigned-only
 * grant never manages, so it never carries another one.
 */
const mailboxResourceAccess = (mailboxId: string) => ({
  own: sql`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`,
  inherited: null,
});

/** This mailbox as Cloud names it, also for the accounts that belong to it. */
const mailboxObject = (shortId: string) => ({ type: `${MAIL_APP_ID}.${MAILBOX_RESOURCE_TYPE}`, id: shortId });

const lockMailbox = async (mailboxId: string, db: SqlClient): Promise<{ short_id: string } | undefined> => {
  const [row] = await db<{ short_id: string }[]>`
    SELECT short_id
    FROM mail.mailboxes
    WHERE id = ${mailboxId}::uuid AND deleted_at IS NULL
    FOR UPDATE
  `;
  return row;
};

export const isCurrentActorActive = async (context: MailRequestContext, db: SqlClient = sql): Promise<boolean> => {
  if (context.actor.kind === "user") {
    const [row] = await db<{ active: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM auth.users
        WHERE id = ${context.actor.user.id}::uuid
          AND (account_expires IS NULL OR account_expires > now())
      ) AS active
    `;
    return row?.active === true;
  }
  const [row] = await db<{ active: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM auth.service_accounts service_account
      WHERE service_account.id = ${context.actor.serviceAccount.id}::uuid
        AND service_account.status = 'active'
        AND (
          service_account.owned_by_user_id IS NULL
          OR EXISTS (
            SELECT 1
            FROM auth.users owner
            WHERE owner.id = service_account.owned_by_user_id AND owner.status = 'active'
              AND (owner.account_expires IS NULL OR owner.account_expires > now())
          )
        )
    ) AS active
  `;
  return row?.active === true;
};

type CurrentUserLoader = typeof accounts.users.get;

export const isCurrentPlatformAdmin = async (
  context: MailRequestContext,
  loadCurrentUser: CurrentUserLoader = accounts.users.get,
): Promise<boolean> => {
  const user = userBackedActor(context);
  // The reload only confirms the role is still current. It never adds one the request lacks:
  // the mobile app's session, also through an invocation, carries no administrator role.
  if (!user?.roles.includes("admin")) return false;
  const currentUser = await loadCurrentUser({ id: user.id });
  return currentUser?.roles.includes("admin") === true && !accounts.model.isAccountExpired(currentUser.accountExpires);
};

const principalColumnMatch = (principal: Principal) => {
  if (principal.type === "user") return sql`a.user_id = ${principal.userId}::uuid`;
  if (principal.type === "group") return sql`a.group_id = ${principal.groupId}::uuid`;
  if (principal.type === "service_account") return sql`a.service_account_id = ${principal.serviceAccountId}::uuid`;
  return null;
};

/** The principal's grant on the mailbox in either scope; a principal holds at most one. */
export const getPrincipalGrant = async (mailboxId: string, principal: Principal, db: SqlClient): Promise<DbAccess | null> => {
  const match = principalColumnMatch(principal);
  if (!match) return null;
  const [row] = await db<DbAccess[]>`
    SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      ${accessAtRest()} AS at_rest, grants.scope
    FROM (${accessRows(mailboxId)}) grants
    JOIN auth.access a ON a.id = grants.access_id
    WHERE ${match}
    LIMIT 1
  `;
  return row ?? null;
};

/**
 * The request's mailbox-wide permission. A grant that covers only assigned conversations counts as
 * `none` here, so every path that does not ask for conversation-level access refuses such people.
 */
export const getMailboxPermission = async (
  context: MailRequestContext,
  mailboxId: string,
  db: SqlClient = sql,
): Promise<PermissionLevel> => {
  const allowed = await requireMailboxPermission(context, mailboxId, "read", db);
  return allowed.ok ? allowed.data : "none";
};

const PERMISSION_ORDER = () => sql`
  CASE a.permission
    WHEN 'admin' THEN 3
    WHEN 'write' THEN 2
    WHEN 'read' THEN 1
    ELSE 0
  END DESC
`;

// A view has one authority and one executor. Direct service calls and each transaction
// get fresh decisions, even if the caller passed an already admitted view.
const views = new WeakMap<MailRequestContext, { authority: RequestAuthority; permissions: PermissionContext }>();
const projectedAuthority = (context: MailRequestContext): RequestAuthority => ({
  actor: context.actor,
  accessSubject: context.accessSubject,
  credentialKind: "invocation",
  scopes: context.actor.kind === "service_account" ? context.actor.scopes : [],
});
export const withOneAccessRead = <T extends MailRequestContext>(
  context: T,
  authority: RequestAuthority = views.get(context)?.authority ?? projectedAuthority(context),
): T => {
  const scoped = { ...context };
  views.set(scoped, { authority, permissions: createPermissionContext(authority, { app: MAIL_APP_ID, signal: context.signal }) });
  return scoped;
};
export const forMailboxView = (context: MailRequestContext) => (views.has(context) ? context : withOneAccessRead(context));
/** Project only the fields Mail services use. Do not retain capability inputs or caller credentials in service payloads. */
export const capabilityRequest = (context: CapabilityExecutionContext): MailRequestContext => {
  const request: WholeMailRequest = {
    signal: context.signal,
    actor: context.actor,
    accessSubject: context.accessSubject,
    requestId: context.requestId,
    locale: context.locale,
  };
  const view = views.get(context);
  if (!view) {
    // Streams and event readers enter independently of a query, review or action.
    if (!context.authority) throw new Error("Missing Mail capability authority");
    return withOneAccessRead(request, context.authority);
  }
  views.set(request, view);
  return request;
};
const mailboxPermissions = (context: MailRequestContext, db: SqlClient) => {
  const view = views.get(context);
  if (view && db === sql) return view.permissions;
  return createPermissionContext(view?.authority ?? projectedAuthority(context), { app: MAIL_APP_ID, db, signal: context.signal });
};

const mailboxFacts = defineFactLoader<string, { mailbox: PermissionLevel; assigned: PermissionLevel; deleted: PermissionLevel }>({
  name: "mail.mailbox.facts",
  canonicalize: (id) => (z.guid().safeParse(id).success ? id.toLowerCase() : null),
  load: async (scope, open, db) => {
    if (!open.length || !(await isCurrentActorActive(scope, db))) return new Map();
    const levels = await getEffectivePermissions(
      {
        resources: open.flatMap((id) => [
          {
            subject: scope.accessSubject,
            accessIds: sql`SELECT ma.access_id FROM mail.mailbox_access ma
              JOIN mail.mailboxes m ON m.id=ma.mailbox_id WHERE m.id=${id}::uuid AND m.deleted_at IS NULL`,
          },
          {
            subject: scope.accessSubject,
            // With the entries for the whole mailbox, because the grant of an account with rights of its own rests on one of
            // them. It counts only next to its basis. They change nothing else: `mailbox` wins wherever one of them applies.
            accessIds: sql`SELECT grants.access_id FROM (${accessRows(id)}) grants
              JOIN mail.mailboxes m ON m.id=${id}::uuid AND m.deleted_at IS NULL`,
          },
          {
            subject: scope.accessSubject,
            accessIds: sql`SELECT ma.access_id FROM mail.mailbox_access ma
              JOIN mail.mailboxes m ON m.id=ma.mailbox_id WHERE m.id=${id}::uuid AND m.deleted_at IS NOT NULL`,
          },
        ]),
      },
      db,
    );
    return new Map(
      open.map((id, i) => [
        id,
        {
          mailbox: levels[i * 3] ?? "none",
          assigned: assignedPermission(levels[i * 3 + 1] ?? "none"),
          deleted: levels[i * 3 + 2] ?? "none",
        },
      ]),
    );
  },
});
export const mailboxRule = defineRule({ name: "mail.mailbox", loader: mailboxFacts, decide: (f) => f.mailbox });
export const conversationRule = defineRule({
  name: "mail.mailbox.conversations",
  loader: mailboxFacts,
  decide: (f) => (f.mailbox !== "none" ? f.mailbox : f.assigned),
});
const lifecycleRule = defineRule({
  name: "mail.mailbox.lifecycle",
  loader: mailboxFacts,
  decide: (f) => (f.mailbox !== "none" ? f.mailbox : f.deleted),
});

/** An assigned-only grant never administers the mailbox, whatever the row says. */
const assignedPermission = (permission: PermissionLevel): PermissionLevel => (permission === "admin" ? "write" : permission);

/**
 * What a request may see in one mailbox: every conversation (`mailbox`), or only the conversations
 * assigned to its principal (`assigned`). A mailbox-wide grant wins over an assigned-only one.
 */
export type MailboxAccess =
  | { scope: "mailbox"; permission: Exclude<PermissionLevel, "none"> }
  | ({ scope: "assigned"; permission: "read" | "write" } & (
      | { userId: string; serviceAccountId?: never }
      | { serviceAccountId: string; userId?: never }
    ));

const accessFromGrants = (
  context: Pick<MailRequestContext, "accessSubject">,
  grants: { mailbox: PermissionLevel; assigned: PermissionLevel },
): MailboxAccess | null => {
  if (grants.mailbox !== "none") return { scope: "mailbox", permission: grants.mailbox };
  if (grants.assigned !== "read" && grants.assigned !== "write") return null;
  return context.accessSubject.type === "service_account"
    ? { scope: "assigned", permission: grants.assigned, serviceAccountId: context.accessSubject.serviceAccountId }
    : { scope: "assigned", permission: grants.assigned, userId: context.accessSubject.userId };
};

export const getMailboxAccess = async (
  context: MailRequestContext,
  mailboxId: string,
  db: SqlClient = sql,
): Promise<MailboxAccess | null> => {
  const result = await requireMailboxAccess(context, mailboxId, "read", db);
  return result.ok ? result.data : null;
};

const admittedAccess = async <L extends "read" | "write">(
  context: MailRequestContext,
  permissions: PermissionContext,
  proof: Authorized<typeof conversationRule, L>,
  required: L,
) => {
  const id = authorizedId(proof, conversationRule, required);
  const mailbox = await permissions.level(mailboxRule, id);
  const permission = await permissions.level(conversationRule, id);
  const access = accessFromGrants(context, { mailbox, assigned: permission });
  return access ? ok({ proof, access }) : fail(err.forbidden("Access denied"));
};

/** Batch projection of getMailboxAccess's admin tier: assigned-only grants never manage a mailbox. */
export const managedMailboxOwners = async (ids: string[], context: MailRequestContext) => {
  if (!ids.length || capByCredentialScopes(context, "admin") !== "admin" || !(await isCurrentActorActive(context))) return [];
  return sql<{ id: string; short_id: string; name: string }[]>`SELECT m.id,m.short_id,m.name FROM mail.mailboxes m
    WHERE m.short_id=ANY(${sql.array(ids, "text")}) AND m.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM mail.mailbox_access ma JOIN auth.access a ON a.id=ma.access_id
      WHERE ma.mailbox_id=m.id AND a.permission='admin' AND ${mailboxAccessPrincipalCondition(context.accessSubject)}) ORDER BY m.short_id`;
};

/** Exact public ID or case-insensitive name; assigned-only access is never management. */
export const lookupManagedMailboxOwners = async (reference: string, context: MailRequestContext) => {
  if (capByCredentialScopes(context, "admin") !== "admin" || !(await isCurrentActorActive(context))) return [];
  const managed = sql`m.deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM mail.mailbox_access ma JOIN auth.access a ON a.id=ma.access_id
        WHERE ma.mailbox_id=m.id AND a.permission='admin' AND ${mailboxAccessPrincipalCondition(context.accessSubject)})`;
  const id = z.uuid().safeParse(reference).success ? sql`m.id=${reference}::uuid` : sql`m.short_id=${reference}`;
  const exact = await sql<{ id: string; short_id: string; name: string }[]>`SELECT m.id,m.short_id,m.name FROM mail.mailboxes m
    WHERE ${id} AND ${managed}`;
  if (exact.length) return exact;
  return sql<{ id: string; short_id: string; name: string }[]>`SELECT m.id,m.short_id,m.name FROM mail.mailboxes m
    WHERE lower(m.name)=lower(${reference}) AND ${managed}
    ORDER BY m.short_id LIMIT ${CODE_LIST_MAX_ITEMS + 1}`;
};

/** Current mailbox readers in either Mail scope, independent of credential scopes. */
export const readableMailboxPrincipals = async (
  mailboxId: string,
  principals: readonly ResourcePrincipal[],
): Promise<ResourcePrincipal[]> => {
  const readers = await resolveResourceReaders(principals);
  const permissions = await getEffectivePermissions({
    accessIds: sql`SELECT grants.access_id FROM (${accessRows(mailboxId)}) grants
      JOIN mail.mailboxes mailbox ON mailbox.id=${mailboxId}::uuid AND mailbox.deleted_at IS NULL`,
    subjects: readers.map((reader) => reader.subject),
  });
  return readers.filter((_, index) => permissions[index] !== undefined && permissions[index] !== "none").map((reader) => reader.principal);
};

/**
 * Requires `required` on the mailbox for a path that applies conversation visibility: it accepts an
 * assigned-only grant too. Callers must then restrict every conversation, message, draft and count
 * they read or change with `conversationVisibleTo()` or `requireVisibleConversation()`.
 */
export const admitConversations = async <L extends "read" | "write">(
  context: MailRequestContext,
  mailboxId: string,
  required: L,
  db: SqlClient = sql,
) => {
  const permissions = mailboxPermissions(context, db);
  const admitted = await permissions.require(conversationRule, mailboxId, required, err.forbidden("Access denied"));
  return admitted.ok ? admittedAccess(context, permissions, admitted.data, required) : admitted;
};

export const requireMailboxAccess = async (
  context: MailRequestContext,
  mailboxId: string,
  required: "read" | "write",
  db: SqlClient = sql,
): Promise<Result<MailboxAccess>> => {
  const admitted = await admitConversations(context, mailboxId, required, db);
  return admitted.ok ? ok(admitted.data.access) : admitted;
};

/** Strongest current grant per mailbox; mailbox-wide access takes precedence over assigned access. */
export const readableMailboxGrants = (context: MailRequestContext) => sql`
  SELECT DISTINCT ON (grants.mailbox_id) grants.mailbox_id, grants.scope,
    max(CASE a.permission WHEN 'admin' THEN CASE WHEN grants.scope = 'assigned' THEN 2 ELSE 3 END
      WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END) AS permission_rank
  FROM (
    SELECT mailbox_id, access_id, 'mailbox'::text AS scope FROM mail.mailbox_access
    UNION ALL
    SELECT mailbox_id, access_id, 'assigned'::text AS scope FROM mail.mailbox_assigned_access
  ) grants
  JOIN auth.access a ON a.id = grants.access_id
  JOIN mail.mailboxes mailbox ON mailbox.id = grants.mailbox_id AND mailbox.deleted_at IS NULL
  WHERE ${mailboxAccessPrincipalCondition(context.accessSubject)}
  GROUP BY grants.mailbox_id, grants.scope
  HAVING max(CASE a.permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END) >= 1
  ORDER BY grants.mailbox_id, (grants.scope = 'mailbox') DESC
`;

/** Local list reads share the view's grants, but a mailbox deleted since admission must yield no rows. */
export const mailboxStillOpen = (mailboxId: string) => sql`EXISTS (
  SELECT 1 FROM mail.mailboxes WHERE id = ${mailboxId}::uuid AND deleted_at IS NULL
)`;

/**
 * Whether conversation `conversationId` (a SQL expression) is visible with `access`. The expression is
 * the left side of `IN`, so it always refers to the caller's query, even as an unqualified column name.
 */
export const conversationVisibleTo = (access: MailboxAccess, conversationId: Bun.SQL.Query<unknown>) =>
  access.scope === "mailbox"
    ? sql`true`
    : sql`(${conversationId}) IN (
        SELECT visible_assignee.conversation_id
        FROM mail.conversation_assignees visible_assignee
        WHERE visible_assignee.principal_id = ${access.userId ?? access.serviceAccountId}::uuid
      )`;

/** Whether message `messageId` (a SQL expression) belongs to a conversation visible with `access`; scoped like `conversationVisibleTo`. */
export const messageVisibleTo = (access: MailboxAccess, messageId: Bun.SQL.Query<unknown>) =>
  access.scope === "mailbox"
    ? sql`true`
    : sql`(${messageId}) IN (
        SELECT visible_link.message_id
        FROM mail.conversation_messages visible_link
        JOIN mail.conversation_assignees visible_assignee ON visible_assignee.conversation_id = visible_link.conversation_id
        WHERE visible_assignee.principal_id = ${access.userId ?? access.serviceAccountId}::uuid
      )`;

/**
 * Whether the draft row `draft` (a table alias) is visible with `access`: its conversation and the
 * messages it replies to or derives from. Direct reads, lists, counts and queued sends all use this
 * one rule, so a draft is never listed or sent where it cannot be opened.
 */
export const draftVisibleTo = (access: MailboxAccess, draft: Bun.SQL.Query<unknown>) =>
  access.scope === "mailbox"
    ? sql`true`
    : sql`(${conversationVisibleTo(access, sql`${draft}.conversation_id`)}
      AND (${draft}.source_message_id IS NULL OR ${messageVisibleTo(access, sql`${draft}.source_message_id`)})
      AND (${draft}.derived_from_message_id IS NULL OR ${messageVisibleTo(access, sql`${draft}.derived_from_message_id`)}))`;

/**
 * Refuses a conversation the request cannot see as not found, so an assigned-only reader learns
 * nothing about the others. Mailbox-wide access passes without a query.
 */
export const requireVisibleConversation = async (
  access: MailboxAccess,
  conversationId: string,
  db: SqlClient = sql,
): Promise<Result<void>> => {
  if (access.scope === "mailbox") return ok();
  const [row] = await db<{ visible: boolean }[]>`
    SELECT ${conversationVisibleTo(access, sql`${conversationId}::uuid`)} AS visible
  `;
  return row?.visible === true ? ok() : fail(err.notFound("Conversation"));
};

/**
 * Draft operations always authorize the conversation before content, leases or attachments.
 *
 * With mailbox-wide access this checks the mailbox only, not that `draftId` lies in it: that costs no statement on
 * autosave, heartbeat and upload paths. Every caller therefore reads or changes the draft with
 * `id = draftId AND mailbox_id = mailboxId` (or got the id from a lookup within that mailbox). An id read back later
 * (an idempotent retry) may have moved since: authorize against the draft's own mailbox, never the one asked for.
 */
export const requireDraftAccess = async (
  context: MailRequestContext,
  mailboxId: string,
  draftId: string,
  required: "read" | "write",
  db: SqlClient = sql,
): Promise<Result<MailboxAccess>> => {
  const allowed = await requireMailboxAccess(context, mailboxId, required, db);
  if (!allowed.ok || allowed.data.scope === "mailbox") return allowed;
  const [draft] = await db<{ visible: boolean }[]>`
    SELECT ${draftVisibleTo(allowed.data, sql`d`)} AS visible
    FROM mail.drafts d
    WHERE d.id = ${draftId}::uuid AND d.mailbox_id = ${mailboxId}::uuid AND d.origin = 'user'
  `;
  return draft?.visible === true ? allowed : fail(err.notFound("Draft"));
};

/** Like `requireVisibleConversation()`, for messages; every message must lie in a visible conversation. */
export const requireVisibleMessages = async (
  access: MailboxAccess,
  messageIds: readonly string[],
  db: SqlClient = sql,
): Promise<Result<void>> => {
  if (access.scope === "mailbox" || messageIds.length === 0) return ok();
  const ids = [...new Set(messageIds)];
  const [row] = await db<{ visible: number }[]>`
    SELECT COUNT(*)::int AS visible
    FROM jsonb_array_elements_text(${ids}::jsonb) requested(id)
    WHERE ${messageVisibleTo(access, sql`requested.id::uuid`)}
  `;
  return row?.visible === ids.length ? ok() : fail(err.notFound("Message"));
};

/**
 * The access of each reader on one mailbox, by the grant and scope rules of
 * `getMailboxAccess()`, with one query per scope for all of their grants. The live channel decides
 * with it. The live socket also rechecks credentials on identity events and closes at known expiry deadlines.
 */
export const getMailboxAccesses = async (
  mailboxId: string,
  readers: readonly MailRequestContext[],
): Promise<Array<MailboxAccess | null>> => {
  const rows = await sql<{ access_id: string; scope: MailboxAccessScope }[]>`
    SELECT grants.access_id, grants.scope
    FROM (${accessRows(mailboxId)}) grants
    JOIN mail.mailboxes m ON m.id = ${mailboxId}::uuid AND m.deleted_at IS NULL
  `;
  const subjects = readers.map((reader) => reader.accessSubject);
  const [mailboxGranted, assignedGranted] = await Promise.all([
    getEffectivePermissions({ accessIds: rows.filter((row) => row.scope === "mailbox").map((row) => row.access_id), subjects }),
    // With the entries for the whole mailbox, as in `mailboxFacts`: an assigned grant can rest on one of them.
    getEffectivePermissions({ accessIds: rows.map((row) => row.access_id), subjects }),
  ]);
  return Promise.all(
    readers.map(async (reader, position) =>
      (await isCurrentActorActive(reader))
        ? accessFromGrants(reader, {
            mailbox: capByCredentialScopes(reader, mailboxGranted?.[position] ?? "none"),
            assigned: capByCredentialScopes(reader, assignedPermission(assignedGranted?.[position] ?? "none")),
          })
        : null,
    ),
  );
};

const currentPlatformAdmin = async (context: MailRequestContext, db: SqlClient) => {
  if (db === sql) return isCurrentPlatformAdmin(context);
  const user = userBackedActor(context);
  return (
    !!user?.roles.includes("admin") &&
    accounts.users.hasInstallationAdminInTransaction(context.actor.kind === "user" ? context.actor : { kind: "user", user }, db)
  );
};

export const requireMailboxLifecycleAdmin = async (
  context: MailRequestContext,
  mailboxId: string,
  db: SqlClient = sql,
): Promise<Result<"admin">> => {
  const allowed = await mailboxPermissions(context, db).require(lifecycleRule, mailboxId, "admin");
  if (allowed.ok && authorizedId(allowed.data, lifecycleRule, "admin") === mailboxId.toLowerCase()) return ok("admin");
  if (capByCredentialScopes(context, "admin") === "admin" && (await currentPlatformAdmin(context, db))) return ok("admin");
  return fail(err.forbidden("Access denied"));
};

export const admitMailbox = async <L extends Exclude<PermissionLevel, "none">>(
  context: MailRequestContext,
  mailboxId: string,
  required: L,
  db: SqlClient = sql,
) => {
  const permissions = mailboxPermissions(context, db);
  const allowed = await permissions.require(mailboxRule, mailboxId, required, err.forbidden("Access denied"));
  return allowed.ok ? ok({ proof: allowed.data, permissions }) : allowed;
};

export const requireMailboxPermission = async (
  context: MailRequestContext,
  mailboxId: string,
  required: Exclude<PermissionLevel, "none">,
  db: SqlClient = sql,
): Promise<Result<PermissionLevel>> => {
  const allowed = await admitMailbox(context, mailboxId, required, db);
  return allowed.ok
    ? ok(await allowed.data.permissions.level(mailboxRule, authorizedId(allowed.data.proof, mailboxRule, required)))
    : allowed;
};

type AccessAuthority = "mailbox_admin" | "platform_admin";

const authorizeAccessManagement = async (
  context: MailRequestContext,
  mailboxId: string,
  authority: AccessAuthority,
  db: SqlClient = sql,
): Promise<Result<void>> => {
  if (authority === "mailbox_admin") {
    const allowed = await requireMailboxPermission(context, mailboxId, "admin", db);
    return allowed.ok ? ok() : fail(allowed.error);
  }
  return (await currentPlatformAdmin(context, db)) ? ok() : fail(err.forbidden("Cloud administration access is required"));
};

/** Every grant on the mailbox in both scopes with display names, managers first. Callers authorize before they read it. */
export const loadMailboxAccessEntries = async (
  mailboxId: string,
  display: { canManageTarget?: boolean; locale?: string; cloudAdmin?: boolean } = {},
): Promise<MailboxAccessEntry[]> => {
  const rows = await sql<DbAccess[]>`
    SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      ${accessAtRest()} AS at_rest, grants.scope
    FROM (${accessRows(mailboxId)}) grants
    JOIN auth.access a ON a.id = grants.access_id
    ORDER BY (grants.scope = 'assigned'), ${PERMISSION_ORDER()}, a.created_at, a.id
  `;
  return resolveDisplayNames(rows.map(mapAccess), display);
};

/** A read-only access row; `scope: "assigned"` marks access to assigned conversations only, `atRest` an entry that gives nothing now. */
export type MailboxAccessMember = AccessMember & { scope?: "assigned"; atRest?: true };

/**
 * Who has access to a mailbox and with which role, read-only: names and roles without grant IDs or dates. Only
 * people with mailbox-wide access of their own may read it; an assigned-only grant sees its own conversations and
 * nothing about the rest of the mailbox, as with related mail and contacts.
 */
export const listMailboxAccessMembers = async (context: MailRequestContext, mailboxId: string): Promise<Result<MailboxAccessMember[]>> => {
  const access = await getMailboxAccess(context, mailboxId);
  if (access?.scope !== "mailbox") return fail(err.forbidden("Access denied"));
  const entries = await loadMailboxAccessEntries(mailboxId, { locale: context.locale });
  return ok(
    entries.map((entry) => ({
      ...toAccessMember(entry),
      ...(entry.scope ? { scope: entry.scope } : {}),
      ...(entry.atRest ? { atRest: entry.atRest } : {}),
    })),
  );
};

const listMailboxAccessWithAuthority = async (
  context: MailRequestContext,
  mailboxId: string,
  authority: AccessAuthority,
): Promise<Result<MailboxAccessEntry[]>> => {
  const allowed = await authorizeAccessManagement(context, mailboxId, authority);
  if (!allowed.ok) return allowed;
  const canManageTarget = authority === "mailbox_admin";
  return ok(
    await loadMailboxAccessEntries(mailboxId, {
      canManageTarget,
      locale: context.locale,
      cloudAdmin: userFromActor(context.actor)?.roles.includes("admin"),
    }),
  );
};

export const insertGrantLink = async (db: SqlClient, mailboxId: string, accessId: string, scope: MailboxAccessScope): Promise<void> => {
  if (scope === "assigned") {
    await db`INSERT INTO mail.mailbox_assigned_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${accessId}::uuid)`;
  } else {
    await db`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${accessId}::uuid)`;
  }
};

export const deleteGrantLinks = async (db: SqlClient, mailboxId: string, accessId: string): Promise<void> => {
  await db`DELETE FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid AND access_id = ${accessId}::uuid`;
  await db`DELETE FROM mail.mailbox_assigned_access WHERE mailbox_id = ${mailboxId}::uuid AND access_id = ${accessId}::uuid`;
};

const grantMailboxAccessWithAuthority = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  principal: Principal;
  permission: Exclude<PermissionLevel, "none">;
  scope?: MailboxAccessScope;
  authority: AccessAuthority;
}): Promise<Result<MailboxAccessEntry>> => {
  const scope = params.scope ?? "mailbox";

  return tryCatch(
    async () => {
      const created = await mailboxTransaction(async (tx) => {
        if (!(await lockAccessMutationAuthority({ subject: params.context.accessSubject, principal: params.principal }, tx)))
          unwrap(fail(err.forbidden("Access denied")));
        const mailbox = (await lockMailbox(params.mailboxId, tx)) ?? unwrap(fail(err.notFound("Mailbox")));
        unwrap(await authorizeAccessManagement(params.context, params.mailboxId, params.authority, tx));
        unwrap(assertGrantShape(params.principal, params.permission, scope));
        const existing = await getPrincipalGrant(params.mailboxId, params.principal, tx);
        if (existing && !existing.at_rest) unwrap(fail(err.conflict("Mailbox access already exists")));
        const ownAccount = { resourceAccess: mailboxResourceAccess(params.mailboxId), requestedBy: params.context.accessSubject };
        if (existing) {
          // The entry of an account with rights of its own counts again if its person manages the mailbox another way now.
          unwrap(await renewAccess({ id: existing.id, permission: params.permission, ...ownAccount }, tx));
          if (existing.scope !== scope) await deleteGrantLinks(tx, params.mailboxId, existing.id);
        }
        const granted =
          existing ??
          unwrap(
            await createAccess(
              {
                principal: params.principal,
                permission: params.permission,
                ...ownAccount,
                object: mailboxObject(mailbox.short_id),
              },
              tx,
            ),
          );
        if (existing?.scope !== scope) await insertGrantLink(tx, params.mailboxId, granted.id, scope);
        await audit.record(
          {
            action: "mail.mailbox.access.grant",
            outcome: "allowed",
            actor: auditActorFromRequest(params.context),
            target: { type: "mailbox", id: params.mailboxId },
            requestId: params.context.requestId,
            metadata: {
              accessId: granted.id,
              principal: params.principal,
              permission: params.permission,
              scope,
              ...(existing ? { renewed: true } : {}),
              authority: params.authority,
            },
          },
          tx,
        );

        const [row] = await tx<DbAccess[]>`
          SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
            ${accessAtRest()} AS at_rest, ${scope}::text AS scope
          FROM auth.access a
          WHERE a.id = ${granted.id}::uuid
        `;
        if (!row) throw new Error("Created access entry could not be loaded");
        return mapAccess(row);
      });
      const [resolved] = await resolveDisplayNames([created], {
        canManageTarget: params.authority === "mailbox_admin",
        cloudAdmin: userFromActor(params.context.actor)?.roles.includes("admin"),
        locale: params.context.locale,
      });
      if (!resolved) throw new Error("Created access entry could not be resolved");
      return resolved;
    },
    () => err.internal("Failed to grant mailbox access"),
  );
};

/**
 * Whether someone can act through the grant `a` today: a person who is neither locked nor expired, an active service
 * account, or a group with such a member, also through nested groups. Membership is followed as access resolution does.
 */
const grantHasActiveAccount = () => sql`(
  a.authenticated_only
  OR EXISTS (
    SELECT 1 FROM auth.users person
    WHERE person.id = a.user_id AND person.status = 'active'
      AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
  )
  OR EXISTS (
    SELECT 1 FROM auth.service_accounts machine WHERE machine.status = 'active' AND ${buildAccessServiceAccountCondition({
      serviceAccountId: sql`machine.id`,
      columns: { serviceAccountId: sql`a.service_account_id`, basisId: sql`a.basis_id`, basisInherited: sql`a.basis_inherited` },
    })}
  )
  OR EXISTS (
    WITH RECURSIVE granted_groups AS (
      SELECT g.id, g.provider FROM auth.groups g WHERE g.id = a.group_id
      UNION
      SELECT child.id, child.provider
      FROM granted_groups parent
      JOIN auth.group_groups_v2 gg ON gg.parent_group_id = parent.id
      JOIN auth.groups child ON child.id = gg.child_group_id AND child.provider = parent.provider
    )
    SELECT 1 FROM granted_groups
    JOIN auth.user_groups_v2 membership ON membership.group_id = granted_groups.id
    JOIN auth.users person ON person.id = membership.user_id
    WHERE person.status = 'active' AND (person.account_expires IS NULL OR person.account_expires > statement_timestamp())
    UNION ALL
    SELECT 1 FROM granted_groups
    JOIN auth.service_account_groups membership ON membership.group_id = granted_groups.id
    JOIN auth.service_accounts sa ON sa.id = membership.service_account_id
    WHERE granted_groups.provider = 'local' AND sa.status = 'active' AND ${organizationAccountSql()}
  )
)`;

type DbLockedAccess = DbAccess & { basis_id: string | null; has_active_account: boolean } & (
    | ServiceAccountFactsRow
    | { [Column in keyof ServiceAccountFactsRow]: null }
  );

const lockAccessEntries = async (mailboxId: string, db: SqlClient): Promise<DbLockedAccess[]> =>
  db<DbLockedAccess[]>`
    SELECT a.id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
      a.basis_id, ${accessAtRest()} AS at_rest, grants.scope, ${serviceAccountFactsSql()}, ${grantHasActiveAccount()} AS has_active_account
    FROM (${accessRows(mailboxId)}) grants
    JOIN auth.access a ON a.id = grants.access_id
    LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
    ORDER BY a.id
    FOR UPDATE OF a
  `;

/**
 * The grants that can manage the mailbox today, for the shared last-manager guard: mailbox-wide only, because an
 * assigned-only grant never manages, and only with an active account behind them.
 */
const managerCandidates = (entries: DbLockedAccess[]) =>
  entries
    .filter((entry) => entry.scope === "mailbox" && entry.has_active_account)
    .map((entry) => ({
      principal: principalFromRow(entry),
      permission: entry.permission,
      ...(entry.account_access ? { serviceAccountFacts: serviceAccountFacts(entry) } : {}),
    }));

/**
 * For the audit entry: the grants of accounts with rights of their own that rest on this one. They count only while it
 * manages the mailbox, and they end together with it.
 */
const dependentGrants = (entries: DbLockedAccess[], accessId: string) => {
  const ids = entries.filter((entry) => entry.basis_id === accessId).map((entry) => entry.id);
  return ids.length > 0 ? { dependentAccessIds: ids } : {};
};

const updateMailboxAccessWithAuthority = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  accessId: string;
  permission: Exclude<PermissionLevel, "none">;
  /** The scope after the change; omitted keeps the grant's current scope. */
  scope?: MailboxAccessScope;
  authority: AccessAuthority;
}): Promise<Result<void>> =>
  tryCatch(
    () =>
      mailboxTransaction(async (tx) => {
        if (!(await lockAccessMutationAuthority({ subject: params.context.accessSubject, accessId: params.accessId }, tx)))
          unwrap(fail(err.forbidden("Access denied")));
        const mailbox = (await lockMailbox(params.mailboxId, tx)) ?? unwrap(fail(err.notFound("Mailbox")));
        unwrap(await authorizeAccessManagement(params.context, params.mailboxId, params.authority, tx));
        const entries = await lockAccessEntries(params.mailboxId, tx);
        const current = entries.find((entry) => entry.id === params.accessId);
        if (!current) unwrap(fail(err.notFound("Mailbox access")));
        const scope = params.scope ?? current!.scope;
        unwrap(assertGrantShape(principalFromRow(current!), params.permission, scope));
        const after = entries.map((entry) => (entry === current ? { ...entry, permission: params.permission, scope } : entry));
        unwrap(ensureManagerRemains({ before: managerCandidates(entries), after: managerCandidates(after) }));
        const object = mailboxObject(mailbox.short_id);
        unwrap(await updateAccess({ id: params.accessId, permission: params.permission, object }, tx));
        if (scope !== current!.scope) {
          await deleteGrantLinks(tx, params.mailboxId, params.accessId);
          await insertGrantLink(tx, params.mailboxId, params.accessId, scope);
        }
        await audit.record(
          {
            action: "mail.mailbox.access.update",
            outcome: "allowed",
            actor: auditActorFromRequest(params.context),
            target: { type: "mailbox", id: params.mailboxId },
            requestId: params.context.requestId,
            metadata: {
              accessId: params.accessId,
              permission: params.permission,
              scope,
              authority: params.authority,
              ...dependentGrants(entries, params.accessId),
            },
          },
          tx,
        );
      }),
    () => err.internal("Failed to update mailbox access"),
  );

/** After a grant change, recheck stored users and machines on the mutation connection.
 * Use the same 50-recipient window as the platform's access-recipient query.
 */
const pruneMailboxViews = async (mailboxId: string, db: SqlClient): Promise<void> => {
  const grants = await db<{ access_id: string }[]>`SELECT grants.access_id FROM (${accessRows(mailboxId)}) grants`;
  const accessIds = grants.map((grant) => grant.access_id);
  let after = "";
  while (true) {
    const rows = await db<{ user_id: string | null; service_account_id: string | null; key: string }[]>`
      SELECT user_id, service_account_id,
        COALESCE(user_id::text, 'service:' || service_account_id::text) AS key
      FROM mail.personal_mailbox_preferences
      WHERE mailbox_id = ${mailboxId}::uuid AND (large_view IS NOT NULL OR phone_view IS NOT NULL)
        AND COALESCE(user_id::text, 'service:' || service_account_id::text) > ${after}
      ORDER BY COALESCE(user_id::text, 'service:' || service_account_id::text) LIMIT 50`;
    if (!rows.length) break;
    const permissions = await getEffectivePermissions(
      {
        resources: rows.map((row) => ({
          subject: row.user_id
            ? { type: "user", userId: row.user_id }
            : { type: "service_account", serviceAccountId: row.service_account_id! },
          accessIds,
        })),
      },
      db,
    );
    const revoked = rows.filter((_, index) => !hasPermission(permissions[index] ?? "none", "read")).map((row) => row.key);
    if (revoked.length)
      await db`UPDATE mail.personal_mailbox_preferences SET large_view = NULL, phone_view = NULL
      WHERE mailbox_id = ${mailboxId}::uuid
        AND COALESCE(user_id::text, 'service:' || service_account_id::text)=ANY(${toPgTextArray(revoked)}::text[])`;
    if (rows.length < 50) break;
    after = rows.at(-1)!.key;
  }
  await db`DELETE FROM mail.personal_mailbox_preferences WHERE mailbox_id = ${mailboxId}::uuid
    AND large_view IS NULL AND phone_view IS NULL AND pinned_at IS NULL AND hidden_at IS NULL`;
};

const revokeMailboxAccessWithAuthority = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  accessId: string;
  authority: AccessAuthority;
}): Promise<Result<void>> =>
  tryCatch(
    () =>
      mailboxTransaction(async (tx) => {
        if (!(await lockAccessMutationAuthority({ subject: params.context.accessSubject, accessId: params.accessId }, tx)))
          unwrap(fail(err.forbidden("Access denied")));
        if (!(await lockMailbox(params.mailboxId, tx))) unwrap(fail(err.notFound("Mailbox")));
        unwrap(await authorizeAccessManagement(params.context, params.mailboxId, params.authority, tx));
        const entries = await lockAccessEntries(params.mailboxId, tx);
        if (!entries.some((entry) => entry.id === params.accessId)) unwrap(fail(err.notFound("Mailbox access")));
        const after = entries.filter((entry) => entry.id !== params.accessId);
        unwrap(ensureManagerRemains({ before: managerCandidates(entries), after: managerCandidates(after) }));
        await deleteGrantLinks(tx, params.mailboxId, params.accessId);
        unwrap(await deleteAccess({ id: params.accessId }, tx));
        await pruneMailboxViews(params.mailboxId, tx);
        await audit.record(
          {
            action: "mail.mailbox.access.revoke",
            outcome: "allowed",
            actor: auditActorFromRequest(params.context),
            target: { type: "mailbox", id: params.mailboxId },
            requestId: params.context.requestId,
            metadata: { accessId: params.accessId, authority: params.authority, ...dependentGrants(entries, params.accessId) },
          },
          tx,
        );
      }),
    () => err.internal("Failed to revoke mailbox access"),
  );

export const listMailboxAccess = (context: MailRequestContext, mailboxId: string): Promise<Result<MailboxAccessEntry[]>> =>
  listMailboxAccessWithAuthority(context, mailboxId, "mailbox_admin");

export const listMailboxAccessAsPlatformAdmin = (context: MailRequestContext, mailboxId: string): Promise<Result<MailboxAccessEntry[]>> =>
  listMailboxAccessWithAuthority(context, mailboxId, "platform_admin");

type GrantParams = {
  context: MailRequestContext;
  mailboxId: string;
  principal: Principal;
  permission: Exclude<PermissionLevel, "none">;
  scope?: MailboxAccessScope;
};

type UpdateParams = {
  context: MailRequestContext;
  mailboxId: string;
  accessId: string;
  permission: Exclude<PermissionLevel, "none">;
  scope?: MailboxAccessScope;
};

export const grantMailboxAccess = (params: GrantParams): Promise<Result<MailboxAccessEntry>> =>
  grantMailboxAccessWithAuthority({ ...params, authority: "mailbox_admin" });

export const grantMailboxAccessAsPlatformAdmin = (params: GrantParams): Promise<Result<MailboxAccessEntry>> =>
  grantMailboxAccessWithAuthority({ ...params, authority: "platform_admin" });

export const updateMailboxAccess = (params: UpdateParams): Promise<Result<void>> =>
  updateMailboxAccessWithAuthority({ ...params, authority: "mailbox_admin" });

export const updateMailboxAccessAsPlatformAdmin = (params: UpdateParams): Promise<Result<void>> =>
  updateMailboxAccessWithAuthority({ ...params, authority: "platform_admin" });

export const revokeMailboxAccess = (params: { context: MailRequestContext; mailboxId: string; accessId: string }): Promise<Result<void>> =>
  revokeMailboxAccessWithAuthority({ ...params, authority: "mailbox_admin" });

export const revokeMailboxAccessAsPlatformAdmin = (params: {
  context: MailRequestContext;
  mailboxId: string;
  accessId: string;
}): Promise<Result<void>> => revokeMailboxAccessWithAuthority({ ...params, authority: "platform_admin" });

/** Conservative audience for draft reviews. All principals and both grant scopes count;
 * admin lifecycle/access-management routes do not themselves grant draft read access.
 * Callers authorize the mailbox/draft before using this bounded projection.
 */
export const draftReviewAudience = async (
  mailboxId: string,
  subject: AccessSubject,
  db: SqlClient = sql,
): Promise<{ name: string; shared: boolean }> => {
  const userId = subject.type === "user" && !subject.delegatedByServiceAccountId ? subject.userId : null;
  const [row] = await db<{ name: string; shared: boolean }[]>`
    SELECT m.name, (${userId}::uuid IS NULL OR EXISTS (
      SELECT 1 FROM (${accessRows(mailboxId)}) grants
      JOIN auth.access a ON a.id = grants.access_id
      WHERE a.permission IN ('read', 'write', 'admin')
        AND (a.user_id IS DISTINCT FROM ${userId}::uuid OR a.group_id IS NOT NULL
          OR a.service_account_id IS NOT NULL OR a.authenticated_only)
    )) AS shared
    FROM mail.mailboxes m WHERE m.id = ${mailboxId}::uuid AND m.deleted_at IS NULL
  `;
  return row ?? { name: "—", shared: true };
};

/** Only full mailbox administration grants confer Code management; assigned conversations never do. */
export async function listMailboxManagers(mailboxId: string, page: { afterId?: string; userId?: string; limit: number }) {
  const rows = await sql<{ access_id: string }[]>`SELECT ma.access_id FROM mail.mailbox_access ma
    JOIN mail.mailboxes m ON m.id=ma.mailbox_id WHERE m.id=${mailboxId}::uuid AND m.deleted_at IS NULL`;
  return (
    await listUsersWithAccess({
      accessIds: rows.map((row) => row.access_id),
      minimumPermission: "admin",
      profile: "user", // Mail's appAccess.noGuests applies to background manager projection too.
      afterId: page.afterId ?? "00000000-0000-0000-0000-000000000000",
      userIds: page.userId ? [page.userId] : undefined,
      limit: page.limit,
    })
  ).map((user) => user.id);
}
