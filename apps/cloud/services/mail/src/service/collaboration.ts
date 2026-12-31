import { sql } from "@k2b/cloud";
import type { AccessUser, PermissionLevel } from "@k2b/cloud/server";
import { type StoredActor, serviceAccounts } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type {
  ActorRef,
  ConversationCompletionResult,
  CreateConversationComment,
  DeleteConversationComment,
  MailActivityKind,
  UpdateConversationCollaboration,
  UpdateConversationComment,
} from "../contracts";
import { MAIL_CONVERSATION_ASSIGNEE_LIMIT, MAIL_CONVERSATION_BATCH_LIMIT } from "../contracts";
import { withShortIdDb } from "../lib/short-id";
import {
  conversationVisibleTo,
  getMailboxPermission,
  type MailboxAccess,
  messageVisibleTo,
  requireMailboxAccess,
  requireMailboxPermission,
  requireVisibleConversation,
  requireVisibleMessages,
} from "./access";
import { activityFeedCondition } from "./activity-feed";
import { projectActivityItems } from "./activity-public";
import { actorRefFromRequest, type MailRequestContext, personalPrincipal } from "./auth";
import { requireCodeWorkStateEligibility } from "./code-work-state";
import { assignableAccount, listCurrentMailboxUsers, listEligibleAssignees, listOfferedAssignees } from "./collaborators";
import { deriveReopenedConversationWorkStatus, isAutomaticSubmission } from "./conversation-work-state";
import { resolveMailExecution } from "./execution";
import { nameHistoryAccounts, nameHistoryAssignees } from "./history-names";
import { mailLimitFailure } from "./limit-errors";
import { type MailActivityChange, mailLive } from "./live";
import { isTerminalHydrationFailure } from "./message-hydration";
import { parseMessageProtocolFacts } from "./message-protocol";
import { isMessageTextStored } from "./message-text-state";

type SqlClient = typeof sql;
type CommentActorKind = "user" | "service_account" | "workflow";

export type MailCollaborator = {
  id: string;
  uid: string;
  displayName: string;
  avatarHash: string | null;
  type?: "user" | "service_account";
  serviceAccountKind?: "standalone" | "agent" | "resource_bound";
};

export type MailAssignableUser = MailCollaborator & {
  scope: "mailbox" | "assigned";
  permission: Exclude<PermissionLevel, "none">;
  description: string;
};

export type ConversationCollaboration = {
  conversationId: string;
  assignees: MailCollaborator[];
  workStatus: "needs_action" | "waiting" | "done";
  snoozedUntil: string | null;
  revision: number;
};

export type ConversationComment = {
  /** Only present on immutable summary entries in the combined internal timeline. */
  summary?: { source: "person" | "automation" | null; generatedAt: string | null };
  id: string;
  conversationId: string;
  body: string | null;
  author: {
    kind: CommentActorKind | "unknown";
    id: string | null;
    displayName: string;
    avatarHash: string | null;
  };
  referencedMessageId: string | null;
  revision: number;
  canEdit: boolean;
  canDelete: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MailActivityEvent = {
  id: string;
  conversationId: string | null;
  actor: {
    kind: "user" | "service_account" | "workflow" | "system";
    id: string | null;
    displayName: string;
    avatarHash: string | null;
  };
  action: string;
  outcome: "requested" | "confirmed" | "failed" | "reconciled";
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  /** The subject of the event's conversation, so a mailbox-wide feed can name it; null without a conversation. */
  conversationSubject: string | null;
  /** Who was assigned before and after an assignment change, as principal references; null for every other event. */
  assignees: { before: MailActivityPerson[]; after: MailActivityPerson[] } | null;
};

export type MailActivityPerson = Pick<MailCollaborator, "id" | "displayName" | "avatarHash" | "type">;

type CollaborationRow = {
  id: string;
  assignees: MailCollaborator[];
  work_status: ConversationCollaboration["workStatus"];
  snoozed_until: Date | string | null;
  revision: string | number;
};

type WorkflowConversationCollaborationInput = Omit<UpdateConversationCollaboration, "completion"> & {
  workStatus?: ConversationCollaboration["workStatus"];
};

type AppliedConversationCollaborationInput = UpdateConversationCollaboration | WorkflowConversationCollaborationInput;

type CommentRow = {
  summary_metadata: Partial<import("./conversation-summary").SummaryMetadata> | null;
  id: string;
  conversation_id: string;
  body_markdown: string;
  author_kind: CommentActorKind;
  author_id: string;
  author_display_name: string;
  author_avatar_hash: string | null;
  referenced_message_id: string | null;
  revision: string | number;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type ActivityRow = {
  id: string | number;
  conversation_id: string | null;
  actor_kind: MailActivityEvent["actor"]["kind"];
  actor_id: string | null;
  actor_display_name: string;
  actor_avatar_hash: string | null;
  action: string;
  outcome: MailActivityEvent["outcome"];
  target_type: string | null;
  target_id: string | null;
  conversation_reference_value: string | null;
  mailbox_short_id: string;
  conversation_subject: string | null;
  metadata: Record<string, unknown> | string;
  created_at: Date | string;
};

type MutableCommentRow = {
  referenced_message_id: string | null;
  revision: string | number;
  body_markdown: string;
  author_kind: CommentActorKind;
  author_id: string;
  deleted_at: Date | string | null;
  created_at: Date | string;
};

export type CollaborationMutation<T> = {
  value: T;
  event: MailActivityChange | null;
};

type DateCursor = { version: 1; date: string; id: string };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const COMMENT_MUTATION_WINDOW_MS = 10 * 60 * 1000;

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const toNullableIso = (value: Date | string | null): string | null => (value ? toIso(value) : null);
const encodeDateCursor = (cursor: DateCursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");

const decodeDateCursor = (value: string | undefined): Result<DateCursor | null> => {
  if (!value) return ok(null);
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<DateCursor>;
    if (
      parsed.version !== 1 ||
      typeof parsed.date !== "string" ||
      !Number.isFinite(Date.parse(parsed.date)) ||
      typeof parsed.id !== "string" ||
      !UUID_PATTERN.test(parsed.id)
    ) {
      return fail(err.badInput("Invalid pagination cursor"));
    }
    return ok(parsed as DateCursor);
  } catch {
    return fail(err.badInput("Invalid pagination cursor"));
  }
};

const encodeActivityCursor = (id: string): string => Buffer.from(JSON.stringify({ version: 1, id })).toString("base64url");

const decodeActivityCursor = (value: string | undefined): Result<string | null> => {
  if (!value) return ok(null);
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { version?: unknown; id?: unknown };
    if (
      parsed.version !== 1 ||
      typeof parsed.id !== "string" ||
      !/^[1-9]\d*$/.test(parsed.id) ||
      BigInt(parsed.id) > 9_223_372_036_854_775_807n
    ) {
      return fail(err.badInput("Invalid pagination cursor"));
    }
    return ok(parsed.id);
  } catch {
    return fail(err.badInput("Invalid pagination cursor"));
  }
};

const parseMetadata = (value: Record<string, unknown> | string): Record<string, unknown> =>
  typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : value;

type CommentActor = { kind: CommentActorKind; id: string };
/** `own`: whose comments belong to this actor. A person and the programs with all their rights share them. */
type CommentReader = CommentActor & { own: readonly StoredActor[] };

const commentReader = async (context: MailRequestContext, db: SqlClient = sql): Promise<CommentReader> => {
  const actor = actorIdentity(context);
  return { ...actor, own: await serviceAccounts.ownActors(actor, db) };
};

const actorIdentity = (context: MailRequestContext): CommentActor => {
  const actor = actorRefFromRequest(context);
  if (actor.kind === "user") return { kind: "user", id: actor.userId };
  if (actor.kind === "service_account") return { kind: "service_account", id: actor.serviceAccountId };
  throw new Error("Request actor cannot author Mail collaboration changes");
};

const activityActorIdentity = (
  context: MailRequestContext | null,
  actorOverride?: ActorRef,
): { kind: ActorRef["kind"]; id: string | null } => {
  if (!actorOverride && !context) throw new Error("Mail activity requires an actor");
  const actor = actorOverride ?? actorRefFromRequest(context as MailRequestContext);
  if (actor.kind === "user") return { kind: actor.kind, id: actor.userId };
  if (actor.kind === "service_account") return { kind: actor.kind, id: actor.serviceAccountId };
  if (actor.kind === "workflow") return { kind: actor.kind, id: actor.workflowVersionId };
  return { kind: actor.kind, id: null };
};

const collaboratorFromAccessUser = (user: MailCollaborator): MailCollaborator => ({
  id: user.id,
  uid: user.uid,
  displayName: user.displayName,
  avatarHash: user.avatarHash,
  ...(user.type ? { type: user.type } : {}),
  ...(user.serviceAccountKind ? { serviceAccountKind: user.serviceAccountKind } : {}),
});

const accessUserDescription = (user: AccessUser): string =>
  user.source.type === "direct" ? `${user.uid} · direct access` : `${user.uid} · via ${user.source.groupName}`;

export const listCurrentUsers = listCurrentMailboxUsers;
export { listEligibleAssignees };

export const requireMailboxCollaborationPermission = async (
  context: MailRequestContext,
  mailboxId: string,
  permission: "read" | "write",
  db: SqlClient = sql,
): Promise<Result<PermissionLevel>> => {
  const allowed = await requireMailboxPermission(context, mailboxId, permission, db);
  if (!allowed.ok) return allowed;
  const execution = await resolveMailExecution({ mailboxId, operation: "actorRead", context, db });
  return execution.ok ? allowed : execution;
};

export const requireConversationCollaborationPermission = async (
  context: MailRequestContext,
  mailboxId: string,
  conversationId: string,
  permission: "read" | "write",
  db: SqlClient = sql,
): Promise<Result<PermissionLevel>> => {
  const allowed = await requireMailboxAccess(context, mailboxId, permission, db);
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, conversationId, db);
  if (!visible.ok) return visible;
  const execution = await resolveMailExecution({ mailboxId, operation: "actorRead", context, conversationScoped: true, db });
  return execution.ok ? ok(allowed.data.permission) : execution;
};

