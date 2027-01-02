import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { z } from "zod";
import { messagePreview } from "../system-messages";
import {
  type AuthorizedConversation,
  type ChatContext,
  type ConversationRow,
  capPermission,
  discoveryAllowed,
  messages,
  readableConversationsQuery,
  subjectPrincipal,
} from "./access";
import { FOR_YOU_COUNT_CAP, FOR_YOU_PAGE_SIZE, type ForYouPageSchema, ForYouQuerySchema } from "./contracts";
import { titles } from "./conversation-titles";
import { DISCUSSION_DEADLINE_MS } from "./discussion-read";
import { type MessageRow, messageViews } from "./message-store";
import { discussionIncomplete, discussionStopped, RESOURCE_PAGE_SIZE, readerBatch, readResource } from "./resource-access";
import { readableSystemRecipients } from "./system-notification-access";
import { visibleMessages } from "./thread-access";
import type { ThreadRow } from "./threads";

const CursorSchema = z.strictObject({ v: z.literal(1), at: z.iso.datetime(), id: z.uuid() });
type Cursor = z.infer<typeof CursorSchema>;
export const decodeForYouCursor = (value: string): Cursor | null => {
  try {
    if (value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    return CursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    return null;
  }
};
type Candidate = MessageRow & {
  id: string;
  conversation: string;
  conversation_id: string;
  conversation_kind: "chat" | "system";
  mention: boolean;
  unread: boolean;
  cursor_at: string;
};
const position = (row: Candidate): Cursor => ({ v: 1, at: row.cursor_at, id: row.id });
const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const allowedPersonal = (context: ChatContext) => capPermission("read", context.actor) !== "none";
/** Only recipient-indexed mentions and indexed replies to the subject's messages enter this page. */
const candidates = (
  db: typeof sql,
  context: ChatContext,
  limit: number,
  cursor: Cursor | null,
  unreadOnly = false,
  conversationId?: string,
) => {
  const self = subjectPrincipal(context.accessSubject);
  return db<Candidate[]>`WITH targets AS (
    SELECT mm.message_id, true AS mention FROM chat.message_mentions mm
      ${conversationId ? db`JOIN chat.messages mentioned ON mentioned.id = mm.message_id AND mentioned.conversation_id = ${conversationId}::uuid` : db``}
      WHERE mm.principal_type = ${self.type} AND mm.principal_id = ${self.id}::uuid
    UNION ALL
    SELECT reply.id, false FROM chat.messages original JOIN chat.messages reply
      ON reply.conversation_id = original.conversation_id AND reply.reply_to_seq = original.seq
      WHERE ${conversationId ? db`original.conversation_id = ${conversationId}::uuid AND` : db``} original.author_type = ${self.type} AND original.author_id = ${self.id}::uuid
  ), distinct_targets AS (SELECT message_id, bool_or(mention) AS mention FROM targets GROUP BY message_id), page AS (
    SELECT m.*, c.short_id AS conversation, c.kind AS conversation_kind, target.mention,
      to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
      (p.conversation_id IS NOT NULL AND m.seq > LEAST(GREATEST(COALESCE(
        CASE WHEN m.thread_id IS NULL THEN p.last_read_seq ELSE tr.last_read_seq END, 0), p.joined_seq),
        COALESCE((CASE WHEN m.thread_id IS NULL THEN p.unread_from_seq ELSE tr.unread_from_seq END) - 1, 9223372036854775807))) AS unread
    FROM distinct_targets target JOIN chat.messages m ON m.id = target.message_id
    JOIN chat.conversations c ON c.id = m.conversation_id
    LEFT JOIN chat.participants p ON p.conversation_id = c.id AND p.principal_type = ${self.type} AND p.principal_id = ${self.id}::uuid
    LEFT JOIN chat.thread_reads tr ON tr.thread_id = m.thread_id AND tr.principal_type = ${self.type} AND tr.principal_id = ${self.id}::uuid
    WHERE m.kind = 'text' AND m.deleted_at IS NULL AND NOT (m.author_type = ${self.type} AND m.author_id = ${self.id}::uuid)
      AND ${cursor ? db`(m.created_at, m.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : db`true`}
  ) SELECT * FROM page WHERE ${unreadOnly ? db`unread` : db`true`} ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
};
const visible = async (db: typeof sql, context: ChatContext, rows: Candidate[]) => {
  const ordinaryIds = [...new Set(rows.filter((row) => row.conversation_kind === "chat").map((row) => row.conversation))];
  const ordinary = ordinaryIds.length
    ? await readableConversationsQuery(db, { ...context, conversationIds: ordinaryIds }, await discoveryAllowed(db))
    : [];
  const systemIds = [...new Set(rows.filter((row) => row.conversation_kind === "system").map((row) => row.conversation))];
  const bindings = systemIds.length
    ? await db<{ short_id: string; resource_type: string; resource_id: string }[]>`
    SELECT short_id, resource_type, resource_id FROM chat.conversations
    WHERE kind = 'system' AND short_id = ANY(${toPgTextArray(systemIds)}::text[])`
    : [];
  const systemPermissions = new Map(
    await readerBatch(
      bindings,
      async (binding) => {
        const resource = await readResource(context, { type: binding.resource_type, id: binding.resource_id });
        return [binding.short_id, { resource, permission: capPermission(resource?.permission ?? "none", context.actor) }] as const;
      },
      context.caller?.signal,
    ),
  );
  const admittedSystemIds = [...systemPermissions].flatMap(([id, decision]) => (decision.permission === "none" ? [] : [id]));
  const systems = admittedSystemIds.length
    ? await db<ConversationRow[]>`SELECT * FROM chat.conversations
    WHERE kind = 'system' AND short_id = ANY(${toPgTextArray(admittedSystemIds)}::text[])`
    : [];
  const admitted: AuthorizedConversation[] = [...ordinary];
  for (const row of systems) {
    const decision = systemPermissions.get(row.short_id);
    if (decision && decision.permission !== "none")
      admitted.push({ ...row, name: decision.resource?.title ?? null, permission: decision.permission });
  }
  const groups = await readerBatch(
    admitted,
    async (conversation) => ({
      conversation,
      rows: await visibleMessages(
        db,
        context,
        rows.filter((row) => row.conversation === conversation.short_id),
      ),
    }),
    context.caller?.signal,
  );
  const conversations = new Map<string, AuthorizedConversation>();
  const readable = new Set<string>();
  for (const group of groups)
    if (group) {
      conversations.set(group.conversation.short_id, group.conversation);
      for (const row of group.rows) readable.add(row.id);
    }
  return { rows: rows.filter((row) => readable.has(row.id)), conversations };
};
const list = async (context: ChatContext & { query?: unknown }): Promise<Result<z.infer<typeof ForYouPageSchema>>> => {
  if (!allowedPersonal(context)) return fail(err.forbidden(messages(context).forbidden));
  const parsed = ForYouQuerySchema.safeParse(context.query ?? {});
  if (!parsed.success) return fail(err.badInput(messages(context).invalidInput));
  const cursor = parsed.data.cursor ? decodeForYouCursor(parsed.data.cursor) : null;
  if (parsed.data.cursor && !cursor) return fail(err.badInput(messages(context).invalidInput));
  // Cross-app authorization has no shared SQL snapshot. Release each local query before asking an owner.
  const db = sql;
  const scanned = await candidates(db, context, FOR_YOU_PAGE_SIZE + 1, cursor);
  const page = scanned.slice(0, FOR_YOU_PAGE_SIZE);
  const authorized = await visible(db, context, page);
  const names = await titles([...authorized.conversations.values()], context, db);
  const views = new Map<string, Awaited<ReturnType<typeof messageViews>>[number]>();
  for (const conversation of authorized.conversations.values())
    for (const message of await messageViews(
      db,
      authorized.rows.filter((row) => row.conversation === conversation.short_id),
      conversation.short_id,
      context.accessSubject,
      context.locale,
    ))
      views.set(message.id, message);
  const threadIds = [...new Set(authorized.rows.flatMap((row) => (row.thread_id ? [row.thread_id] : [])))];
  const threads = threadIds.length
    ? await db<ThreadRow[]>`SELECT * FROM chat.threads WHERE id = ANY(${toPgUuidArray(threadIds)}::uuid[])`
    : [];
  const threadNames = new Map(
    await readerBatch(
      threads,
      async (thread) => {
        const resource =
          thread.resource_type && thread.resource_id
            ? await readResource(context, { type: thread.resource_type, id: thread.resource_id })
            : null;
        return [thread.id, thread.resource_type ? (resource?.title ?? null) : thread.name] as const;
      },
      context.caller?.signal,
    ),
  );
  const items: z.infer<typeof ForYouPageSchema>["items"] = [];
  for (const row of authorized.rows) {
    const conversation = authorized.conversations.get(row.conversation)!;
    const message = views.get(row.short_id)!;
    const name = row.thread_id ? threadNames.get(row.thread_id) : messages(context).general;
    if (name == null) continue;
    items.push({
      kind: row.mention ? "mention" : "reply",
      conversation: { id: row.conversation, kind: conversation.kind, title: names.get(conversation.id)! },
      thread: { id: message.thread ?? "general", name },
      message: {
        id: message.id,
        seq: message.seq,
        author: message.author,
        preview: messagePreview(message.body!),
        createdAt: message.createdAt,
      },
      unread: row.unread,
    });
  }
  return ok({
    items,
    ...(discussionIncomplete(context) ? { incomplete: true as const } : {}),
    nextCursor: discussionStopped(context)
      ? (parsed.data.cursor ?? "")
      : scanned.length > FOR_YOU_PAGE_SIZE
        ? encode(position(page.at(-1)!))
        : null,
  });
};
/**
 * Keyset batches bound memory and concurrent readers. Stop at the display cap, at exhaustion, or after a fixed number
 * of batches, because every sidebar read waits for this count: a reader with very many unread mentions they can no
 * longer read sees a lower count rather than a slow list. Honor request cancellation.
 */
