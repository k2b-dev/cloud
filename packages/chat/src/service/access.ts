import { sql } from "@k2b/cloud";
import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  buildAccessPrincipalCondition,
  err,
  fail,
  hasPermission,
  ok,
  type PermissionLevel,
  type PermissionSet,
  type RequestActor,
  type Result,
  requirePermission,
} from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { SQLQuery } from "bun";
import { app } from "../config";
import { chatMessages } from "../messages";
import type { ResourceDecision, ResourceRef } from "./resource-access";

export type ChatContext = {
  actor: RequestActor;
  accessSubject: AccessSubject;
  locale?: string;
  requestId?: string;
  caller?: CapabilityCaller;
  capabilityQuery?: CapabilityExecutionContext["query"];
  credentialPrincipal?: string;
  credentialScopes?: readonly string[];
  /** Exact decisions from this invocation’s fresh owner queries; never cached. */
  authorizedResources?: readonly { ref: ResourceRef; decision: ResourceDecision }[];
  via?: "assistant" | "mcp" | null;
};
export type ConversationRow = {
  kind: "chat" | "system";
  resource_type: string | null;
  resource_id: string | null;
  id: string;
  short_id: string;
  name: string | null;
  icon: string | null;
  purpose: string | null;
  member_count: number;
  seq_head: bigint | string;
  rev: bigint | string;
  changed_rev: bigint | string;
  created_at: Date;
  last_activity_at: Date;
};
export type AuthorizedConversation = ConversationRow & { permission: Exclude<PermissionLevel, "none"> };
export type ConversationContext = ChatContext & {
  conversationId: string;
  kind: ConversationRow["kind"];
  permissions: PermissionSet<"member" | "discovery" | "provider">;
};
export const messages = (context: Pick<ChatContext, "locale">) => chatMessages.resolve(context.locale ? [context.locale] : []).t;
export const requireWriteScope = (input: ChatContext) => {
  const scopes = input.credentialScopes ?? (input.actor.kind === "service_account" ? input.actor.scopes : undefined);
  return !scopes || scopes.some((scope) => scope === "write" || scope === "admin")
    ? ok(true)
    : fail(err.forbidden(messages(input).forbidden));
};
export const actingPrincipal = (actor: RequestActor) =>
  actor.kind === "user" ? { type: "user" as const, id: actor.user.id } : { type: "service_account" as const, id: actor.serviceAccount.id };
export const subjectPrincipal = (subject: AccessSubject) =>
  subject.type === "user"
    ? { type: "user" as const, id: subject.userId }
    : { type: "service_account" as const, id: subject.serviceAccountId };
export const auditActor = (actor: RequestActor) =>
  actor.kind === "user"
    ? { userId: actor.user.id, uid: actor.user.uid, provider: actor.user.provider, roles: actor.user.roles }
    : { uid: actor.serviceAccount.id, provider: "service_account" };

export const permissionFromRank = (rank: number): PermissionLevel =>
  rank >= 3 ? "admin" : rank >= 2 ? "write" : rank >= 1 ? "read" : "none";
export const capPermission = (granted: PermissionLevel, actor: RequestActor): PermissionLevel => {
  if (actor.kind !== "service_account" || actor.delegatedUser !== null) return granted;
  const scopes = actor.scopes;
  const cap = scopes.includes("admin") ? "admin" : scopes.includes("write") ? "write" : scopes.includes("read") ? "read" : "none";
  return hasPermission(granted, cap) ? cap : granted;
};
export const boundConversation = (actor: RequestActor, locale?: string): Result<string | null> => {
  if (actor.kind !== "service_account" || actor.delegatedUser !== null || actor.serviceAccount.kind !== "resource_bound") return ok(null);
  const account = actor.serviceAccount;
  return account.appId === "chat" && account.resourceType === "conversation" && account.resourceId
    ? ok(account.resourceId)
    : fail(err.forbidden(messages({ locale }).forbidden));
};
export const personalChannelKey = (subject: AccessSubject) =>
  subject.type === "user" ? `p:${subject.userId}` : `p:service_account:${subject.serviceAccountId}`;
