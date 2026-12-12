import { sql } from "@k2b/cloud";
import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  type Authorized,
  authorizedId,
  buildAccessPrincipalCondition,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  err,
  fail,
  getEffectivePermissions,
  hasPermission,
  ok,
  type PermissionContext,
  type PermissionLevel,
  type RequestActor,
  type RequestAuthority,
  type Result,
} from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { SQLQuery } from "bun";
import { app } from "../config";
import { chatMessages } from "../messages";
import { type ResourceDecision, type ResourceRef, readResource } from "./resource-access";

export type ChatContext = {
  actor: RequestActor;
  authority?: RequestAuthority;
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
  permissions: PermissionContext<ChatContext>;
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

type ConversationFacts = {
  member: PermissionLevel;
  discovery: PermissionLevel;
  provider?: PermissionLevel;
  resourceType?: string;
  resourceId?: string;
};
const transactionFacts = Symbol("transactionFacts");
type ConversationEntry = ChatContext & { [transactionFacts]?: { id: string; grants: ConversationFacts } };
const facts = defineFactLoader<string, ConversationFacts, ConversationEntry>({
  name: "chat.conversation.facts",
  async load(scope, ids, db, entry) {
    const bound = boundConversation(scope.actor);
    const open = ids.filter((id) => bound.ok && (!bound.data || bound.data === id));
    const result = new Map<string, ConversationFacts>();
    if (!open.length) return result;
    const current = entry[transactionFacts];
    if (current) {
      if (open.includes(current.id)) result.set(current.id, current.grants);
      return result;
    }
    const allow = await discoveryAllowed(db);
    const subject = scope.accessSubject;
    const grants = (targets: readonly string[], kind: ConversationRow["kind"]) =>
      getEffectivePermissions(
        {
          resources: targets.flatMap((id) => [
            {
              subject,
              accessIds: db`SELECT ca.access_id FROM chat.conversation_access ca JOIN chat.conversations c ON c.id = ca.conversation_id
          WHERE c.short_id = ${id} AND c.kind = ${kind} AND ca.role = 'member'`,
            },
            {
              subject,
              accessIds: db`SELECT ca.access_id FROM chat.conversation_access ca
          JOIN chat.conversations c ON c.id = ca.conversation_id JOIN auth.access a ON a.id = ca.access_id
          WHERE c.short_id = ${id} AND c.kind = ${kind} AND ca.role = 'discoverable'
          AND ${discoveryGroupCondition(subject, db)} AND (NOT a.authenticated_only OR ${allow})`,
            },
          ]),
        },
        db,
      );
    const levels = await grants(open, "chat");
    const unresolved = open.filter((id, index) => {
      const member = levels[index * 2] ?? "none";
      const discovery = levels[index * 2 + 1] ?? "none";
      if (member === "none" && discovery === "none") return true;
      result.set(id, { member, discovery });
      return false;
    });
    if (!unresolved.length) return result;
    // Only the binding may be read before the provider admits a system conversation.
    const systems = await db<{ short_id: string; resource_type: string; resource_id: string }[]>`
      SELECT short_id, resource_type, resource_id FROM chat.conversations
      WHERE short_id = ANY(${toPgTextArray(unresolved)}::text[]) AND kind = 'system'
      AND resource_type IS NOT NULL AND resource_id IS NOT NULL`;
    if (!systems.length) return result;
    const owners = new Map<string, PermissionLevel>();
    for (const row of systems) {
      const owner = await readResource(entry, { type: row.resource_type, id: row.resource_id });
      owners.set(row.short_id, owner?.permission ?? "none");
    }
    const local = await grants(
      systems.map((row) => row.short_id),
      "system",
    );
    for (const [index, row] of systems.entries()) {
      result.set(row.short_id, {
        member: local[index * 2] ?? "none",
        discovery: local[index * 2 + 1] ?? "none",
        provider: owners.get(row.short_id) ?? "none",
        resourceType: row.resource_type,
        resourceId: row.resource_id,
      });
    }
    return result;
  },
});
const conversation = defineRule({
  name: "chat.conversation",
  loader: facts,
  decide: ({ provider, member, discovery }) => provider ?? (member !== "none" ? member : discovery !== "none" ? "read" : "none"),
});
const membership = defineRule({ name: "chat.conversation.member", loader: facts, decide: (f) => f.member });
const discovery = defineRule({ name: "chat.conversation.discovery", loader: facts, decide: (f) => f.discovery });
export const isMember = async (input: ConversationContext) =>
  (await input.permissions.require(membership, input.conversationId, "read")).ok;
export const mayDiscover = async (input: ConversationContext) =>
  (await input.permissions.require(discovery, input.conversationId, "read")).ok;
export const joinPermission = async (input: ConversationContext) => {
  // A read credential cannot silently downgrade a write audience to a read membership.
  const { conversationId, permissions } = input;
  const raw = await permissions.facts(facts, conversationId);
  const minimum = raw?.discovery === "read" ? "read" : "write";
  const allowed = await permissions.require(discovery, conversationId, minimum, err.forbidden(messages(input).forbidden));
  return allowed.ok ? ok<"read" | "write">(minimum) : allowed;
};
export const conversationPermissions = (entry: ConversationEntry, db: typeof sql = sql) => {
  const authority = entry.authority ?? entry.caller?.authority;
  if (!authority) throw new Error("Chat permission authority is missing");
  return createPermissionContext(authority, { db, entry, signal: entry.caller?.signal });
};

type Minimum = Exclude<PermissionLevel, "none">;
// Read current grants with the row after the mutation's locks. This is a new
// statement snapshot even when the lock waited for a concurrent revocation.
const currentConversation = async <L extends Minimum>(
  db: typeof sql,
  input: ChatContext,
  original: ConversationFacts | undefined,
  id: string,
  required: L,
) => {
  const allow = await discoveryAllowed(db);
  const [row] = await db<(ConversationRow & Pick<ConversationFacts, "member" | "discovery">)[]>`
    SELECT c.*, grants.member, grants.discovery FROM chat.conversations c
    CROSS JOIN LATERAL (
      SELECT COALESCE(max(a.permission) FILTER (WHERE ca.role='member'), 'none') AS member,
        COALESCE(max(a.permission) FILTER (WHERE ca.role='discoverable'
          AND ${discoveryGroupCondition(input.accessSubject, db)} AND (NOT a.authenticated_only OR ${allow})), 'none') AS discovery
      FROM chat.conversation_access ca JOIN auth.access a ON a.id=ca.access_id
      WHERE ca.conversation_id=c.id AND ${principalCondition(input.accessSubject, db)}
    ) grants WHERE c.short_id=${id}`;
  if (
    !row ||
    (row.kind === "system" &&
      (!original?.provider || original.resourceType !== row.resource_type || original.resourceId !== row.resource_id)) ||
    (row.kind === "chat" && original?.provider !== undefined)
  )
    return fail({ code: "NOT_FOUND", status: 404, message: messages(input).notFound });
  // Keep the entry's owner decision only for the same binding. No remote calls under a row lock.
  const { member, discovery, ...record } = row;
  const permissions = conversationPermissions(
    { ...input, [transactionFacts]: { id, grants: { member, discovery, provider: original?.provider } } },
    db,
  );
  const allowed = await permissions.require(conversation, id, required, err.forbidden(messages(input).forbidden));
  if (!allowed.ok)
    return (await permissions.level(conversation, id)) === "none"
      ? fail({ code: "NOT_FOUND", status: 404, message: messages(input).notFound })
      : allowed;
  const short_id = authorizedId(allowed.data, conversation, required);
  const permission = await permissions.level(conversation, short_id);
  if (permission === "none") return fail(err.forbidden(messages(input).forbidden));
  return ok<AuthorizedConversation & Pick<ConversationContext, "permissions">>({ ...record, short_id, permission, permissions });
};
const admittedConversation = <L extends Minimum>(
  input: ChatContext,
  original: ConversationFacts | undefined,
  target: Authorized<typeof conversation, L>,
  required: L,
  permission: Minimum,
  notFound: string,
) => {
  const id = authorizedId(target, conversation, required);
  return {
    id,
    permission,
    context: input,
    current: (db: typeof sql) => currentConversation(db, input, original, id, required),
    async read(db: typeof sql): Promise<Result<AuthorizedConversation>> {
      const [row] = await db<ConversationRow[]>`SELECT * FROM chat.conversations WHERE short_id = ${id}`;
      return row ? ok({ ...row, permission }) : fail({ code: "NOT_FOUND", message: notFound, status: 404 });
    },
  };
};
export type AdmittedConversation = ReturnType<typeof admittedConversation>;
export const conversationAccess = async <L extends Minimum>(input: ConversationContext, required: L) => {
  const t = messages(input);
  const { permissions, conversationId, ...context } = input;
  const allowed = await permissions.require(conversation, conversationId, required, err.forbidden(t.forbidden));
  const permission = await permissions.level(conversation, conversationId);
  if (permission === "none") return fail({ code: "NOT_FOUND", message: t.notFound, status: 404 });
  if (!allowed.ok) return allowed;
  const original = await permissions.facts(facts, authorizedId(allowed.data, conversation, required));
  return ok(admittedConversation(context, original, allowed.data, required, permission, t.notFound));
};
export const readConversation = async (input: ConversationContext & { required: Minimum }, db: typeof sql = sql) => {
  const access = await conversationAccess(
    db === sql ? input : { ...input, permissions: conversationPermissions(input, db) },
    input.required,
  );
  return access.ok ? access.data.read(db) : access;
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
