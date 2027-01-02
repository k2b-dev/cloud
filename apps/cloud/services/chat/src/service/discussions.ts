import { sql } from "@k2b/cloud";
import type { CapabilityError, CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { fail, ok, type Result } from "@k2b/cloud/server";
import type { z } from "zod";
import { DISCUSSION_PREVIEW_LENGTH, type DiscussionItemSchema } from "../capability-contracts";
import { resolveConversation } from "../conversation-entry";
import { threadHref } from "../frontend/threads";
import { type ChatContext, messages as catalog, readConversation } from "./access";
import type { MessageQuote, MessageViewSchema } from "./contracts";
import { authorizeDiscussion, checkDiscussionCredentialScope } from "./discussion-access";
import { type MessageRow, messageViews } from "./message-store";
import { messages, resolveSources } from "./messages";
import { requestClientIds } from "./request-keys";
import { systemChats } from "./system-chats";
import { threads } from "./threads";
import type { RateLimited } from "./write-rate";

type Item = z.infer<typeof DiscussionItemSchema>;
type Message = z.infer<typeof MessageViewSchema>;
const notFound = (context: Pick<ChatContext, "locale">) =>
  fail({ code: "NOT_FOUND", status: 404, message: catalog(context).messageNotFound });
export const discussionMessage = (item: Item, message: Message) => ({
  ref: { type: "chat.message" as const, id: message.id },
  item,
  author: message.author,
  createdAt: message.createdAt,
  editedAt: message.editedAt ?? null,
  deletedAt: message.deletedAt ?? null,
  revision: message.contentRevision ?? 0,
  via: message.via ?? null,
  replyTo: message.replyTo && "id" in message.replyTo ? message.replyTo.id : null,
});
export const discussionPreview = (body: string | null) => {
  const points = Array.from(body ?? "");
  return { preview: points.slice(0, DISCUSSION_PREVIEW_LENGTH).join(""), previewTruncated: points.length > DISCUSSION_PREVIEW_LENGTH };
};
const envelope = (item: Item, message: Message) => ({
  data: {
    ...discussionMessage(item, message),
    body: message.body,
    refs: message.refs,
    attachments: message.attachments,
    quotes: message.quotes ?? [],
  },
  links: [{ rel: "open" as const, href: threadHref(message.conversationId, message.thread ?? "general", message.id) }],
});

export const findDiscussion = async (item: Item, container: { type: string; id: string }) => {
  const [row] = await sql<
    { conversation: string; thread: string; thread_id: string }[]
  >`SELECT c.short_id AS conversation, t.short_id AS thread, t.id AS thread_id
    FROM chat.conversations c JOIN chat.threads t ON t.conversation_id = c.id
    WHERE c.kind = 'system' AND c.resource_type = ${container.type} AND c.resource_id = ${container.id}
      AND t.resource_type = ${item.type} AND t.resource_id = ${item.id}`;
  return row;
};

/**
 * The passages a post to `item` would quote, resolved exactly as sending resolves them, with the same 404 and 400, so
 * an Action's review shows the words that will be stored. Without a discussion yet, no message can be quoted.
 */
export const reviewQuotes = async (
  item: Item,
  quotes: readonly { message: string; text: string }[] | undefined,
  access: { container: { ref: { type: string; id: string } }; context: ChatContext },
): Promise<Result<MessageQuote[]>> => {
  if (!quotes?.length) return ok([]);
  const location = await findDiscussion(item, access.container.ref);
  if (!location) return notFound(access.context);
  const admission = await resolveConversation({ ...access.context, conversationId: location.conversation });
  if (!admission.ok) return admission;
  const allowed = await readConversation({ ...admission.data, required: "read" });
  if (!allowed.ok) return allowed;
  const resolved = await resolveSources(sql, allowed.data.id, access.context, { quotes, thread: location.thread });
  return resolved.ok ? ok(resolved.data.quotes) : resolved;
};

export const listDiscussion = async (input: { ref: Item; limit: number; cursor?: string }, context: CapabilityExecutionContext) => {
  const access = await authorizeDiscussion(input.ref, context);
  if (!access.ok) return access;
  const location = await findDiscussion(input.ref, access.data.container.ref);
  if (!location) return ok({ data: [], page: { hasMore: false as const } });
  const admission = await resolveConversation({ ...access.data.context, conversationId: location.conversation });
  if (!admission.ok) return admission;
  const allowed = await readConversation({ ...admission.data, required: "read" });
  if (!allowed.ok) return allowed;
  const rows = await sql<MessageRow[]>`SELECT * FROM chat.messages WHERE conversation_id = ${allowed.data.id}::uuid
    AND thread_id = ${location.thread_id}::uuid AND kind = 'text'
    AND ${input.cursor ? sql`seq < ${input.cursor}::bigint` : sql`true`} ORDER BY seq DESC LIMIT ${input.limit + 1}`;
  const visible = rows.slice(0, input.limit);
  const views = await messageViews(sql, visible, location.conversation, context.accessSubject, context.locale);
  return ok({
    data: views.map((message) => ({
      ...discussionMessage(input.ref, message),
      ...discussionPreview(message.body),
      quotes: (message.quotes ?? []).map((quote) => ("deleted" in quote ? quote : { message: quote.id })),
    })),
    page: rows.length > input.limit ? { hasMore: true as const, nextCursor: String(visible.at(-1)!.seq) } : { hasMore: false as const },
    links: [{ rel: "open" as const, href: threadHref(location.conversation, location.thread) }],
  });
};

/** Resolve only item discussions; general and manually created chat threads never enter this surface. */
export const resolveDiscussionMessage = async (id: string, context: CapabilityExecutionContext, write = false) => {
  const scope = checkDiscussionCredentialScope(context, write);
  if (!scope.ok) return scope;
  const [row] = await sql<{ conversation: string; item_type: string; item_id: string; container_type: string; container_id: string }[]>`
    SELECT c.short_id AS conversation, t.resource_type AS item_type, t.resource_id AS item_id,
      c.resource_type AS container_type, c.resource_id AS container_id
    FROM chat.messages m JOIN chat.threads t ON t.id = m.thread_id JOIN chat.conversations c ON c.id = m.conversation_id
    WHERE m.short_id = ${id} AND m.kind = 'text' AND c.kind = 'system'
      AND t.resource_type IS NOT NULL AND t.resource_id IS NOT NULL`;
  if (!row) return notFound(context);
  const item: Item = { type: row.item_type, id: row.item_id };
  const access = await authorizeDiscussion(item, context, write);
  if (!access.ok) return access.error.status === 404 ? notFound(context) : access;
  if (access.data.container.ref.type !== row.container_type || access.data.container.ref.id !== row.container_id) return notFound(context);
  const admission = await resolveConversation({ ...access.data.context, conversationId: row.conversation });
  if (!admission.ok) return admission;
  const loaded = await messages.get({ ...admission.data, messageId: id });
  if (!loaded.ok) return loaded.error.status === 404 ? notFound(context) : loaded;
  return ok({ ...access.data, context: admission.data, message: loaded.data });
};
export const readDiscussionMessage = async (input: { id: string }, context: CapabilityExecutionContext) => {
  const resolved = await resolveDiscussionMessage(input.id, context);
  return resolved.ok ? ok(envelope(resolved.data.item, resolved.data.message)) : resolved;
};

const clientIds = (context: CapabilityExecutionContext, idempotencyKey: string, operation: string) =>
  requestClientIds(context, idempotencyKey, (sender, key) => [sender, operation, key]);
const normalize = <T>(result: Result<T> | RateLimited): { ok: true; data: T } | { ok: false; error: CapabilityError } => {
  if (result.ok) return result;
  if ("retryAfter" in result)
    return { ok: false, error: { code: result.code, message: result.error, status: 429, details: { retryAfter: result.retryAfter } } };
  return result;
};
export const postDiscussion = async (
  input: { ref: Item; body: string; replyTo?: string; quotes?: { message: string; text: string }[] },
  context: CapabilityExecutionContext,
) => {
  const { idempotencyKey } = context;
  if (!idempotencyKey) return fail({ code: "IDEMPOTENCY_KEY_REQUIRED", status: 400, message: catalog(context).invalidInput });
  const access = await authorizeDiscussion(input.ref, context, true);
  if (!access.ok) return access;
  const keys = await clientIds(context, idempotencyKey, "discussion.post");
  const opened = await systemChats.open({
    ...access.data.context,
    resourceType: access.data.container.ref.type,
    resourceId: access.data.container.ref.id,
  });
  if (!opened.ok) return opened;
  const bound = opened.data.context;
  const thread = await threads.forResource({ ...bound, input: { ref: input.ref } });
  if (!thread.ok) return thread;
  const sent = normalize(
    await messages.send({
      ...bound,
      receiptClientIds: keys.receiptClientIds,
      replayHash: new Bun.CryptoHasher("sha256")
        // Quotes are part of the request, so a retry with other quotes is a conflict, not the same post.
        .update(
          JSON.stringify([
            input.ref.type,
            input.ref.id,
            input.body,
            input.replyTo ?? null,
            ...(input.quotes?.length ? [input.quotes] : []),
          ]),
        )
        .digest("hex"),
      // The same service and checks as a person's send in the app.
      input: { body: input.body, clientId: keys.clientId, thread: thread.data.thread.id, replyTo: input.replyTo, quotes: input.quotes },
    }),
  );
  if (!sent.ok) return sent;
  if (sent.data.message.thread !== thread.data.thread.id)
    return fail({ code: "IDEMPOTENCY_CONFLICT", status: 409, message: catalog(context).invalidInput });
  return ok(envelope(input.ref, sent.data.message));
};
export const changeDiscussionMessage = async (
  operation: "edit" | "delete",
  input: { id: string; revision: number; body?: string },
  context: CapabilityExecutionContext,
) => {
  const { idempotencyKey } = context;
  if (!idempotencyKey) return fail({ code: "IDEMPOTENCY_KEY_REQUIRED", status: 400, message: catalog(context).invalidInput });
  const access = await resolveDiscussionMessage(input.id, context, true);
  if (!access.ok) return access;
  const keys = await clientIds(context, idempotencyKey, `message.${operation}`);
  const changed = normalize(
    await messages[operation]({
      ...access.data.context,
      conversationId: access.data.message.conversationId,
      messageId: input.id,
      receiptClientIds: keys.receiptClientIds,
      input: { clientId: keys.clientId, revision: input.revision, ...(operation === "edit" ? { body: input.body } : {}) },
    }),
  );
  return changed.ok ? ok(envelope(access.data.item, changed.data)) : changed;
};