const validateAssignees = async (mailboxId: string, userIds: readonly string[], db: SqlClient): Promise<Result<void>> => {
  if (userIds.length > MAIL_CONVERSATION_ASSIGNEE_LIMIT) return fail(mailLimitFailure("assignees", MAIL_CONVERSATION_ASSIGNEE_LIMIT));
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return ok();
  const users = await listEligibleAssignees({ mailboxId, userIds: ids, db, limit: ids.length });
  const found = new Set(users.map((user) => user.id));
  return ids.every((id) => found.has(id))
    ? ok()
    : fail(err.badInput("Assignees must be active principals with mailbox write access or assigned access"));
};

const listAssigneeCollaborators = async (userIds: readonly string[], db: SqlClient = sql): Promise<MailCollaborator[]> => {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];
  const users = await db<MailCollaborator[]>`
    SELECT id, uid, COALESCE(NULLIF(display_name, ''), uid) AS "displayName", avatar_hash AS "avatarHash", NULL::text AS type, NULL::text AS "serviceAccountKind"
    FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
    UNION ALL
    SELECT account.id, account.name AS uid, account.name AS "displayName", NULL::text AS "avatarHash", 'service_account' AS type,
      account.kind AS "serviceAccountKind"
    FROM auth.service_accounts account WHERE account.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
      AND ${assignableAccount()}
  `;
  return ids.flatMap((id) => users.filter((user) => user.id === id).map(collaboratorFromAccessUser));
};

/**
 * An assignment names only people and accounts that are assigned to one of these conversations of the mailbox, before or
 * after it. Ask before the change is written.
 */
export const listAssignmentPeople = async (
  params: {
    mailboxId: string;
    /** Public IDs. One that the mailbox does not have counts for nobody. */
    conversationIds: readonly string[];
    userIds: readonly string[];
    mode: "add" | "remove" | "replace";
  },
  db: SqlClient = sql,
): Promise<MailCollaborator[]> => {
  if (params.userIds.length === 0) return [];
  const assigned = await db<{ id: string }[]>`
    SELECT DISTINCT asked.value::uuid::text AS id FROM jsonb_array_elements_text(${params.userIds}::jsonb) AS asked(value)
    WHERE EXISTS (
      SELECT 1 FROM mail.conversations c
      WHERE c.mailbox_id = ${params.mailboxId}::uuid
        AND c.short_id IN (SELECT value FROM jsonb_array_elements_text(${params.conversationIds}::jsonb))
        AND (${params.mode !== "remove"} OR EXISTS (
          SELECT 1 FROM mail.conversation_assignees a WHERE a.conversation_id = c.id AND a.principal_id = asked.value::uuid
        ))
    )
  `;
  const ids = new Set(assigned.map((row) => row.id));
  return listAssigneeCollaborators(
    params.userIds.map((id) => id.toLowerCase()).filter((id) => ids.has(id)),
    db,
  );
};

export const loadConversationAssigneeIds = async (db: SqlClient, conversationId: string): Promise<string[]> => {
  const rows = await db<{ user_id: string }[]>`
    SELECT principal_id AS user_id FROM mail.conversation_assignees
    WHERE conversation_id = ${conversationId}::uuid ORDER BY assigned_at, principal_id
  `;
  return rows.map((row) => row.user_id);
};

export const writeConversationAssignees = async (
  tx: SqlClient,
  params: {
    mailboxId: string;
    conversationId: string;
    userIds: readonly string[];
    assignedAt?: ReadonlyMap<string, string>;
  },
): Promise<void> => {
  const ids = [...new Set(params.userIds)];
  if (ids.length > MAIL_CONVERSATION_ASSIGNEE_LIMIT)
    throw new Error(`A conversation can have at most ${MAIL_CONVERSATION_ASSIGNEE_LIMIT} assignees`);
  const removed = await tx<{ user_id: string }[]>`
    DELETE FROM mail.conversation_assignees
    WHERE conversation_id = ${params.conversationId}::uuid
      AND principal_id NOT IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
    RETURNING principal_id AS user_id
  `;
  // Ordinality preserves request order even when several additions share one transaction timestamp.
  const additions = ids.map((userId, index) => ({ user_id: userId, assigned_at: params.assignedAt?.get(userId) ?? null, ordinal: index }));
  await tx`
    INSERT INTO mail.conversation_assignees (conversation_id, user_id, service_account_id, assigned_at)
    SELECT ${params.conversationId}::uuid, u.id, account.id, COALESCE(a.assigned_at, now() + ordinal * interval '1 microsecond')
    FROM jsonb_to_recordset(${additions}::jsonb) AS a(user_id uuid, assigned_at timestamptz, ordinal int)
    LEFT JOIN auth.users u ON u.id = a.user_id
    LEFT JOIN auth.service_accounts account ON account.id = a.user_id AND u.id IS NULL
    ORDER BY ordinal
    ON CONFLICT (conversation_id, principal_id) DO UPDATE
      SET assigned_at = CASE WHEN ${params.assignedAt !== undefined}
        THEN LEAST(mail.conversation_assignees.assigned_at, EXCLUDED.assigned_at) ELSE mail.conversation_assignees.assigned_at END
  `;
  // Only this writer mirrors the earliest human assignee for older Mail images; all reads use the join table.
  await tx`
    UPDATE mail.conversations SET assignee_user_id = (
      SELECT user_id FROM mail.conversation_assignees WHERE conversation_id = ${params.conversationId}::uuid AND user_id IS NOT NULL
      ORDER BY assigned_at, principal_id LIMIT 1
    ) WHERE id = ${params.conversationId}::uuid AND mailbox_id = ${params.mailboxId}::uuid
  `;
  if (removed.length > 0) {
    const [conversation] = await tx<
      { short_id: string }[]
    >`SELECT short_id FROM mail.conversations WHERE id = ${params.conversationId}::uuid`;
    if (!conversation) throw new Error("Conversation missing while publishing assignment removal");
    for (const user of removed)
      await mailLive.publish(tx, { key: `${params.mailboxId}:${user.user_id}`, data: { conversationId: conversation.short_id } });
  }
};

export const lockMailboxForCollaboration = async (
  context: MailRequestContext,
  mailboxId: string,
  permission: "read" | "write",
  db: SqlClient,
  conversationId?: string,
): Promise<Result<PermissionLevel>> => {
  const [mailbox] = await db<{ id: string }[]>`
    SELECT id FROM mail.mailboxes
    WHERE id = ${mailboxId}::uuid AND deleted_at IS NULL
    FOR SHARE
  `;
  if (!mailbox) return fail(err.notFound("Mailbox"));
  return conversationId
    ? requireConversationCollaborationPermission(context, mailboxId, conversationId, permission, db)
    : requireMailboxCollaborationPermission(context, mailboxId, permission, db);
};

const loadCollaboration = async (
  mailboxId: string,
  conversationId: string,
  db: SqlClient = sql,
): Promise<ConversationCollaboration | null> => {
  const [row] = await db<CollaborationRow[]>`
    SELECT
      c.id,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', a.principal_id, 'uid', COALESCE(u.uid, account.name),
        'displayName', COALESCE(NULLIF(u.display_name, ''), u.uid, account.name), 'avatarHash', u.avatar_hash
      ) || CASE WHEN account.id IS NULL THEN '{}'::jsonb
        ELSE jsonb_strip_nulls(jsonb_build_object('type', 'service_account', 'serviceAccountKind', account.kind)) END
      ORDER BY a.assigned_at, a.principal_id)
      FROM mail.conversation_assignees a LEFT JOIN auth.users u ON u.id = a.user_id
      LEFT JOIN auth.service_accounts account ON account.id = a.service_account_id
      WHERE a.conversation_id = c.id), '[]'::jsonb) AS assignees,
      c.work_status,
      c.snoozed_until,
      c.revision
    FROM mail.conversations c
    WHERE c.id = ${conversationId}::uuid AND c.mailbox_id = ${mailboxId}::uuid
  `;
  if (!row) return null;
  return {
    conversationId: row.id,
    assignees: row.assignees,
    workStatus: row.work_status,
    snoozedUntil: toNullableIso(row.snoozed_until),
    revision: Number(row.revision),
  };
};

