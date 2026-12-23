import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import { isCurrentActorActive, messageVisibleTo, readableMailboxGrants } from "./access";
import { capByCredentialScopes, isResourceBoundToMailbox, type MailRequestContext } from "./auth";

export type MessageActionState = {
  messageId: string;
  mailboxId: string;
  mailboxShortId: string;
  subject: string;
  conversationId: string | null;
  conversationShortId: string | null;
  senderIdentityId: string | null;
  sourceFolderId: string | null;
  sourceFolderInternalId: string | null;
  /** A new reply, or the conversation's open one that a person can still write on. */
  canReply: boolean;
  /** A new forward, or the open one of exactly this message. */
  canForward: boolean;
  canArchive: boolean;
};

/** Current write access and composition/placement facts, in one statement for the whole result page. */
export const listMessageActionStates = async (
  context: MailRequestContext,
  messageIds: readonly string[],
): Promise<MessageActionState[]> => {
  if (!messageIds.length || capByCredentialScopes(context, "write") !== "write" || !(await isCurrentActorActive(context))) return [];
  const assigned =
    context.accessSubject.type === "service_account"
      ? { scope: "assigned" as const, permission: "write" as const, serviceAccountId: context.accessSubject.serviceAccountId }
      : { scope: "assigned" as const, permission: "write" as const, userId: context.accessSubject.userId };
  const rows = await sql<MessageActionState[]>`
    SELECT message.id AS "messageId", message.mailbox_id AS "mailboxId", mailbox.short_id AS "mailboxShortId",
      message.subject, conversation.id AS "conversationId", conversation.short_id AS "conversationShortId",
      sender.short_id AS "senderIdentityId", source.short_id AS "sourceFolderId", source.id AS "sourceFolderInternalId",
      conversation.id IS NOT NULL AND sender.short_id IS NOT NULL
        AND (open_draft.state IS NULL OR (open_draft.state = 'draft' AND open_draft.intent IN ('reply', 'reply_all'))) AS "canReply",
      conversation.id IS NOT NULL AND sender.short_id IS NOT NULL
        AND (open_draft.state IS NULL OR (open_draft.state = 'draft' AND open_draft.intent = 'forward'
          AND open_draft.source_message_id = message.id)) AS "canForward",
      EXISTS (SELECT 1 FROM mail.binding_folder_refs folder_ref
        JOIN mail.provider_bindings binding ON binding.id = folder_ref.binding_id AND binding.state IN ('active', 'degraded')
        WHERE folder_ref.folder_id = source.id AND folder_ref.missing_since IS NULL
          AND folder_ref.effective_rights @> ARRAY['read', 'move']::text[]
      ) AS "canArchive"
    FROM mail.message_contents message
    JOIN mail.mailboxes mailbox ON mailbox.id = message.mailbox_id AND mailbox.deleted_at IS NULL
    JOIN (${readableMailboxGrants(context)}) grants ON grants.mailbox_id = message.mailbox_id AND grants.permission_rank >= 2
    LEFT JOIN LATERAL (
      SELECT min(link.conversation_id::text)::uuid AS id FROM mail.conversation_messages link
      JOIN mail.conversations current_conversation ON current_conversation.id = link.conversation_id
        AND current_conversation.mailbox_id = message.mailbox_id
      WHERE link.message_id = message.id HAVING count(*) = 1
    ) membership ON true
    LEFT JOIN mail.conversations conversation ON conversation.id = membership.id
    -- A conversation holds at most one of these (drafts_one_open_reply_idx).
    LEFT JOIN mail.drafts open_draft ON open_draft.conversation_id = conversation.id
      AND open_draft.origin = 'user' AND open_draft.intent <> 'new' AND open_draft.state IN ('draft', 'scheduled', 'sending')
    -- As the composer: the address the mail went to answers it, then the one that sent it, then the default.
    LEFT JOIN LATERAL (
      SELECT identity.short_id FROM mail.sender_identities identity
      LEFT JOIN LATERAL (
        SELECT min(CASE WHEN address.role = 'from' THEN 1 ELSE 0 END) AS rank FROM mail.message_addresses address
        WHERE address.message_id = message.id AND address.role IN ('to', 'cc', 'from')
          AND address.normalized_email IN (lower(identity.from_address), lower(identity.reply_to))
      ) used ON true
      WHERE identity.mailbox_id = message.mailbox_id AND identity.status = 'verified'
      ORDER BY used.rank NULLS LAST, identity.is_default DESC, lower(identity.label), identity.id LIMIT 1
    ) sender ON true
    -- "All mail" holds every message beside its folder, so it never makes the folder ambiguous.
    LEFT JOIN LATERAL (
      SELECT min(placement.folder_id::text)::uuid AS id FROM mail.message_placements placement
      JOIN mail.folders folder ON folder.id = placement.folder_id AND folder.role <> 'all'
      WHERE placement.message_id = message.id AND placement.deleted_at IS NULL
      HAVING count(DISTINCT placement.folder_id) = 1
    ) placement ON true
    LEFT JOIN mail.folders source ON source.id = placement.id AND source.discovery_state = 'active' AND source.selectable
    WHERE message.id = ANY(${toPgUuidArray([...new Set(messageIds)])}::uuid[])
      AND (grants.scope = 'mailbox' OR ${messageVisibleTo(assigned, sql`message.id`)})
  `;
  return rows.filter((row) => isResourceBoundToMailbox(context, row.mailboxId));
};