const FOR_YOU_COUNT_BATCHES = 5;
const countUnread = async (context: ChatContext, db: typeof sql, conversationId?: string, readerMode?: "cached") => {
  if (!allowedPersonal(context)) return 0;
  const readerSignal = AbortSignal.any([
    AbortSignal.timeout(DISCUSSION_DEADLINE_MS),
    ...(context.caller?.signal ? [context.caller.signal] : []),
  ]);
  // Inside a snapshot or a write, an account counts only what was decided before it began.
  const accountReads =
    context.accessSubject.type === "user"
      ? null
      : db === sql
        ? await warmSystemReaderCounts(context)
        : await (context.caller && countPreparations.get(context.caller));
  let total = 0;
  let cursor: Cursor | null = null;
  for (let batch = 0; batch < FOR_YOU_COUNT_BATCHES && total < FOR_YOU_COUNT_CAP; batch++) {
    context.caller?.signal?.throwIfAborted();
    const page = await candidates(db, context, RESOURCE_PAGE_SIZE, cursor, true, conversationId);
    if (!page.length) break;
    // Candidate rows already identify system chats; ordinary chats need no system-reader lookup.
    const systems = page.filter((row) => row.conversation_kind === "system");
    total += (
      await visible(
        db,
        context,
        page.filter((row) => row.conversation_kind === "chat"),
      )
    ).rows.length;
    if (context.accessSubject.type === "user") {
      const userId = context.accessSubject.userId;
      for (const threadId of new Set(systems.map((row) => row.thread_id))) {
        if (readerSignal.aborted) break;
        const group = systems.filter((row) => row.thread_id === threadId);
        if (
          group.length &&
          (
            await readableSystemRecipients(
              group[0]!.conversation_id,
              threadId,
              [userId],
              db,
              readerMode ?? (db === sql ? "interactive" : "cached"),
              {
                signal: readerSignal,
                locale: context.locale,
                requestId: context.requestId,
              },
            )
          ).has(userId)
        )
          total += group.length;
      }
    } else {
      total += systems.filter((row) => accountReads?.has(row.id)).length;
    }
    if (page.length < RESOURCE_PAGE_SIZE) break;
    cursor = position(page.at(-1)!);
  }
  return Math.min(total, FOR_YOU_COUNT_CAP);
};
/**
 * Warm only bounded yes/no decisions before entering a local read snapshot. New candidates in the snapshot fail closed.
 * For a service account it returns the system messages that For you shows it.
 */