// A cache miss must never borrow a second pool connection while this caller owns a transaction.
export const discoveryAllowed = (db: typeof sql = sql) =>
  app.settings.get("chat.discoverable_authenticated", db === sql ? undefined : { cacheMissDb: db });
export const principalCondition = (subject: AccessSubject, db: typeof sql = sql) =>
  buildAccessPrincipalCondition({
    subject,
    columns: {
      userId: db`a.user_id`,
      groupId: db`a.group_id`,
      serviceAccountId: db`a.service_account_id`,
      authenticatedOnly: db`a.authenticated_only`,
    },
  });

/** Shared binding and scope rules for HTTP reads and live delivery. */
export const conversationPermission = (conversationId: string, granted: PermissionLevel, actor: RequestActor): PermissionLevel => {
  const bound = boundConversation(actor);
  return !bound.ok || (bound.data !== null && bound.data !== conversationId) ? "none" : capPermission(granted, actor);
};

/** The member-only sidebar filter, shared by list reads and the live collection. */
export const readableMemberCondition = (subject: AccessSubject, bound: string | null, db: typeof sql = sql) => db`
  c.kind = 'chat' AND ca.role = 'member' AND ${principalCondition(subject, db)} AND a.permission IN ('read', 'write', 'admin')
  AND ${bound ? db`c.short_id = ${bound}` : db`true`}
`;

export const discoveryGroupCondition = (subject: AccessSubject, db: typeof sql = sql) =>
  subject.type === "user"
    ? db`(a.group_id IS NULL OR EXISTS(SELECT 1 FROM auth.users u WHERE u.id = ${subject.userId}::uuid AND u.profile <> 'guest'))`
    : db`a.group_id IS NULL`;

/** Collection filtering, including creation-intent reuse; never one resolver per row. */
export const readableConversationsQuery = (
  db: typeof sql,
  input: ChatContext & { conversationIds: readonly string[] },
  allowAuthenticated: boolean,
) => {
  const bound = boundConversation(input.actor);
  const ceiling = capPermission("admin", input.actor);
  return db<AuthorizedConversation[]>`
    SELECT c.*, LEAST(grants.permission, ${ceiling}::auth.permission_level) AS permission
    FROM chat.conversations c
    CROSS JOIN LATERAL (SELECT COALESCE((
      SELECT MAX(CASE WHEN ca.role = 'discoverable' THEN 'read'::auth.permission_level ELSE a.permission END)
      FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
      WHERE ca.conversation_id = c.id AND ${principalCondition(input.accessSubject, db)}
        AND a.permission IN ('read', 'write', 'admin')
        AND (ca.role = 'member' OR (${discoveryGroupCondition(input.accessSubject, db)} AND (NOT a.authenticated_only OR ${allowAuthenticated})))
    ), 'none'::auth.permission_level) AS permission) grants
    WHERE c.short_id = ANY(${toPgTextArray([...input.conversationIds])}::text[]) AND c.kind = 'chat'
      AND ${bound.ok && ceiling !== "none"} AND ${bound.ok && bound.data !== null ? db`c.short_id = ${bound.data}` : db`true`}
      AND grants.permission <> 'none'
  `;
};

/** Read the entry's snapshot without consulting grants or the owner again. */
export const conversationAccess = (input: ConversationContext, required: PermissionLevel): Result<Exclude<PermissionLevel, "none">> => {
  const member = requirePermission(input.permissions, "member", "read");
  const discovery = requirePermission(input.permissions, "discovery", "read");
  const provider = requirePermission(input.permissions, "provider", "read");
  const granted =
    input.kind === "system" ? (provider.ok ? provider.data : "none") : member.ok ? member.data : discovery.ok ? "read" : "none";
  const permission = conversationPermission(input.conversationId, granted, input.actor);
  if (permission === "none") return fail({ code: "NOT_FOUND", message: messages(input).notFound, status: 404 });
  return hasPermission(permission, required) ? ok(permission) : fail(err.forbidden(messages(input).forbidden));
};