export const insertActivity = async (params: {
  db: SqlClient;
  mailboxId: string;
  conversationId: string;
  context: MailRequestContext | null;
  actorOverride?: ActorRef;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
}): Promise<string> => {
  const actor = activityActorIdentity(params.context, params.actorOverride);
  const [event] = await params.db<{ id: string | number }[]>`
    INSERT INTO mail.activity_events (
      mailbox_id, conversation_id, actor_kind, actor_id, action, outcome, target_type, target_id, metadata
    ) VALUES (
      ${params.mailboxId}::uuid,
      ${params.conversationId}::uuid,
      ${actor.kind},
      ${actor.id}::uuid,
      ${params.action},
      'confirmed',
      ${params.targetType},
      ${params.targetId}::uuid,
      ${params.metadata ?? {}}::jsonb
    )
    RETURNING id
  `;
  if (!event) throw new Error("Mail activity insert returned no row");
  return String(event.id);
};

const finishMutation = async <T>(result: Result<CollaborationMutation<T>>): Promise<Result<T>> => {
  if (!result.ok) return result;
  if (result.data.event) mailLive.wake();
  return ok(result.data.value);
};

export const listAssignableUsers = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  search?: string;
  self?: boolean;
  limit?: number;
}): Promise<Result<MailAssignableUser[]>> => {
  const allowed = await requireMailboxCollaborationPermission(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const viewer = personalPrincipal(params.context);
  const users = await listOfferedAssignees({
    mailboxId: params.mailboxId,
    viewer,
    search: params.search,
    userIds: params.self ? [viewer.id] : undefined,
    limit: Math.min(Math.max(params.limit ?? 50, 1), 200),
  });
  return ok(
    users.map((user) => ({
      ...collaboratorFromAccessUser(user),
      scope: user.scope,
      permission: user.permission,
      description: accessUserDescription(user),
    })),
  );
};

/** The people a drag can offer without a request: the assignment search takes over beyond them. */
export const MAIL_DROP_ASSIGNEE_LIMIT = 200;
/**
 * The person's own latest collaboration changes in the mailbox (assignment, status, snooze) that order the drag's
 * people: whom they added there comes first. A fixed window keeps the read bounded; status-only changes count toward
 * it and add no one.
 */
export const MAIL_DROP_ASSIGNMENT_HISTORY = 100;

export type MailDropAssignees = {
  /** Who the person assigned most often lately comes first, then everyone else A–Z; at most MAIL_DROP_ASSIGNEE_LIMIT. */
  people: MailCollaborator[];
  /** More people can be assigned than `people` holds; a drop on "someone else" then opens the search. */
  more: boolean;
};

/**
 * Whom the actor added as assignee in their latest MAIL_DROP_ASSIGNMENT_HISTORY collaboration changes of the mailbox,
 * most often first. `activity_events_actor_assignment_idx` reads exactly those rows, however long the mailbox's history is.
 */
export const dropAssigneeOrderQuery = (db: SqlClient, params: { mailboxId: string; actor: { kind: string; id: string | null } }) =>
  db<{ user_id: string }[]>`
    SELECT added.user_id
    FROM (
      SELECT activity.id, activity.metadata
      FROM mail.activity_events activity
      WHERE activity.mailbox_id = ${params.mailboxId}::uuid
        AND activity.action = 'conversation.collaboration_updated'
        AND activity.actor_id = ${params.actor.id}::uuid
        AND activity.actor_kind = ${params.actor.kind}
      ORDER BY activity.id DESC
      LIMIT ${MAIL_DROP_ASSIGNMENT_HISTORY}
    ) recent
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(recent.metadata #> '{after,assigneeUserIds}', '[]'::jsonb)) AS added(user_id)
    WHERE NOT COALESCE(recent.metadata #> '{before,assigneeUserIds}', '[]'::jsonb) ? added.user_id
    GROUP BY added.user_id
    ORDER BY count(*) DESC, max(recent.id) DESC
  `;

/**
 * The people a dragged conversation can be assigned to, for the workspace's first load. Only people who may assign
 * get them: mailbox-wide writers. Whoever sees assigned conversations only, or reads only, gets a refusal.
 */
export const listDropAssignees = async (params: { context: MailRequestContext; mailboxId: string }): Promise<Result<MailDropAssignees>> => {
  // A mailbox-wide grant only: people who see assigned conversations only have none, as for listAssignableUsers.
  const allowed = await requireMailboxCollaborationPermission(params.context, params.mailboxId, "write");
  if (!allowed.ok) return allowed;
  const actor = activityActorIdentity(params.context);
  const viewer = personalPrincipal(params.context);
  const [eligible, frequent] = await Promise.all([
    listOfferedAssignees({ mailboxId: params.mailboxId, viewer, limit: MAIL_DROP_ASSIGNEE_LIMIT + 1 }),
    dropAssigneeOrderQuery(sql, { mailboxId: params.mailboxId, actor }),
  ]);
  // Beyond the limit, the A–Z page can miss someone assigned often: they are looked up by ID and still come first.
  const shown = new Set(eligible.map((user) => user.id));
  const missing = eligible.length > MAIL_DROP_ASSIGNEE_LIMIT ? frequent.map((row) => row.user_id).filter((id) => !shown.has(id)) : [];
  const candidates = missing.length
    ? [...eligible, ...(await listOfferedAssignees({ mailboxId: params.mailboxId, viewer, userIds: missing, limit: missing.length }))]
    : eligible;
  const rank = new Map(frequent.map((row, index) => [row.user_id, index]));
  const people = candidates
    .map((user, index) => ({ user, order: rank.get(user.id) ?? frequent.length + index }))
    .sort((a, b) => a.order - b.order)
    .slice(0, MAIL_DROP_ASSIGNEE_LIMIT)
    .map(({ user }) => collaboratorFromAccessUser(user));
  return ok({ people, more: eligible.length > MAIL_DROP_ASSIGNEE_LIMIT });
};

export const getConversationCollaboration = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
}): Promise<Result<ConversationCollaboration>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, params.conversationId);
  if (!visible.ok) return visible;
  const state = await loadCollaboration(params.mailboxId, params.conversationId);
  return state ? ok(state) : fail(err.notFound("Conversation"));
};

type ConversationCollaborationMutation = CollaborationMutation<ConversationCollaboration> & { addedUserIds: string[] };

/**
 * The latest decision that covers a still unhydrated link, or changes its status or snooze, wins:
 * Done, Waiting, and a future snooze cover it; Needs action, reopening, and clearing a snooze
 * release it only when the status or snooze changes. A no-op release is not a decision because
 * it does not move the revision that fences older automation steps.
 * The caller holds the conversation row lock. Update only visible, unhydrated links, limited to
 * messageId when supplied. A conversation timestamp cannot express which links the decision saw.
 * onlyUndecided lets a stale workflow step cover a link without overriding a newer decision.
 */
export const recordConversationStatusDecision = async (
  db: SqlClient,
  params: { conversationId: string; covers: boolean; messageId?: string; onlyUndecided?: boolean },
): Promise<void> => {
  await db`
    UPDATE mail.conversation_messages link
    SET status_covered = ${params.covers}
    FROM mail.message_contents message
    WHERE link.conversation_id = ${params.conversationId}::uuid
      AND (${params.messageId ?? null}::uuid IS NULL OR link.message_id = ${params.messageId ?? null}::uuid)
      AND message.id = link.message_id
      AND NOT ${isMessageTextStored(sql`message`)}
      AND link.status_covered IS DISTINCT FROM ${params.covers}
      AND (${params.onlyUndecided === true} = false OR link.status_covered IS NULL)
  `;
};