const warmSystemReaderCounts = async (context: ChatContext): Promise<ReadonlySet<string>> => {
  const accountReads = new Set<string>();
  if (!allowedPersonal(context)) return accountReads;
  // A copied caller has a read budget of its own, so that the count never uses up that of the request.
  const counting = context.caller ? { ...context, caller: { ...context.caller } } : context;
  const readerSignal = AbortSignal.any([
    AbortSignal.timeout(DISCUSSION_DEADLINE_MS),
    ...(context.caller?.signal ? [context.caller.signal] : []),
  ]);
  let cursor: Cursor | null = null;
  for (let batch = 0; batch < FOR_YOU_COUNT_BATCHES; batch++) {
    context.caller?.signal?.throwIfAborted();
    const page = await candidates(sql, context, RESOURCE_PAGE_SIZE, cursor, true);
    const systems = page.filter((row) => row.conversation_kind === "system");
    if (context.accessSubject.type !== "user") {
      for (const row of (await visible(sql, counting, systems)).rows) accountReads.add(row.id);
    } else {
      for (const threadId of new Set(systems.map((row) => row.thread_id))) {
        const row = systems.find((row) => row.thread_id === threadId)!;
        if (readerSignal.aborted) break;
        await readableSystemRecipients(row.conversation_id, row.thread_id, [context.accessSubject.userId], sql, "interactive", {
          signal: readerSignal,
          locale: context.locale,
          requestId: context.requestId,
        });
      }
    }
    if (page.length < RESOURCE_PAGE_SIZE) break;
    cursor = position(page.at(-1)!);
  }
  return accountReads;
};
// Context objects are spread by services; the request's caller identity survives those copies.
const countPreparations = new WeakMap<object, Promise<ReadonlySet<string>>>();
export const prepareSystemReaderCounts = (context: ChatContext): Promise<ReadonlySet<string>> => {
  if (!context.caller) return warmSystemReaderCounts(context);
  const existing = countPreparations.get(context.caller);
  if (existing) return existing;
  const preparation = warmSystemReaderCounts(context);
  countPreparations.set(context.caller, preparation);
  return preparation;
};
export const forYouUnread = (context: ChatContext, db: typeof sql = sql, readerMode?: "cached") =>
  countUnread(context, db, undefined, readerMode);
/** Same recipient sources, read boundary, deduplication and visibility as the For you count. */
export const mentionsUnread = (context: ChatContext, conversationId: string, db: typeof sql = sql) =>
  countUnread(context, db, conversationId);
export const forYou = { list };
