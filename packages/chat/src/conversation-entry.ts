import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result, requirePermission, resolvePermissionSet } from "@k2b/cloud/server";
import {
  boundConversation,
  type ChatContext,
  type ConversationContext,
  conversationAccess,
  discoveryAllowed,
  discoveryGroupCondition,
  messages,
} from "./service/access";
import { readResource } from "./service/resource-access";

/** HTTP, SSR and capability admission. No conversation data is read before admission. */
export const resolveConversation = async (input: ChatContext & { conversationId: string }): Promise<Result<ConversationContext>> => {
  const bound = boundConversation(input.actor, input.locale);
  if (!bound.ok || (bound.data !== null && bound.data !== input.conversationId)) return fail(err.forbidden(messages(input).forbidden));
  const allow = await discoveryAllowed();
  const member = sql`SELECT ca.access_id FROM chat.conversation_access ca
    JOIN chat.conversations c ON c.id = ca.conversation_id
    WHERE c.short_id = ${input.conversationId} AND c.kind = 'chat' AND ca.role = 'member'`;
  const discovery = sql`SELECT ca.access_id FROM chat.conversation_access ca
    JOIN chat.conversations c ON c.id = ca.conversation_id JOIN auth.access a ON a.id = ca.access_id
    WHERE c.short_id = ${input.conversationId} AND c.kind = 'chat' AND ca.role = 'discoverable'
      AND ${discoveryGroupCondition(input.accessSubject)} AND (NOT a.authenticated_only OR ${allow})`;
  // Keep the raw discovery tier: joining a write audience with a read credential must be refused,
  // rather than silently creating a read membership. conversationAccess caps the effective tier.
  const permissions = await resolvePermissionSet(input, { member, discovery });
  const context = { ...input, permissions };
  const access = conversationAccess(context, "read");
  if (access.ok) return ok(context);
  if (requirePermission(permissions, "member", "read").ok || requirePermission(permissions, "discovery", "read").ok) return access;
  // Only binding facts may load on denial. System conversations derive rights from their owner.
  const [binding] = await sql<{ kind: "chat" | "system"; resource_type: string | null; resource_id: string | null }[]>`
    SELECT kind, resource_type, resource_id FROM chat.conversations WHERE short_id = ${input.conversationId}`;
  if (binding?.kind !== "system" || !binding.resource_type || !binding.resource_id) return access;
  const resource = await readResource(input, { type: binding.resource_type, id: binding.resource_id });
  const system = {
    ...input,
    permissions: await resolvePermissionSet(input, {
      member: { grants: member, atLeast: resource?.permission ?? "none" },
      discovery,
    }),
  };
  const admitted = conversationAccess(system, "read");
  return admitted.ok ? ok(system) : admitted;
};