const applyConversationCollaborationInTransaction = async (params: {
  context: MailRequestContext | null;
  mailboxId: string;
  conversationId: string;
  input: AppliedConversationCollaborationInput;
  db: SqlClient;
  actorOverride?: ActorRef;
  activityMetadata?: Record<string, unknown>;
  assigneesToValidate?: readonly string[];
}): Promise<Result<ConversationCollaborationMutation>> => {
  const [current] = await params.db<CollaborationRow[]>`
    SELECT
      c.id,
      '[]'::jsonb AS assignees,
      c.work_status,
      c.snoozed_until,
      c.revision
    FROM mail.conversations c
    WHERE c.id = ${params.conversationId}::uuid AND c.mailbox_id = ${params.mailboxId}::uuid
    FOR UPDATE
  `;
  if (!current) return fail(err.notFound("Conversation"));
  if (Number(current.revision) !== params.input.expectedRevision) {
    return fail(err.conflict("Conversation was changed by another collaborator"));
  }
  const currentAssigneeIds = await loadConversationAssigneeIds(params.db, params.conversationId);
  const nextAssigneeIds = params.input.assigneeUserIds === undefined ? currentAssigneeIds : [...new Set(params.input.assigneeUserIds)];
  if (params.input.assigneeUserIds !== undefined) {
    if (params.input.assigneeUserIds.length > MAIL_CONVERSATION_ASSIGNEE_LIMIT)
      return fail(mailLimitFailure("assignees", MAIL_CONVERSATION_ASSIGNEE_LIMIT));
    // Only people being added must be eligible; one whose access lapsed stays until someone removes them.
    const added = nextAssigneeIds.filter((id) => !currentAssigneeIds.includes(id));
    const validAssignees = await validateAssignees(params.mailboxId, params.assigneesToValidate ?? added, params.db);
    if (!validAssignees.ok) return validAssignees;
  }

  let nextStatus = "workStatus" in params.input && params.input.workStatus ? params.input.workStatus : current.work_status;
  if ("completion" in params.input && params.input.completion && params.input.completion !== "open") nextStatus = params.input.completion;
  if ("completion" in params.input && params.input.completion === "open") {
    const [latest] = await params.db<
      {
        outbound: boolean;
        in_reply_to: string | null;
        reference_ids: string[];
        protocol_facts: Record<string, unknown> | string;
      }[]
    >`
      SELECT
        EXISTS (
          SELECT 1
          FROM mail.message_addresses sender
          JOIN mail.sender_identities identity
            ON identity.mailbox_id = conversation.mailbox_id
           AND lower(identity.from_address) = sender.normalized_email
          WHERE sender.message_id = message.id AND sender.role = 'from'
        ) AS outbound,
        message.in_reply_to,
        message.reference_ids,
        message.protocol_facts
      FROM mail.conversations conversation
      JOIN mail.conversation_messages link ON link.conversation_id = conversation.id
      JOIN mail.message_contents message ON message.id = link.message_id
      WHERE conversation.id = ${params.conversationId}::uuid
        AND (
          ${isMessageTextStored(sql`message`)}
          OR ${isTerminalHydrationFailure({
            hydrationStatus: sql`message.hydration_status`,
            hydrationAttempt: sql`message.hydration_attempt`,
          })}
        )
        AND (
          NOT EXISTS (SELECT 1 FROM mail.outbox_submissions submission WHERE submission.message_id = message.id)
          OR EXISTS (
            SELECT 1
            FROM mail.outbox_submissions submission
            WHERE submission.message_id = message.id
              AND submission.state IN ('accepted', 'sent_sync_pending', 'sent', 'reconciled_accepted')
          )
        )
      ORDER BY message.internal_date DESC, message.id DESC
      LIMIT 1
    `;
    if (!latest) {
      nextStatus = "needs_action";
    } else {
      const facts = parseMessageProtocolFacts(
        typeof latest.protocol_facts === "string" ? JSON.parse(latest.protocol_facts) : latest.protocol_facts,
      );
      nextStatus = deriveReopenedConversationWorkStatus({
        direction: latest.outbound ? "outbound" : "inbound",
        intent: latest.outbound && (latest.in_reply_to || latest.reference_ids.length > 0) ? "observed_reply" : "observed_message",
        automatic: isAutomaticSubmission(facts.autoSubmitted),
      });
    }
  }
  const requestedSnooze =
    params.input.snoozedUntil === undefined
      ? undefined
      : params.input.snoozedUntil === null
        ? null
        : new Date(params.input.snoozedUntil).toISOString();
  if (requestedSnooze) {
    if (Date.parse(requestedSnooze) <= Date.now()) return fail(err.badInput("Snooze time must be in the future"));
    if (nextStatus === "done") return fail(err.badInput("A completed conversation cannot be snoozed"));
  }

  const covers =
    ("workStatus" in params.input && (params.input.workStatus === "done" || params.input.workStatus === "waiting")) ||
    ("completion" in params.input && (params.input.completion === "done" || params.input.completion === "waiting")) ||
    Boolean(requestedSnooze);
  const assigneesChanged =
    nextAssigneeIds.length !== currentAssigneeIds.length || nextAssigneeIds.some((id) => !currentAssigneeIds.includes(id));
  const completionChanged = "completion" in params.input && params.input.completion !== undefined;
  const nextSnoozedUntil =
    nextStatus === "done" || completionChanged
      ? null
      : requestedSnooze === undefined
        ? toNullableIso(current.snoozed_until)
        : requestedSnooze;
  const statusOrSnoozeChanged = nextStatus !== current.work_status || nextSnoozedUntil !== toNullableIso(current.snoozed_until);
  if (
    (covers || statusOrSnoozeChanged) &&
    (("workStatus" in params.input && params.input.workStatus) ||
      ("completion" in params.input && params.input.completion !== undefined) ||
      params.input.snoozedUntil !== undefined)
  ) {
    await recordConversationStatusDecision(params.db, {
      conversationId: params.conversationId,
      covers,
    });
  }
  const unchanged = !assigneesChanged && !statusOrSnoozeChanged;
  if (unchanged) {
    const state = await loadCollaboration(params.mailboxId, params.conversationId, params.db);
    return state ? ok({ value: state, event: null, addedUserIds: [] }) : fail(err.notFound("Conversation"));
  }

  await params.db`
    UPDATE mail.conversations
    SET
      work_status = ${nextStatus},
      snoozed_until = ${nextSnoozedUntil}::timestamptz,
      revision = revision + 1
    WHERE id = ${params.conversationId}::uuid
  `;
  if (assigneesChanged)
    await writeConversationAssignees(params.db, {
      mailboxId: params.mailboxId,
      conversationId: params.conversationId,
      userIds: nextAssigneeIds,
    });
  const state = await loadCollaboration(params.mailboxId, params.conversationId, params.db);
  if (!state) return fail(err.internal("Updated conversation could not be loaded"));
  const activityId = await insertActivity({
    db: params.db,
    mailboxId: params.mailboxId,
    conversationId: params.conversationId,
    context: params.context,
    actorOverride: params.actorOverride,
    action: "conversation.collaboration_updated",
    targetType: "conversation",
    targetId: params.conversationId,
    metadata: {
      ...params.activityMetadata,
      before: {
        assigneeUserIds: currentAssigneeIds,
        workStatus: current.work_status,
        snoozedUntil: toNullableIso(current.snoozed_until),
        revision: Number(current.revision),
      },
      after: {
        assigneeUserIds: state.assignees.map((user) => user.id),
        workStatus: state.workStatus,
        snoozedUntil: state.snoozedUntil,
        revision: state.revision,
      },
    },
  });
  return ok({
    value: state,
    event: {
      mailboxId: params.mailboxId,
      conversationId: params.conversationId,
      reason: "collaboration",
      targetId: params.conversationId,
      activityId,
    },
    addedUserIds: nextAssigneeIds.filter((id) => !currentAssigneeIds.includes(id)),
  });
};

export const updateConversationCollaborationInTransaction = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: AppliedConversationCollaborationInput;
  db: SqlClient;
  actorOverride?: ActorRef;
  activityMetadata?: Record<string, unknown>;
}): Promise<Result<ConversationCollaborationMutation>> => {
  const access = await requireMailboxAccess(params.context, params.mailboxId, "write", params.db);
  if (!access.ok) return access;
  if (access.data.scope === "assigned" && params.input.assigneeUserIds !== undefined)
    return fail(err.forbidden("Assignments require mailbox-wide write access"));
  const allowed = await lockMailboxForCollaboration(params.context, params.mailboxId, "write", params.db, params.conversationId);
  if (!allowed.ok) return allowed;
  // Match the lock order used by the batch paths before checking the event link.
  await params.db`SELECT id FROM mail.conversations WHERE id=${params.conversationId}::uuid FOR UPDATE`;
  const eligible = await requireCodeWorkStateEligibility({ ...params, conversationIds: [params.conversationId] });
  return eligible.ok ? applyConversationCollaborationInTransaction(params) : eligible;
};

/**
 * Updates one conversation and reports an assignee change for the caller's
 * notification. Use `conversationAssignments.updateConversationCollaboration`,
 * which also notifies the new assignee.
 */
export const applyConversationCollaboration = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: UpdateConversationCollaboration;
}): Promise<Result<{ collaboration: ConversationCollaboration; assignment: ConversationAssignmentChange | null }>> => {
  let result: Result<{ mutation: ConversationCollaborationMutation; assignment: ConversationAssignmentChange | null }>;
  try {
    result = await sql.begin(async (tx) => {
      const applied = await updateConversationCollaborationInTransaction({ ...params, db: tx });
      if (!applied.ok) return applied;
      if (applied.data.addedUserIds.length === 0 || !applied.data.event) return ok({ mutation: applied.data, assignment: null });
      const [names] = await tx<{ mailbox_short_id: string; mailbox_name: string; conversation_short_id: string }[]>`
        SELECT m.short_id AS mailbox_short_id, m.name AS mailbox_name, c.short_id AS conversation_short_id
        FROM mail.conversations c
        JOIN mail.mailboxes m ON m.id = c.mailbox_id
        WHERE c.id = ${params.conversationId}::uuid
      `;
      if (!names) return fail(err.notFound("Conversation"));
      return ok({
        mutation: applied.data,
        assignment: {
          mailbox: { shortId: names.mailbox_short_id, name: names.mailbox_name },
          conversationIds: [names.conversation_short_id],
          activityIds: [applied.data.event.activityId],
          added: applied.data.addedUserIds.map((userId) => ({ userId, conversationIds: [names.conversation_short_id] })),
        },
      });
    });
  } catch {
    return fail(err.internal("Failed to update conversation collaboration"));
  }
  if (!result.ok) return result;
  const collaboration = await finishMutation(ok(result.data.mutation));
  return collaboration.ok ? ok({ collaboration: collaboration.data, assignment: result.data.assignment }) : collaboration;
};

export type ConversationAssignmentStatus = "ok" | "not_found";

export type ConversationAssignmentResult = {
  assignees: MailCollaborator[];
  /** One entry per requested conversation, in request order, keyed by its public id. */
  results: Array<{ conversationId: string; status: ConversationAssignmentStatus }>;
};

/** Committed assignment changes, grouped by newly added user for notifications. */
export type ConversationAssignmentChange = {
  mailbox: { shortId: string; name: string };
  /** Public ids of the conversations whose assignee set changed. */
  conversationIds: string[];
  activityIds: string[];
  added: Array<{ userId: string; conversationIds: string[] }>;
};

