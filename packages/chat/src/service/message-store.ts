import type { CloudResourceRef } from "@k2b/cloud/contracts";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { crypto } from "@k2b/stdlib";
import type { sql } from "bun";
import type { z } from "zod";
import { publishMessagePosted } from "../app-events";
import { messagePreview, renderSystemMessage } from "../system-messages";
import { type ChatContext, type ConversationRow, messages, subjectPrincipal } from "./access";
import { messageAttachments } from "./attachment-store";
import { type Mention, type MessageQuote, type MessageSchema, type SystemMessage, SystemMessageSchema } from "./contracts";
import { deletedPeople } from "./former-accounts";
import { chatLive } from "./live";
import { chatLiveUpdates, publishNotificationPreferences } from "./live-updates";
import { mentionViews, publishForYou, storeMentions } from "./mention-store";
import { extractMessageLinks } from "./message-links";
import { reactionGroups } from "./reaction-store";

export type MessageRow = {
  short_id: string;
  seq: bigint | string;
  rev: bigint | string;
  kind: "text" | "system";
  author_type: "user" | "service_account";
  author_id: string;
  author_name: string;
  body_md: string | null;
  client_id?: string | null;
  client_input_hash?: string | null;
  refs: CloudResourceRef[];
  links: string[];
  system_code: string | null;
  system_params: unknown;
  created_at: Date;
  content_rev?: bigint | string;
  edited_at?: Date | null;
  deleted_at?: Date | null;
  via?: "assistant" | "mcp" | null;
  thread_id: string | null;
  reply_to_seq: bigint | string | null;
  quotes?: MessageQuote[];
};
export const projectMessage = (
  row: MessageRow,
  conversationId: string,
  thread: string | null = null,
  replyTo: z.infer<typeof MessageSchema>["replyTo"] = null,
): z.infer<typeof MessageSchema> => ({
  reactions: [],
  attachments: [],
  mentions: [],
  thread,
  replyTo,
  id: row.short_id,
  conversationId,
  seq: Number(row.seq),
  rev: Number(row.rev),
  contentRevision: Number(row.content_rev ?? 0),
  kind: row.kind,
  author: { type: row.author_type, id: row.author_id, name: row.author_name },
  body: row.deleted_at ? null : row.body_md,
  refs: row.refs,
  quotes: row.deleted_at ? [] : (row.quotes ?? []).map((quote) => ("deleted" in quote ? quote : { ...quote, author: { ...quote.author } })),
  system: row.kind === "system" ? SystemMessageSchema.parse({ code: row.system_code, params: row.system_params }) : null,
  createdAt: row.created_at.toISOString(),
  editedAt: row.edited_at?.toISOString() ?? null,
  deletedAt: row.deleted_at?.toISOString() ?? null,
  via: row.via ?? null,
  clientId: row.client_id ?? null,
});
const systemPeople = (system: SystemMessage | null) => {
  if (!system) return [];
  switch (system.code) {
    case "members_added":
      return system.params.members;
    case "member_removed":
    case "permission_changed":
    case "manager_assigned":
      return [system.params.member];
    case "member_left":
      return system.params.successor ? [system.params.successor] : [];
    default:
      return [];
  }
};
export const messageViews = async (
  db: typeof sql,
  rows: MessageRow[],
  conversationId: string,
  subject: ChatContext["accessSubject"],
  locale?: string,
) => {
  const mentions = await mentionViews(
    db,
    rows.map((row) => row.short_id),
    locale,
  );
  const reactions = await reactionGroups(
    db,
    rows.map((row) => row.short_id),
    subject,
    locale,
  );
  const threadIds = [...new Set(rows.flatMap((row) => (row.thread_id ? [row.thread_id] : [])))];
  const threadRows = threadIds.length
    ? await db<{ id: string; short_id: string }[]>`
    SELECT id, short_id FROM chat.threads WHERE id = ANY(${toPgUuidArray(threadIds)}::uuid[])`
    : [];
  const threads = new Map(threadRows.map((row) => [row.id, row.short_id]));
  const replySeqs = [...new Set(rows.flatMap((row) => (row.reply_to_seq == null ? [] : [String(row.reply_to_seq)])))];
  const originals = replySeqs.length
    ? await db<MessageRow[]>`SELECT m.* FROM chat.messages m
    JOIN chat.conversations c ON c.id = m.conversation_id WHERE c.short_id = ${conversationId}
      AND m.seq = ANY(${toPgTextArray(replySeqs)}::bigint[])`
    : [];
  const replies = new Map(originals.map((row) => [String(row.seq), projectMessage(row, conversationId)]));
  const projected = rows.map((row) => projectMessage(row, conversationId, row.thread_id ? threads.get(row.thread_id)! : null));
  const all = [...projected, ...replies.values()];
  const attachments = await messageAttachments(
    db,
    all.map((message) => message.id),
    conversationId,
  );
  for (const message of all) message.attachments = attachments.get(message.id) ?? [];
  const absent = await Promise.all(
    (["user", "service_account"] as const).map((type) =>
      deletedPeople(
        db,
        all.flatMap((message) => [
          ...(message.author.type === type ? [message.author.id] : []),
          ...(message.quotes ?? []).flatMap((quote) => ("author" in quote && quote.author.type === type ? [quote.author.id] : [])),
          ...systemPeople(message.system)
            .filter((person) => (person.type ?? "user") === type)
            .map((person) => person.id),
        ]),
        type,
      ),
    ),
  );
  const deleted = new Set(absent.flatMap((ids) => [...ids]));
  const former = messages({ locale }).formerAccount;
  for (const message of all) {
    if (deleted.has(message.author.id)) message.author.name = former;
    for (const quote of message.quotes ?? []) if ("author" in quote && deleted.has(quote.author.id)) quote.author.name = former;
    for (const person of systemPeople(message.system)) if (deleted.has(person.id)) person.name = former;
  }
  return projected.map((message, index) => {
    message.mentions = mentions.get(message.id) ?? [];
    message.reactions = (reactions.get(message.id) ?? []).map(({ emoji, count, own }) => ({ emoji, count, own }));
    const seq = rows[index]!.reply_to_seq;
    const original = replies.get(String(seq));
    message.replyTo =
      seq == null
        ? null
        : original && !original.deletedAt
          ? {
              id: original.id,
              author: original.author,
              attachments: original.attachments,
              preview: messagePreview(
                original.system ? renderSystemMessage(original.system, original.author.name, locale) : original.body!,
                original.attachments,
                locale,
              ),
            }
          : { deleted: true };
    return { ...message, systemText: message.system ? renderSystemMessage(message.system, message.author.name, locale) : null };
  });
};
export const personSnapshots = async (db: typeof sql, ids: string[], type: "user" | "service_account" = "user") => {
  const rows =
    type === "service_account"
      ? await db<
          { id: string; name: string; type: "service_account" }[]
        >`SELECT id, name, 'service_account' AS type FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`
      : await db<{ id: string; name: string; type?: "service_account" }[]>`SELECT id, COALESCE(NULLIF(display_name, ''), uid) AS name
    FROM auth.users WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
  return ids.map((id) => {
    const row = rows.find((row) => row.id === id);
    if (!row) throw new Error("Chat message names a missing person");
    return row;
  });
};

type NewMessage =
  | {
      kind: "text";
      mentions?: Mention[];
      clientId: string;
      replayHash?: string;
      body: string;
      refs?: CloudResourceRef[];
      attachments?: string[];
      threadId?: string;
      replyToSeq?: string | bigint;
      quotes?: MessageQuote[];
    }
  | { kind: "system"; system: SystemMessage; threadId?: string };
// The caller holds the conversation lock until commit, so numbers cannot become visible out of order.
export const appendMessage = async (
  db: typeof sql,
  conversation: ConversationRow,
  context: Pick<ChatContext, "accessSubject" | "via" | "requestId">,
  message: NewMessage,
  affected: readonly string[] = [],
) => {
  const author = subjectPrincipal(context.accessSubject);
  const [snapshot] = await personSnapshots(db, [author.id], author.type);
  if (!snapshot) throw new Error("Chat message has no author");
  const [head] = await db<{ seq_head: bigint | string; rev: bigint | string }[]>`UPDATE chat.conversations
    SET seq_head = seq_head + 1, rev = rev + 1, changed_rev = rev + 1,
      last_activity_at = ${message.kind === "text" ? db`GREATEST(last_activity_at, clock_timestamp())` : db`last_activity_at`}, updated_at = now()
    WHERE id = ${conversation.id}::uuid RETURNING seq_head, rev`;
  if (!head) throw new Error("Chat message has no conversation");
  const refs = message.kind === "text" ? (message.refs ?? []) : [];
  const links = message.kind === "text" ? extractMessageLinks(message.body) : [];
  // One indexed lookup regardless of reply-chain depth. Legacy targets become the root of new chains.
  const replyToSeq = message.kind === "text" && conversation.kind === "chat" ? message.replyToSeq : undefined;
  const [root] =
    replyToSeq === undefined
      ? []
      : await db<{ short_id: string }[]>`
    SELECT COALESCE(reply_root_id, short_id) AS short_id FROM chat.messages
    WHERE conversation_id = ${conversation.id}::uuid AND seq = ${replyToSeq}`;
  if (replyToSeq !== undefined && !root) throw new Error("Chat reply has no root message");
  let row: MessageRow | undefined;
  for (let attempt = 0; attempt < 10 && !row; attempt++) {
    [row] = await db<MessageRow[]>`INSERT INTO chat.messages
      (short_id, conversation_id, seq, rev, kind, author_type, author_id, author_name, client_id, body_md, system_code, system_params, created_at, thread_id, reply_to_seq, refs, links, via, client_input_hash, reply_root_id, quotes)
      VALUES (${crypto.common.readableId(10)}, ${conversation.id}::uuid, ${head.seq_head}, ${head.rev}, ${message.kind},
        ${author.type}, ${author.id}::uuid, ${snapshot.name}, ${message.kind === "text" ? message.clientId : null},
        ${message.kind === "text" ? message.body : null}, ${message.kind === "system" ? message.system.code : null},
        ${message.kind === "system" ? JSON.stringify(message.system.params) : null}::text::jsonb,
        ${message.kind === "text" ? db`(SELECT last_activity_at FROM chat.conversations WHERE id = ${conversation.id}::uuid)` : db`clock_timestamp()`},
        ${message.threadId ?? null}::uuid, ${message.kind === "text" ? (message.replyToSeq ?? null) : null},
        ${JSON.stringify(refs)}::text::jsonb, ${toPgTextArray(links)}::text[], ${message.kind === "text" ? (context.via ?? null) : null},
        ${message.kind === "text" ? (message.replayHash ?? null) : null}, ${root?.short_id ?? null},
        ${JSON.stringify(message.kind === "text" ? (message.quotes ?? []) : [])}::text::jsonb)
      ON CONFLICT (short_id) DO NOTHING RETURNING *`;
  }
  if (!row) throw new Error("Chat message ID could not be allocated");
  if (message.kind === "text" && message.attachments?.length) {
    await db`UPDATE chat.attachments SET message_id = (SELECT id FROM chat.messages WHERE short_id = ${row.short_id})
      WHERE short_id = ANY(${toPgTextArray(message.attachments)}::text[]) AND conversation_id = ${conversation.id}::uuid`;
  }
  if (message.kind === "text" && row.thread_id && conversation.kind === "system") {
    const [item] = await db`SELECT 1 FROM chat.threads WHERE id = ${row.thread_id}::uuid AND resource_type IS NOT NULL`;
    if (item) {
      await db`INSERT INTO chat.participants (principal_type, principal_id, conversation_id, origin, joined_seq)
        VALUES (${author.type}, ${author.id}::uuid, ${conversation.id}::uuid, 'ondemand', ${row.seq}) ON CONFLICT DO NOTHING`;
      const inserted = await db`INSERT INTO chat.thread_follows (principal_type, principal_id, conversation_id, thread_id)
        VALUES (${author.type}, ${author.id}::uuid, ${conversation.id}::uuid, ${row.thread_id}::uuid) ON CONFLICT DO NOTHING RETURNING thread_id`;
      if (inserted.length) await publishNotificationPreferences(db, context);
    }
  }
  if (message.kind === "text") await storeMentions(db, row.short_id, message.mentions ?? []);
  // System conversations have item-specific visibility; their owners publish their own domain events.
  if (message.kind === "text" && conversation.kind === "chat") {
    const mentions = [
      ...new Map((message.mentions ?? []).map(({ principal }) => [`${principal.type}:${principal.id}`, principal])).values(),
    ];
    await publishMessagePosted(db, {
      subject: row.short_id,
      place: conversation.short_id,
      requestId: context.requestId,
      data: { threadReply: root !== undefined, root: root ? { type: "chat.message", id: root.short_id } : null, author, mentions },
    });
  }
  if (row.thread_id) await db`UPDATE chat.threads SET last_activity_at = ${row.created_at} WHERE id = ${row.thread_id}::uuid`;
  const [view] = await messageViews(db, [row], conversation.short_id, context.accessSubject);
  if (!view) throw new Error("Chat message could not be projected");
  // Every member renders a system line in their own language, so the live event carries its code, not its text.
  const { systemText: _, reactions: _reactions, ...projected } = view;
  for (const row of chatLiveUpdates(
    conversation.short_id,
    projected,
    message.kind === "text" && message.body !== "" ? messagePreview(message.body) : null,
    affected,
  ))
    await chatLive.publish(
      db,
      conversation.kind === "system" && projected.thread
        ? { ...row, key: `${row.key.startsWith("c:") ? "t" : "s"}:${conversation.short_id}:${projected.thread}` }
        : row,
    );
  if (message.kind === "text" && (message.mentions?.length || message.replyToSeq !== undefined))
    await publishForYou(db, context, row.short_id, conversation.short_id);
  if (message.kind === "text") {
    await db`WITH pending AS (
      UPDATE chat.messages SET notification_done = false WHERE short_id = ${row.short_id} RETURNING id, conversation_id
    ) INSERT INTO chat.notification_outbox (message_id, conversation_id, ordering_key)
      SELECT id, conversation_id, conversation_id::text FROM pending`;
  }
  return row;
};

/** Capture additions in the membership transaction; read position never proves someone was newly added. */
export const queueAddedNotification = async (db: typeof sql, messageId: string, userIds: readonly string[]) => {
  if (!userIds.length) return;
  await db`UPDATE chat.messages SET notification_done = false, notification_added_users = ${toPgUuidArray([...new Set(userIds)])}::uuid[] WHERE short_id = ${messageId}`;
  await db`INSERT INTO chat.notification_outbox (message_id, conversation_id, ordering_key)
    SELECT id, conversation_id, conversation_id::text FROM chat.messages WHERE short_id = ${messageId} ON CONFLICT DO NOTHING`;
};
