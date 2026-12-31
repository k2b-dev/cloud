import { ownAccountOfPersonSql } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { sql } from "bun";
import type { z } from "zod";
import { type ChatContext, type ConversationRow, personalChannelKey } from "./access";
import type { ChatLiveEventSchema, MessageSchema } from "./contracts";
import { chatLive } from "./live";

type Update = { key: string; data: z.infer<typeof ChatLiveEventSchema>; access?: true };

/**
 * Everyone whose access a change reaches. A person's own accounts in the chat count only while that person manages it, so
 * they pause and come back together with the person.
 */
export const withOwnAccounts = async (db: typeof sql, conversationId: string, affected: readonly string[]): Promise<readonly string[]> => {
  const people = affected.filter((id) => !id.startsWith("service_account:"));
  if (!people.length) return affected;
  const accounts = await db<{ id: string }[]>`SELECT DISTINCT sa.id FROM chat.conversation_access ca
    JOIN auth.access a ON a.id = ca.access_id JOIN auth.service_accounts sa ON sa.id = a.service_account_id
    WHERE ca.conversation_id = ${conversationId}::uuid AND ca.role = 'member'
      AND ${ownAccountOfPersonSql()} AND sa.owned_by_user_id = ANY(${toPgUuidArray(people)}::uuid[])`;
  return [...new Set([...affected, ...accounts.map((account) => `service_account:${account.id}`)])];
};

/** Message and sidebar updates precede each affected person's membership hint. */
export const chatLiveUpdates = (
  conversationId: string,
  message: Omit<z.infer<typeof MessageSchema>, "reactions">,
  preview: string | null,
  affected: readonly string[],
): Update[] => {
  const access =
    affected.length > 0 ||
    message.system?.code === "groups_added" ||
    message.system?.code === "group_removed" ||
    message.system?.code === "discovery_changed";
  return [
    { key: `c:${conversationId}`, data: { type: "message", message }, ...(access ? { access: true } : {}) },
    {
      key: `l:${conversationId}`,
      data: {
        type: "summary",
        thread: message.thread,
        conversationId,
        id: message.id,
        seq: message.seq,
        rev: message.rev,
        kind: message.kind,
        author: message.author,
        createdAt: message.createdAt,
        preview,
        ...(message.attachments.length ? { attachments: message.attachments } : {}),
        mention: false,
      },
      ...(access ? { access: true } : {}),
    },
    ...affected.map((id): Update => ({ key: `p:${id}`, data: { type: "membership", conversationId } })),
  ];
};

/** Membership changes in channels update metadata and access without filling the timeline. */
export const publishMembership = async (db: typeof sql, conversation: ConversationRow, affected: readonly string[]) => {
  const [head] = await db<{ id: string }[]>`UPDATE chat.conversations
    SET rev = rev + 1, changed_rev = rev + 1, updated_at = now() WHERE id = ${conversation.id}::uuid RETURNING id`;
  if (!head) throw new Error("Chat membership has no conversation");
  const data = { type: "membership" as const, conversationId: conversation.short_id };
  for (const key of [`c:${conversation.short_id}`, `l:${conversation.short_id}`]) await chatLive.publish(db, { key, data, access: true });
  for (const id of await withOwnAccounts(db, conversation.id, affected))
    await chatLive.publish(db, { key: `p:${id}`, data: { type: "membership", conversationId: conversation.short_id } });
};

/** Personal settings carry no container or item metadata; receivers refetch under their own authority. */
export const publishNotificationPreferences = (db: typeof sql, context: Pick<ChatContext, "accessSubject">) =>
  chatLive.publish(db, { key: personalChannelKey(context.accessSubject), data: { type: "notifications" } });