/**
 * Assigns or unassigns many conversations of one mailbox in one transaction.
 * Every conversation goes through the single-conversation collaboration path,
 * so permissions, assignee eligibility, and per-conversation activity stay
 * identical. Mail permissions are mailbox-wide: a caller without write access
 * fails the whole request, while ids that are not in this mailbox report
 * `not_found`. Use `conversationAssignments.assignConversations`, which also
 * notifies the assignee once.
 */
export const applyConversationAssignments = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationIds: readonly string[];
  assigneeUserIds: readonly string[];
  mode: "add" | "remove" | "replace";
  onlyIfUnassigned?: boolean;
  expectedRevision?: number;
}): Promise<
  Result<{
    result: ConversationAssignmentResult;
    change: ConversationAssignmentChange;
    collaborations: Map<string, ConversationCollaboration>;
  }>
> => {
  if (params.conversationIds.length === 0 || params.conversationIds.length > MAIL_CONVERSATION_BATCH_LIMIT)
    return fail(mailLimitFailure("conversations", MAIL_CONVERSATION_BATCH_LIMIT));
  if (params.assigneeUserIds.length > MAIL_CONVERSATION_ASSIGNEE_LIMIT)
    return fail(mailLimitFailure("assignees", MAIL_CONVERSATION_ASSIGNEE_LIMIT));
  if (
    params.onlyIfUnassigned &&
    (params.mode !== "add" ||
      params.assigneeUserIds.length === 0 ||
      params.conversationIds.length !== 1 ||
      params.expectedRevision === undefined)
  )
    return fail(err.badInput("Unassigned-only assignment requires one conversation, a revision, and a nonempty add"));
  // An assignee ID counts the same in capital and small letters.
  const userIds = [...new Set(params.assigneeUserIds.map((id) => id.toLowerCase()))];
  if (params.mode !== "replace" && userIds.length === 0) return fail(err.badInput("Add and remove require at least one user"));
  const requestedIds = [...new Set(params.conversationIds)];
  type ChangeEvent = NonNullable<CollaborationMutation<ConversationCollaboration>["event"]>;
  type Committed = {
    assignees: MailCollaborator[];
    found: Set<string>;
    events: ChangeEvent[];
    changedIds: string[];
    added: Map<string, string[]>;
    collaborations: Map<string, ConversationCollaboration>;
    mailbox: { shortId: string; name: string };
  };
  let result: Result<Committed>;
  try {
    result = await sql.begin(async (tx): Promise<Result<Committed>> => {
      // Assignment always requires mailbox-wide write access, including removals.
      const allowed = await lockMailboxForCollaboration(params.context, params.mailboxId, "write", tx);
      if (!allowed.ok) return allowed;
      const [mailbox] = await tx<
        { short_id: string; name: string }[]
      >`SELECT short_id, name FROM mail.mailboxes WHERE id = ${params.mailboxId}::uuid`;
      if (!mailbox) return fail(err.notFound("Mailbox"));
      // Stable lock order prevents concurrent bulk assignments from deadlocking.
      const rows = await tx<{ id: string; short_id: string; revision: string | number }[]>`
        SELECT id, short_id, revision FROM mail.conversations
        WHERE mailbox_id = ${params.mailboxId}::uuid AND short_id IN (SELECT value FROM jsonb_array_elements_text(${requestedIds}::jsonb))
        ORDER BY id FOR UPDATE
      `;
      const people = await listAssignmentPeople({ ...params, userIds }, tx);
      const eligible = await requireCodeWorkStateEligibility({ ...params, conversationIds: rows.map((row) => row.id), db: tx });
      if (!eligible.ok) return eligible;
      const next = new Map<string, string[]>();
      const addedIds = new Set<string>();
      for (const row of rows) {
        const current = await loadConversationAssigneeIds(tx, row.id);
        if (params.expectedRevision !== undefined && Number(row.revision) !== params.expectedRevision)
          return fail(err.conflict("Conversation was changed by another collaborator"));
        if (params.onlyIfUnassigned && current.length > 0) return fail(err.conflict("Conversation already has an assignee"));
        const ids =
          params.mode === "replace"
            ? userIds
            : params.mode === "add"
              ? [...new Set([...current, ...userIds])]
              : current.filter((id) => !userIds.includes(id));
        if (ids.length > MAIL_CONVERSATION_ASSIGNEE_LIMIT) return fail(mailLimitFailure("assignees", MAIL_CONVERSATION_ASSIGNEE_LIMIT));
        next.set(row.id, ids);
        for (const id of ids) if (!current.includes(id)) addedIds.add(id);
      }
      // Like a single update, only principals being added must be eligible.
      const valid = await validateAssignees(params.mailboxId, [...addedIds], tx);
      if (!valid.ok) return valid;
      const events: ChangeEvent[] = [];
      const changedIds: string[] = [];
      const added = new Map<string, string[]>();
      const collaborations = new Map<string, ConversationCollaboration>();
      for (const row of rows) {
        const applied = await applyConversationCollaborationInTransaction({
          context: params.context,
          mailboxId: params.mailboxId,
          conversationId: row.id,
          input: { expectedRevision: Number(row.revision), assigneeUserIds: next.get(row.id) },
          assigneesToValidate: [],
          db: tx,
        });
        if (!applied.ok) throw applied.error;
        collaborations.set(row.short_id, applied.data.value);
        if (applied.data.event) {
          events.push(applied.data.event);
          changedIds.push(row.short_id);
          for (const userId of applied.data.addedUserIds) added.set(userId, [...(added.get(userId) ?? []), row.short_id]);
        }
      }
      return ok({
        assignees: people,
        found: new Set(rows.map((row) => row.short_id)),
        events,
        changedIds,
        added,
        collaborations,
        mailbox: { shortId: mailbox.short_id, name: mailbox.name },
      });
    });
  } catch {
    return fail(err.internal("Failed to assign conversations"));
  }
  if (!result.ok) return result;
  const committed = result.data;
  if (committed.events.length > 0) mailLive.wake();
  return ok({
    collaborations: committed.collaborations,
    result: {
      assignees: committed.assignees,
      results: params.conversationIds.map((conversationId) => ({
        conversationId,
        status: committed.found.has(conversationId) ? "ok" : "not_found",
      })),
    },
    change: {
      mailbox: committed.mailbox,
      conversationIds: committed.changedIds,
      activityIds: committed.events.map((event) => event.activityId),
      added: [...committed.added].map(([userId, conversationIds]) => ({ userId, conversationIds })),
    },
  });
};

/**
 * Completes or reopens many conversations of one mailbox in one transaction.
 * Like a single completion, this requires write access and actorRead execution;
 * assigned-only writers may update only their visible conversations. Missing,
 * foreign, and invisible ids report `not_found`. Each row uses its current
 * revision through the single-conversation collaboration mutation.
 */
export const applyConversationCompletions = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationIds: readonly string[];
  completion: "done" | "open" | "waiting" | "needs_action";
  expectedRevisions?: Record<string, number>;
}): Promise<Result<ConversationCompletionResult>> => {
  if (params.conversationIds.length === 0 || params.conversationIds.length > MAIL_CONVERSATION_BATCH_LIMIT)
    return fail(mailLimitFailure("conversations", MAIL_CONVERSATION_BATCH_LIMIT));
  const requestedIds = [...new Set(params.conversationIds)];
  let result: Result<{ collaborations: Map<string, ConversationCollaboration>; changed: boolean }>;
  try {
    result = await sql.begin(async (tx) => {
      // Read access under the mailbox lock, like a single completion, so a concurrent grant change cannot go stale.
      const [mailbox] = await tx<{ id: string }[]>`
        SELECT id FROM mail.mailboxes
        WHERE id = ${params.mailboxId}::uuid AND deleted_at IS NULL
        FOR SHARE
      `;
      if (!mailbox) return fail(err.notFound("Mailbox"));
      const access = await requireMailboxAccess(params.context, params.mailboxId, "write", tx);
      if (!access.ok) return access;
      const execution = await resolveMailExecution({
        mailboxId: params.mailboxId,
        operation: "actorRead",
        context: params.context,
        conversationScoped: true,
        db: tx,
      });
      if (!execution.ok) return execution;
      // Share the stable lock order with bulk assignment.
      const locked = await tx<{ id: string; short_id: string; revision: string | number }[]>`
        SELECT id, short_id, revision FROM mail.conversations
        WHERE mailbox_id = ${params.mailboxId}::uuid
          AND short_id IN (SELECT value FROM jsonb_array_elements_text(${requestedIds}::jsonb))
          AND ${conversationVisibleTo(access.data, sql`id`)}
        ORDER BY id FOR UPDATE
      `;
      // A row lock that waited for a concurrent unassignment still judged visibility on the old snapshot,
      // and the revision it returns is already the new one. Recheck visibility now that the locks are held.
      const visibleIds =
        access.data.scope === "mailbox" || locked.length === 0
          ? null
          : new Set(
              (
                await tx<{ id: string }[]>`
                  SELECT id FROM mail.conversations
                  WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${locked.map((row) => row.id)}::jsonb))
                    AND ${conversationVisibleTo(access.data, sql`id`)}
                `
              ).map((row) => row.id),
            );
      const rows = visibleIds ? locked.filter((row) => visibleIds.has(row.id)) : locked;
      const eligible = await requireCodeWorkStateEligibility({ ...params, conversationIds: rows.map((row) => row.id), db: tx });
      if (!eligible.ok) return eligible;
      // Check every requested fence before any write, so a conflict leaves the batch unchanged.
      if (params.expectedRevisions && rows.some((row) => params.expectedRevisions?.[row.short_id] !== Number(row.revision)))
        return fail(err.conflict("Conversation was changed by another collaborator"));
      const collaborations = new Map<string, ConversationCollaboration>();
      let changed = false;
      for (const row of rows) {
        const applied = await applyConversationCollaborationInTransaction({
          context: params.context,
          mailboxId: params.mailboxId,
          conversationId: row.id,
          input: { expectedRevision: Number(row.revision), completion: params.completion },
          db: tx,
        });
        if (!applied.ok) throw applied.error;
        collaborations.set(row.short_id, applied.data.value);
        if (applied.data.event) changed = true;
      }
      return ok({ collaborations, changed });
    });
  } catch {
    return fail(err.internal("Failed to update conversations"));
  }
  if (!result.ok) return result;
  if (result.data.changed) mailLive.wake();
  return ok({
    completion: params.completion,
    results: params.conversationIds.map((conversationId) => {
      const collaboration = result.data.collaborations.get(conversationId);
      return collaboration
        ? { conversationId, status: "ok" as const, workStatus: collaboration.workStatus, revision: collaboration.revision }
        : { conversationId, status: "not_found" as const };
    }),
  });
};