/** Load domain state only after the required snapshot admits the caller. */
export const readConversation = async (
  input: ConversationContext & { required: PermissionLevel },
  db: typeof sql = sql,
): Promise<Result<AuthorizedConversation>> => {
  const access = conversationAccess(input, input.required);
  if (!access.ok) return access;
  const [row] = await db<ConversationRow[]>`SELECT * FROM chat.conversations WHERE short_id = ${input.conversationId}`;
  return row ? ok({ ...row, permission: access.data }) : fail({ code: "NOT_FOUND", message: messages(input).notFound, status: 404 });
};

export const memberUsers = (conversationId: string | SQLQuery, db: typeof sql = sql) => db`
  WITH RECURSIVE member_groups(id, provider) AS (
    SELECT g.id, g.provider FROM chat.conversation_access ca
    JOIN auth.access a ON a.id = ca.access_id JOIN auth.groups g ON g.id = a.group_id
    WHERE ca.conversation_id = ${conversationId}::uuid AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin')
    UNION
    SELECT child.id, child.provider FROM member_groups parent
    JOIN auth.group_groups_v2 gg ON gg.parent_group_id = parent.id
    JOIN auth.groups child ON child.id = gg.child_group_id AND child.provider = parent.provider
  )
  SELECT u.id FROM auth.users u WHERE u.id IN (
    SELECT a.user_id FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
    WHERE ca.conversation_id = ${conversationId}::uuid AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin')
    UNION
    SELECT ug.user_id FROM member_groups g JOIN auth.user_groups_v2 ug ON ug.group_id = g.id
  )
`;
export const groupUsers = (groupId: string | SQLQuery, db: typeof sql = sql) => db`
  WITH RECURSIVE member_groups(id, provider) AS (
    SELECT id, provider FROM auth.groups WHERE id = ${groupId}::uuid
    UNION
    SELECT child.id, child.provider FROM member_groups parent
    JOIN auth.group_groups_v2 gg ON gg.parent_group_id = parent.id
    JOIN auth.groups child ON child.id = gg.child_group_id AND child.provider = parent.provider
  )
  SELECT DISTINCT ug.user_id AS id FROM member_groups g
  JOIN auth.user_groups_v2 ug ON ug.group_id = g.id JOIN auth.users u ON u.id = ug.user_id
`;

/** People with a direct member entry in a chat the subject belongs to; groups are never expanded for this list. */
export const coMemberIds = (subject: AccessSubject, db: typeof sql = sql) => db`
  SELECT person_a.user_id FROM chat.conversations c
  JOIN chat.conversation_access ca ON ca.conversation_id = c.id JOIN auth.access a ON a.id = ca.access_id
  JOIN chat.conversation_access person_ca ON person_ca.conversation_id = c.id AND person_ca.role = 'member'
  JOIN auth.access person_a ON person_a.id = person_ca.access_id
  WHERE ${readableMemberCondition(subject, null, db)}
    AND person_a.user_id IS NOT NULL AND person_a.permission IN ('read', 'write', 'admin')
`;

export const repairMemberCount = async (conversationId: string, db: typeof sql) => {
  const [row] = await db<{ member_count: number }[]>`
    UPDATE chat.conversations SET member_count = (SELECT COUNT(*)::int FROM (${memberUsers(conversationId, db)}) members)
      + (SELECT COUNT(DISTINCT a.service_account_id)::int FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
        JOIN auth.service_accounts sa ON sa.id = a.service_account_id WHERE ca.conversation_id = ${conversationId}::uuid AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin'))
    WHERE id = ${conversationId}::uuid RETURNING member_count
  `;
  if (!row) throw new Error("Chat member count has no conversation");
  return row.member_count;
};