export const releaseDueSnoozes = async (batchSize = 500): Promise<number> => {
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
    throw new TypeError("Snooze release batch size must be a positive safe integer");
  }
  let released = 0;
  for (;;) {
    const events = await sql.begin(
      async (tx) =>
        tx<{ mailbox_id: string; conversation_id: string; activity_id: string | number }[]>`
        WITH due AS (
          SELECT id, mailbox_id, snoozed_until
          FROM mail.conversations
          WHERE snoozed_until <= now()
          ORDER BY snoozed_until, id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        ),
        updated AS (
          UPDATE mail.conversations conversation
          SET snoozed_until = NULL, revision = revision + 1, updated_at = now()
          FROM due
          WHERE conversation.id = due.id
          RETURNING conversation.id, conversation.mailbox_id, due.snoozed_until, conversation.revision
        )
        INSERT INTO mail.activity_events (
          mailbox_id, conversation_id, actor_kind, action, outcome, target_type, target_id, metadata
        )
        SELECT
          updated.mailbox_id,
          updated.id,
          'system',
          'conversation.snooze_expired',
          'confirmed',
          'conversation',
          updated.id,
          jsonb_build_object(
            'before', jsonb_build_object('snoozedUntil', updated.snoozed_until),
            'after', jsonb_build_object('snoozedUntil', NULL, 'revision', updated.revision)
          )
        FROM updated
        RETURNING mailbox_id, conversation_id, id AS activity_id
      `,
    );
    if (events.length > 0) mailLive.wake();
    released += events.length;
    if (events.length < batchSize) return released;
  }
};

const commentColumns = (access?: MailboxAccess) => sql`
  comment.id,
  comment.conversation_id,
  comment.body_markdown,
  comment.summary_metadata,
  comment.author_kind,
  comment.author_id,
  COALESCE(
    NULLIF(author_user.display_name, ''),
    author_user.uid,
    author_service.name,
    CASE comment.author_kind
      WHEN 'user' THEN 'Former user'
      WHEN 'service_account' THEN 'Former service account'
      ELSE 'Workflow'
    END
  ) AS author_display_name,
  author_user.avatar_hash AS author_avatar_hash,
  CASE WHEN ${access ? messageVisibleTo(access, sql`comment.referenced_message_id`) : sql`true`} THEN comment.referenced_message_id ELSE NULL END AS referenced_message_id,
  comment.revision,
  comment.edited_at,
  comment.deleted_at,
  comment.created_at,
  comment.updated_at
`;

const canMutateComment = (
  row: Pick<CommentRow, "author_kind" | "author_id" | "created_at" | "deleted_at">,
  actor?: CommentReader,
): boolean =>
  Boolean(
    actor &&
      !row.deleted_at &&
      serviceAccounts.isOwnActor(actor.own, row.author_kind, row.author_id) &&
      Date.now() - new Date(row.created_at).getTime() <= COMMENT_MUTATION_WINDOW_MS,
  );

const mapComment = (row: CommentRow, actor?: CommentReader): ConversationComment => {
  const summary = row.summary_metadata;
  const canMutate = !summary && canMutateComment(row, actor);
  return {
    ...(summary ? { summary: { source: summary.source ?? null, generatedAt: summary.generatedAt ?? null } } : {}),
    id: row.id,
    conversationId: row.conversation_id,
    body: row.deleted_at ? null : row.body_markdown,
    author: summary
      ? {
          kind: summary.author?.kind ?? "unknown",
          id: summary.author?.id ?? null,
          displayName: summary.author?.name ?? "",
          avatarHash: null,
        }
      : {
          kind: row.author_kind,
          id: row.author_id,
          displayName: row.author_display_name,
          avatarHash: row.author_avatar_hash,
        },
    referencedMessageId: row.referenced_message_id,
    revision: Number(row.revision),
    canEdit: canMutate,
    canDelete: canMutate,
    editedAt: toNullableIso(row.edited_at),
    deletedAt: toNullableIso(row.deleted_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
};

const loadComment = async (params: {
  db: SqlClient;
  mailboxId: string;
  conversationId: string;
  commentId: string;
  actor?: CommentReader;
  access?: MailboxAccess;
}): Promise<ConversationComment | null> => {
  const [row] = await params.db<CommentRow[]>`
    SELECT ${commentColumns(params.access)}
    FROM mail.conversation_comments comment
    JOIN mail.conversations conversation ON conversation.id = comment.conversation_id
    LEFT JOIN auth.users author_user ON comment.author_kind = 'user' AND author_user.id = comment.author_id
    LEFT JOIN auth.service_accounts author_service
      ON comment.author_kind = 'service_account' AND author_service.id = comment.author_id
    WHERE comment.id = ${params.commentId}::uuid AND comment.summary_metadata IS NULL
      AND comment.conversation_id = ${params.conversationId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
  `;
  return row ? mapComment(row, params.actor) : null;
};

/** Outside the transaction that wrote a comment, because the names need a connection of their own. */
const withAuthorNames = async (
  params: { context: MailRequestContext; mailboxId: string },
  comments: readonly ConversationComment[],
  permission: PermissionLevel,
): Promise<ConversationComment[]> => {
  // A summary keeps the name that it was written with.
  const authors = await nameHistoryAccounts(
    comments.map(({ author, summary }) => (summary ? { ...author, id: null } : author)),
    { locale: params.context.locale, managedMailboxId: permission === "admin" ? params.mailboxId : null },
  );
  return comments.map((comment, index) => ({
    ...comment,
    author: { ...comment.author, displayName: authors[index]?.displayName ?? comment.author.displayName },
  }));
};

/** A comment that the caller just wrote, with the name that its history shows. */
const finishComment = async (
  params: { context: MailRequestContext; mailboxId: string },
  result: Result<CollaborationMutation<ConversationComment>>,
): Promise<Result<ConversationComment>> => {
  const comment = await finishMutation(result);
  if (!comment.ok || comment.data.author.kind !== "service_account") return comment;
  try {
    const permission = await getMailboxPermission(params.context, params.mailboxId);
    const [named] = await withAuthorNames(params, [comment.data], permission);
    return ok(named ?? comment.data);
  } catch {
    // The comment is saved. An error would make the caller write it a second time.
    return comment;
  }
};

export const getConversationComment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  commentId: string;
}): Promise<Result<ConversationComment>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, params.conversationId);
  if (!visible.ok) return visible;
  const comment = await loadComment({ db: sql, ...params, actor: await commentReader(params.context), access: allowed.data });
  if (!comment) return fail(err.notFound("Comment"));
  const [named] = await withAuthorNames(params, [comment], allowed.data.permission);
  return ok(named ?? comment);
};

const validateCommentReferences = async (params: {
  db: SqlClient;
  conversationId: string;
  referencedMessageId?: string | null;
}): Promise<Result<void>> => {
  if (params.referencedMessageId) {
    const [message] = await params.db<{ message_id: string }[]>`
      SELECT message_id FROM mail.conversation_messages
      WHERE conversation_id = ${params.conversationId}::uuid
        AND message_id = ${params.referencedMessageId}::uuid
    `;
    if (!message) return fail(err.badInput("Referenced message must belong to this conversation"));
  }
  return ok();
};

const lockCommentForMutation = async (params: {
  db: SqlClient;
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  commentId: string;
  expectedRevision: number;
  actor: CommentReader;
  action: "edit" | "delete";
}): Promise<Result<MutableCommentRow>> => {
  const [comment] = await params.db<MutableCommentRow[]>`
    SELECT comment.referenced_message_id, comment.revision, comment.body_markdown, comment.author_kind, comment.author_id, comment.deleted_at, comment.created_at
    FROM mail.conversation_comments comment
    JOIN mail.conversations conversation ON conversation.id = comment.conversation_id
    WHERE comment.id = ${params.commentId}::uuid AND comment.summary_metadata IS NULL
      AND comment.conversation_id = ${params.conversationId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
    FOR UPDATE OF comment
  `;
  if (!comment) return fail(err.notFound("Comment"));
  const access = await requireMailboxAccess(params.context, params.mailboxId, "read", params.db);
  if (!access.ok) return access;
  const reference = await requireVisibleMessages(
    access.data,
    comment.referenced_message_id ? [comment.referenced_message_id] : [],
    params.db,
  );
  if (!reference.ok) return reference;
  if (comment.deleted_at)
    return fail(err.badInput(params.action === "edit" ? "Deleted comments cannot be edited" : "Comment is already deleted"));
  if (Number(comment.revision) !== params.expectedRevision) return fail(err.conflict("Comment was changed by another collaborator"));
  const owner = serviceAccounts.isOwnActor(params.actor.own, comment.author_kind, comment.author_id);
  if (!owner) return fail(err.forbidden(`Only the comment author can ${params.action} this comment`));
  if (Date.now() - new Date(comment.created_at).getTime() > COMMENT_MUTATION_WINDOW_MS) {
    return fail(err.forbidden(`Comments can only be ${params.action === "edit" ? "edited" : "deleted"} within 10 minutes`));
  }
  return ok(comment);
};

export const listConversationComments = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  cursor?: string;
  limit?: number;
  order?: "oldest" | "newest";
  includeSummaries?: boolean;
}): Promise<Result<{ items: ConversationComment[]; nextCursor: string | null }>> => {
  const allowed = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  const visible = await requireVisibleConversation(allowed.data, params.conversationId);
  if (!visible.ok) return visible;
  const cursor = decodeDateCursor(params.cursor);
  if (!cursor.ok) return cursor;
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const newestFirst = params.order === "newest";
  const cursorPredicate = newestFirst
    ? sql`(comment.created_at, comment.id) < (${cursor.data?.date ?? null}::timestamptz, ${cursor.data?.id ?? null}::uuid)`
    : sql`(comment.created_at, comment.id) > (${cursor.data?.date ?? null}::timestamptz, ${cursor.data?.id ?? null}::uuid)`;
  const ordering = newestFirst ? sql`comment.created_at DESC, comment.id DESC` : sql`comment.created_at, comment.id`;
  const rows = await sql<(CommentRow & { cursor_at: string })[]>`
    SELECT ${commentColumns(allowed.data)},
           to_char(comment.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM mail.conversation_comments comment
    JOIN mail.conversations conversation ON conversation.id = comment.conversation_id
    LEFT JOIN auth.users author_user ON comment.author_kind = 'user' AND author_user.id = comment.author_id
    LEFT JOIN auth.service_accounts author_service
      ON comment.author_kind = 'service_account' AND author_service.id = comment.author_id
    WHERE comment.conversation_id = ${params.conversationId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
      AND (comment.summary_metadata IS NULL OR (${params.includeSummaries === true} AND comment.id IS DISTINCT FROM conversation.summary_entry_id))
      AND (
        ${cursor.data?.id ?? null}::uuid IS NULL
        OR ${cursorPredicate}
      )
    ORDER BY ${ordering}
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const cursorRow = pageRows.at(-1);
  const actor = await commentReader(params.context);
  const items = await withAuthorNames(
    params,
    pageRows.map((row) => mapComment(row, actor)),
    allowed.data.permission,
  );
  if (newestFirst) items.reverse();
  return ok({
    items,
    nextCursor: hasMore && cursorRow ? encodeDateCursor({ version: 1, date: cursorRow.cursor_at, id: cursorRow.id }) : null,
  });
};

export const createConversationComment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  input: CreateConversationComment;
}): Promise<Result<ConversationComment>> => {
  try {
    const result = await sql.begin(async (tx): Promise<Result<CollaborationMutation<ConversationComment>>> => {
      const allowed = await lockMailboxForCollaboration(params.context, params.mailboxId, "read", tx, params.conversationId);
      if (!allowed.ok) return allowed;
      const access = await requireMailboxAccess(params.context, params.mailboxId, "read", tx);
      if (!access.ok) return access;
      const visibleReference = await requireVisibleMessages(
        access.data,
        params.input.referencedMessageId ? [params.input.referencedMessageId] : [],
        tx,
      );
      if (!visibleReference.ok) return visibleReference;
      const [conversation] = await tx<{ id: string }[]>`
        SELECT id FROM mail.conversations
        WHERE id = ${params.conversationId}::uuid AND mailbox_id = ${params.mailboxId}::uuid
        FOR UPDATE
      `;
      if (!conversation) return fail(err.notFound("Conversation"));
      const references = await validateCommentReferences({
        db: tx,
        conversationId: params.conversationId,
        referencedMessageId: params.input.referencedMessageId,
      });
      if (!references.ok) return references;
      const actor = await commentReader(params.context, tx);
      const commentRows = await withShortIdDb(
        tx,
        "comment",
        (db, shortId) => db<{ id: string }[]>`
        INSERT INTO mail.conversation_comments (
          short_id, conversation_id, author_kind, author_id, body_markdown, referenced_message_id
        ) VALUES (
          ${shortId},
          ${params.conversationId}::uuid,
          ${actor.kind},
          ${actor.id}::uuid,
          ${params.input.body},
          ${params.input.referencedMessageId ?? null}::uuid
        )
        RETURNING id
      `,
      );
      const [comment] = commentRows;
      if (!comment) return fail(err.internal("Comment insert returned no row"));
      await tx`
        INSERT INTO mail.conversation_comment_versions (
          comment_id, revision, body_markdown, editor_kind, editor_id, deleted
        ) VALUES (${comment.id}::uuid, 1, ${params.input.body}, ${actor.kind}, ${actor.id}::uuid, false)
      `;
      await tx`UPDATE mail.conversations SET updated_at = now() WHERE id = ${params.conversationId}::uuid`;
      const value = await loadComment({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        commentId: comment.id,
        actor,
      });
      if (!value) return fail(err.internal("Created comment could not be loaded"));
      const activityId = await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        context: params.context,
        action: "conversation.comment_created",
        targetType: "comment",
        targetId: comment.id,
        metadata: {
          revision: 1,
          referencedMessageId: value.referencedMessageId,
        },
      });
      return ok({
        value,
        event: {
          mailboxId: params.mailboxId,
          conversationId: params.conversationId,
          reason: "comment",
          targetId: comment.id,
          activityId,
        },
      });
    });
    return finishComment(params, result);
  } catch {
    return fail(err.internal("Failed to create internal comment"));
  }
};

export const updateConversationComment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  commentId: string;
  input: UpdateConversationComment;
}): Promise<Result<ConversationComment>> => {
  try {
    const result = await sql.begin(async (tx): Promise<Result<CollaborationMutation<ConversationComment>>> => {
      const allowed = await lockMailboxForCollaboration(params.context, params.mailboxId, "read", tx, params.conversationId);
      if (!allowed.ok) return allowed;
      const actor = await commentReader(params.context, tx);
      const current = await lockCommentForMutation({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        commentId: params.commentId,
        expectedRevision: params.input.expectedRevision,
        actor,
        action: "edit",
      });
      if (!current.ok) return current;
      if (current.data.body_markdown === params.input.body) {
        const value = await loadComment({
          db: tx,
          mailboxId: params.mailboxId,
          conversationId: params.conversationId,
          commentId: params.commentId,
          actor,
        });
        if (!value) return fail(err.notFound("Comment"));
        return ok({ value, event: null });
      }
      const revision = params.input.expectedRevision + 1;
      const [updated] = await tx<{ id: string }[]>`
        UPDATE mail.conversation_comments
        SET body_markdown = ${params.input.body}, revision = ${revision}, edited_at = now()
        WHERE id = ${params.commentId}::uuid
          AND (author_kind, author_id) IN ${serviceAccounts.ownActorsSql(actor)}
          AND created_at >= now() - interval '10 minutes'
        RETURNING id
      `;
      if (!updated) return fail(err.forbidden("Comments can only be edited within 10 minutes"));
      await tx`
        INSERT INTO mail.conversation_comment_versions (
          comment_id, revision, body_markdown, editor_kind, editor_id, deleted
        ) VALUES (${params.commentId}::uuid, ${revision}, ${params.input.body}, ${actor.kind}, ${actor.id}::uuid, false)
      `;
      await tx`UPDATE mail.conversations SET updated_at = now() WHERE id = ${params.conversationId}::uuid`;
      const value = await loadComment({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        commentId: params.commentId,
        actor,
      });
      if (!value) return fail(err.internal("Updated comment could not be loaded"));
      const activityId = await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        context: params.context,
        action: "conversation.comment_updated",
        targetType: "comment",
        targetId: params.commentId,
        metadata: { revision },
      });
      return ok({
        value,
        event: {
          mailboxId: params.mailboxId,
          conversationId: params.conversationId,
          reason: "comment",
          targetId: params.commentId,
          activityId,
        },
      });
    });
    return finishComment(params, result);
  } catch {
    return fail(err.internal("Failed to update internal comment"));
  }
};

export const deleteConversationComment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  commentId: string;
  input: DeleteConversationComment;
}): Promise<Result<ConversationComment>> => {
  try {
    const result = await sql.begin(async (tx): Promise<Result<CollaborationMutation<ConversationComment>>> => {
      const allowed = await lockMailboxForCollaboration(params.context, params.mailboxId, "read", tx, params.conversationId);
      if (!allowed.ok) return allowed;
      const actor = await commentReader(params.context, tx);
      const current = await lockCommentForMutation({
        db: tx,
        context: params.context,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        commentId: params.commentId,
        expectedRevision: params.input.expectedRevision,
        actor,
        action: "delete",
      });
      if (!current.ok) return current;
      const revision = params.input.expectedRevision + 1;
      const [deleted] = await tx<{ id: string }[]>`
        UPDATE mail.conversation_comments
        SET revision = ${revision}, edited_at = now(), deleted_at = now()
        WHERE id = ${params.commentId}::uuid
          AND (author_kind, author_id) IN ${serviceAccounts.ownActorsSql(actor)}
          AND created_at >= now() - interval '10 minutes'
        RETURNING id
      `;
      if (!deleted) return fail(err.forbidden("Comments can only be deleted within 10 minutes"));
      await tx`
        INSERT INTO mail.conversation_comment_versions (
          comment_id, revision, body_markdown, editor_kind, editor_id, deleted
        ) VALUES (${params.commentId}::uuid, ${revision}, ${current.data.body_markdown}, ${actor.kind}, ${actor.id}::uuid, true)
      `;
      await tx`UPDATE mail.conversations SET updated_at = now() WHERE id = ${params.conversationId}::uuid`;
      const value = await loadComment({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        commentId: params.commentId,
        actor,
      });
      if (!value) return fail(err.internal("Deleted comment could not be loaded"));
      const activityId = await insertActivity({
        db: tx,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        context: params.context,
        action: "conversation.comment_deleted",
        targetType: "comment",
        targetId: params.commentId,
        metadata: { revision },
      });
      return ok({
        value,
        event: {
          mailboxId: params.mailboxId,
          conversationId: params.conversationId,
          reason: "comment",
          targetId: params.commentId,
          activityId,
        },
      });
    });
    return finishComment(params, result);
  } catch {
    return fail(err.internal("Failed to delete internal comment"));
  }
};

/** The assignees an activity snapshot names, including snapshots from before conversations had several. */
const activityAssigneeIds = (snapshot: unknown): string[] => {
  if (!snapshot || typeof snapshot !== "object") return [];
  const value = snapshot as { assigneeUserIds?: unknown; assigneeUserId?: unknown };
  if (Array.isArray(value.assigneeUserIds)) return value.assigneeUserIds.filter((id): id is string => typeof id === "string");
  return typeof value.assigneeUserId === "string" ? [value.assigneeUserId] : [];
};

export const listActivity = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId?: string | null;
  cursor?: string;
  limit?: number;
  /** Feed filters, applied before the page limit; the cursor stays valid across them. */
  kinds?: readonly MailActivityKind[];
  actorId?: string | null;
  /** Only events that concern the caller. */
  mine?: boolean;
}): Promise<Result<{ items: MailActivityEvent[]; nextCursor: string | null }>> => {
  const allowed = params.conversationId
    ? await requireMailboxAccess(params.context, params.mailboxId, "read")
    : await requireMailboxCollaborationPermission(params.context, params.mailboxId, "read");
  if (!allowed.ok) return allowed;
  if (params.conversationId && typeof allowed.data === "object") {
    const visible = await requireVisibleConversation(allowed.data, params.conversationId);
    if (!visible.ok) return visible;
  }
  const cursor = decodeActivityCursor(params.cursor);
  if (!cursor.ok) return cursor;
  const visibility = typeof allowed.data === "object" ? allowed.data : ({ scope: "mailbox", permission: "read" } as const);
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const rows = await sql<ActivityRow[]>`
    SELECT
      activity.id,
      activity.conversation_id,
      activity.actor_kind,
      activity.actor_id,
      COALESCE(
        NULLIF(actor_user.display_name, ''),
        actor_user.uid,
        actor_service.name,
        actor_workflow.name,
        CASE activity.actor_kind
          WHEN 'workflow' THEN 'Workflow'
          WHEN 'system' THEN 'System'
          WHEN 'user' THEN 'Former user'
          ELSE 'Former service account'
        END
      ) AS actor_display_name,
      actor_user.avatar_hash AS actor_avatar_hash,
      activity.action,
      activity.outcome,
      activity.target_type,
      activity.target_id,
      activity_reference.value AS conversation_reference_value,
      activity_mailbox.short_id AS mailbox_short_id,
      activity_conversation.subject AS conversation_subject,
      activity.metadata,
      activity.created_at
    FROM mail.activity_events activity
    JOIN mail.mailboxes activity_mailbox ON activity_mailbox.id = activity.mailbox_id
    LEFT JOIN mail.conversations activity_conversation
      ON activity_conversation.id = activity.conversation_id AND activity_conversation.mailbox_id = activity.mailbox_id
    LEFT JOIN mail.conversation_references activity_reference
      ON activity.target_type = 'conversation_reference'
      AND activity_reference.id = activity.target_id
      AND activity_reference.mailbox_id = activity.mailbox_id
    LEFT JOIN auth.users actor_user ON activity.actor_kind = 'user' AND actor_user.id = activity.actor_id
    LEFT JOIN auth.service_accounts actor_service
      ON activity.actor_kind = 'service_account' AND actor_service.id = activity.actor_id
    LEFT JOIN mail.workflow_source_names actor_workflow
      ON activity.actor_kind = 'workflow' AND actor_workflow.version_id = activity.actor_id
    WHERE activity.mailbox_id = ${params.mailboxId}::uuid
      AND (${params.conversationId ?? null}::uuid IS NULL OR activity.conversation_id = ${params.conversationId ?? null}::uuid)
      AND (${visibility.scope === "mailbox"} OR (
        activity.action NOT IN ('conversation.merged', 'conversation.message_reassigned', 'conversation.split', 'conversation.created_by_split')
        AND (activity.target_type IS DISTINCT FROM 'message' OR ${messageVisibleTo(visibility, sql`activity.target_id`)})
        AND (activity.target_type IS DISTINCT FROM 'comment' OR EXISTS (
          SELECT 1 FROM mail.conversation_comments comment
          WHERE comment.id = activity.target_id AND comment.conversation_id = activity.conversation_id
        ))
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each_text(activity.metadata) metadata
          WHERE metadata.key IN ('messageId', 'sourceMessageId', 'derivedFromMessageId', 'referencedMessageId', 'outboundMessageId')
            AND metadata.value IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM mail.message_contents referenced_message
              WHERE referenced_message.id::text = metadata.value
                AND ${messageVisibleTo(visibility, sql`referenced_message.id`)}
            )
        )
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(CASE
            WHEN jsonb_typeof(activity.metadata -> 'messageIds') = 'array' THEN activity.metadata -> 'messageIds'
            ELSE '[]'::jsonb END) referenced_id(value)
          WHERE NOT EXISTS (
            SELECT 1 FROM mail.message_contents referenced_message
            WHERE referenced_message.id::text = referenced_id.value
              AND ${messageVisibleTo(visibility, sql`referenced_message.id`)}
          )
        )
      ))
      AND ${activityFeedCondition({
        kinds: params.kinds,
        actorId: params.actorId,
        concerns: params.mine ? personalPrincipal(params.context) : null,
      })}
      AND (${cursor.data ?? null}::bigint IS NULL OR activity.id < ${cursor.data ?? null}::bigint)
    ORDER BY activity.id DESC
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const assigneeChanges = new Map(
    pageRows.flatMap((row) => {
      if (row.action !== "conversation.collaboration_updated") return [];
      const metadata = parseMetadata(row.metadata);
      const before = activityAssigneeIds(metadata.before);
      const after = activityAssigneeIds(metadata.after);
      return before.join() === after.join() ? [] : [[String(row.id), { before, after }] as const];
    }),
  );
  const viewer = {
    locale: params.context.locale,
    managedMailboxId: (typeof allowed.data === "object" ? allowed.data.permission : allowed.data) === "admin" ? params.mailboxId : null,
  };
  const people = await nameHistoryAssignees(
    [...assigneeChanges.values()].flatMap((change) => [...change.before, ...change.after]),
    viewer,
  );
  const resolvePeople = (ids: readonly string[]): MailActivityPerson[] => ids.flatMap((id) => people.get(id) ?? []);
  const actors = await nameHistoryAccounts(
    pageRows.map((row) => ({ kind: row.actor_kind, id: row.actor_id, displayName: row.actor_display_name })),
    viewer,
  );
  const items = await projectActivityItems(
    pageRows.map((row, index) => ({
      id: String(row.id),
      conversationId: row.conversation_id,
      actor: {
        kind: row.actor_kind,
        id: row.actor_id,
        displayName: actors[index]?.displayName ?? row.actor_display_name,
        avatarHash: row.actor_avatar_hash,
      },
      action: row.action,
      outcome: row.outcome,
      targetType: row.target_type,
      targetId:
        row.target_type === "conversation_reference"
          ? row.conversation_reference_value
          : row.target_type === "reference_configuration"
            ? row.mailbox_short_id
            : row.target_id,
      metadata: parseMetadata(row.metadata),
      createdAt: toIso(row.created_at),
      conversationSubject: row.conversation_id ? (row.conversation_subject ?? null) : null,
      assignees: (() => {
        const change = assigneeChanges.get(String(row.id));
        return change ? { before: resolvePeople(change.before), after: resolvePeople(change.after) } : null;
      })(),
    })),
  );
  const last = items.at(-1);
  return ok({
    items,
    nextCursor: hasMore && last ? encodeActivityCursor(last.id) : null,
  });
};
