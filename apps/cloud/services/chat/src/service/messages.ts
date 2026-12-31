import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import { decodeHTML } from "entities";
import type { z } from "zod";
import { wakeChatEvents } from "../app-events";
import { quoteExcerpt } from "../system-messages";
import { type ChatContext, type ConversationContext, messages as catalog, conversationAccess, subjectPrincipal } from "./access";
import {
  CHANGES_PAGE_SIZE,
  ChangesQuerySchema,
  type ChatSnapshotSchema,
  MESSAGE_MAX_CODE_POINTS,
  MESSAGE_PAGE_SIZE,
  MessageIdSchema,
  MessageQuerySchema,
  type MessageQuote,
  type MessageViewSchema,
  readStart,
  SendMessageSchema,
  SnapshotQuerySchema,
} from "./contracts";
import { projectConversation } from "./conversations";
import { prepareSystemReaderCounts } from "./for-you";
import { chatLive } from "./live";
import { validateMentions } from "./mentions";
import { mutateMessage } from "./message-mutations";
import { appendMessage, type MessageRow, messageViews } from "./message-store";
import { notificationOutbox } from "./notification-delivery";
import { openAdmittedParticipant } from "./read-state";
import { discussionIncomplete, discussionStopped } from "./resource-access";
import { canReadThread, visibleMessages, visibleThreadIdPage } from "./thread-access";
import { threadStates } from "./thread-state";
import { findThread, projectThreads, threadNotFound } from "./threads";
import { checkWriteRate, type RateLimited } from "./write-rate";

const parse = <T>(schema: z.ZodType<T>, input: unknown, context: ChatContext): Result<T> => {
  const result = schema.safeParse(input);
  return result.success ? ok(result.data) : fail(err.badInput(catalog(context).invalidInput));
};
type Input = ConversationContext;
type Sent = { message: z.infer<typeof MessageViewSchema>; created: boolean };
/** The request this sender made before. One from before their programs shared a key with them still has an old one. */
const existing = async (
  db: typeof sql,
  conversationId: string,
  input: ChatContext,
  clientId: string,
  formerClientIds: readonly string[],
) => {
  const author = subjectPrincipal(input.accessSubject);
  const [row] = await db<MessageRow[]>`SELECT m.* FROM chat.messages m
    JOIN chat.conversations c ON c.id = m.conversation_id WHERE c.short_id = ${conversationId}
      AND m.author_type = ${author.type} AND m.author_id = ${author.id}::uuid AND m.client_id = ANY(${toPgTextArray([clientId, ...formerClientIds])}::text[])
    ORDER BY m.client_id = ${clientId} DESC, m.seq LIMIT 1`;
  return row;
};
/**
 * The thread a new message goes to and the passages it quotes, from its `replyTo`, `quotes` and `thread`: the answered
 * and every quoted message in one statement, in one thread the sender can read, and each passage in the words of its
 * message. Sending and an Action's review resolve them the same way, with the same 404 and 400.
 */
export const resolveSources = async (
  db: typeof sql,
  conversationId: string,
  input: ChatContext,
  data: { replyTo?: string; thread?: string; quotes?: readonly { message: string; text: string }[] },
): Promise<Result<{ threadId: string | null; replyToSeq?: string | bigint; quotes: MessageQuote[] }>> => {
  // The answered message and every quoted one come in one statement; they all lie in the new message's thread.
  const sourceIds = [...new Set([...(data.replyTo ? [data.replyTo] : []), ...(data.quotes ?? []).map((quote) => quote.message)])];
  const sources = sourceIds.length
    ? await db<MessageRow[]>`SELECT * FROM chat.messages
        WHERE conversation_id = ${conversationId}::uuid AND short_id = ANY(${toPgTextArray(sourceIds)}::text[])`
    : [];
  const source = new Map(sources.map((row) => [row.short_id, row]));
  let threadId: string | null = null;
  let replyToSeq: string | bigint | undefined;
  if (data.replyTo) {
    const original = source.get(data.replyTo);
    if (!original || original.deleted_at) return fail({ code: "NOT_FOUND", status: 404, message: catalog(input).messageNotFound });
    threadId = original.thread_id;
    replyToSeq = original.seq;
  }
  const quoted = (data.quotes ?? []).map((quote) => ({ quote, row: source.get(quote.message) }));
  if (quoted.some(({ row }) => !row || row.deleted_at || row.kind !== "text"))
    return fail({ code: "NOT_FOUND", status: 404, message: catalog(input).messageNotFound });
  const sourceThreads = new Set([...(data.replyTo ? [threadId] : []), ...quoted.map(({ row }) => row!.thread_id)]);
  // A message lives in one thread, so sources from several threads can never form one; they get the answer of a
  // missing message before any read check, which says nothing about threads the sender cannot read and leaves at
  // most one read check for every send (DATA-13).
  if (sourceThreads.size > 1) return fail({ code: "NOT_FOUND", status: 404, message: catalog(input).messageNotFound });
  // A message in a thread the sender cannot read looks like a missing one, and says nothing about its thread.
  const [sourceThread] = sourceThreads;
  if (sourceThreads.size && !(await canReadThread(db, input, sourceThread ?? null)))
    return fail({ code: "NOT_FOUND", status: 404, message: catalog(input).messageNotFound });
  if (quoted.length) threadId = quoted[0]!.row!.thread_id;
  if (data.thread) {
    // With sources, their thread is checked already; the named thread needs its own check only when it differs, and
    // then the send is refused anyway: as a missing thread when the sender cannot read it, otherwise as invalid.
    const thread = await findThread(db, conversationId, data.thread, sourceThreads.size ? undefined : input);
    if (!thread) return threadNotFound(input);
    if (sourceThreads.size && thread.id !== threadId)
      return (await canReadThread(db, input, thread.id)) ? fail(err.badInput(catalog(input).invalidInput)) : threadNotFound(input);
    threadId = thread.id;
  }
  // Only a reader of the thread learns whether a passage occurs in its message. The stored passage is the
  // message's own text, so its words and spaces are the author's, not the sender's.
  const found = quoted.map(({ quote, row }) => ({ row: row!, text: quoteExcerpt(row!.body_md ?? "", quote.text, decodeHTML) }));
  if (found.some(({ text }) => text === null)) return fail(err.badInput(catalog(input).quoteNotFound));
  // The stored passages, once each, within one message's length: what the limits promise is what is stored.
  const excerpts = found.filter(
    ({ row, text }, index) => found.findIndex((other) => other.row.short_id === row.short_id && other.text === text) === index,
  );
  if (excerpts.reduce((sum, { text }) => sum + [...text!].length, 0) > MESSAGE_MAX_CODE_POINTS)
    return fail(err.badInput(catalog(input).invalidInput));
  return ok({
    threadId,
    replyToSeq,
    quotes: excerpts.map(({ row, text }) => ({
      id: row.short_id,
      author: { type: row.author_type, id: row.author_id, name: row.author_name },
      text: text!,
    })),
  });
};
const send = async (
  input: Input & { input: unknown; replayHash?: string; formerClientIds?: readonly string[] },
): Promise<Result<Sent> | RateLimited> => {
  const admission = await conversationAccess(input, "write");
  if (!admission.ok) return admission;
  const parsed = parse(SendMessageSchema, input.input, input);
  if (!parsed.ok) return parsed;
  const data = parsed.data;
  const found = await existing(sql, admission.data.id, input, data.clientId, input.formerClientIds ?? []);
  if (found && !(await canReadThread(sql, input, found.thread_id))) return threadNotFound(input);
  if (found && input.replayHash !== undefined && found.client_input_hash !== input.replayHash)
    return fail({ code: "IDEMPOTENCY_CONFLICT", status: 409, message: catalog(input).messageReplayConflict });
  if (found)
    return ok({ message: (await messageViews(sql, [found], admission.data.id, input.accessSubject, input.locale))[0]!, created: false });
  const limited = await checkWriteRate({ ...input, conversationId: admission.data.id });
  if (limited) return limited;

  const result = await sql.begin(async (db): Promise<Result<Sent>> => {
    await db`SELECT id FROM chat.conversations WHERE short_id = ${admission.data.id} FOR UPDATE`;
    const access = await admission.data.current(db);
    if (!access.ok) return access;
    const current = access.data;
    // A concurrent retry of the same clientId may have committed while this one waited for the lock.
    const retry = await existing(db, admission.data.id, input, data.clientId, input.formerClientIds ?? []);
    if (retry && !(await canReadThread(db, input, retry.thread_id))) return threadNotFound(input);
    if (retry && input.replayHash !== undefined && retry.client_input_hash !== input.replayHash)
      return fail({ code: "IDEMPOTENCY_CONFLICT", status: 409, message: catalog(input).messageReplayConflict });
    if (retry)
      return ok({
        message: (await messageViews(db, [retry], admission.data.id, input.accessSubject, input.locale))[0]!,
        created: false,
      });

    const resolved = await resolveSources(db, current.id, input, data);
    if (!resolved.ok) return resolved;
    const { threadId, replyToSeq, quotes } = resolved.data;
    if (threadId) {
      const [thread] = await db<
        { archived_at: Date | null }[]
      >`SELECT archived_at FROM chat.threads WHERE id = ${threadId}::uuid AND conversation_id = ${current.id}::uuid`;
      if (!thread) return threadNotFound(input);
      if (thread.archived_at) return fail({ code: "THREAD_ARCHIVED", status: 409, message: catalog(input).threadArchived });
    }
    if (data.attachments?.length) {
      const author = subjectPrincipal(input.accessSubject);
      const uploaded = await db<{ short_id: string }[]>`SELECT short_id FROM chat.attachments
        WHERE conversation_id = ${current.id}::uuid AND short_id = ANY(${toPgTextArray(data.attachments)}::text[])
          AND message_id IS NULL AND uploader_type = ${author.type} AND uploader_id = ${author.id}::uuid FOR UPDATE`;
      if (uploaded.length !== data.attachments.length)
        return fail({ code: "INVALID_ATTACHMENT", status: 400, message: catalog(input).attachmentUnavailable });
    }
    const mentioned = await validateMentions(db, input, current, data.mentions ?? []);
    if (!mentioned.ok) return mentioned;
    const row = await appendMessage(db, current, input, {
      mentions: mentioned.data,
      kind: "text",
      clientId: data.clientId,
      replayHash: input.replayHash,
      body: data.body,
      refs: data.refs,
      attachments: data.attachments,
      threadId: threadId ?? undefined,
      replyToSeq,
      quotes,
    });
    return ok({ message: (await messageViews(db, [row], admission.data.id, input.accessSubject, input.locale))[0]!, created: true });
  });
  if (result.ok && result.data.created) {
    chatLive.wake();
    wakeChatEvents();
    void notificationOutbox.notify();
  }
  return result;
};
const list = async (input: Input & { query?: unknown }) => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  const parsed = parse(MessageQuerySchema, input.query ?? {}, input);
  if (!parsed.ok) return parsed;
  return sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (db) => {
    const allowed = await admission.data.read(db);
    if (!allowed.ok) return allowed;
    const query = parsed.data;
    const thread = query.thread && query.thread !== "general" ? await findThread(db, allowed.data.id, query.thread, input) : null;
    if (query.thread && query.thread !== "general" && !thread) return threadNotFound(input);
    const filter = query.thread === undefined ? db`true` : thread ? db`thread_id = ${thread.id}::uuid` : db`thread_id IS NULL`;
    const candidates = await db<MessageRow[]>`SELECT * FROM chat.messages WHERE conversation_id = ${allowed.data.id}::uuid
      AND ${filter}
      AND ${query.before !== undefined ? db`seq < ${query.before}` : query.after !== undefined ? db`seq > ${query.after}` : db`true`}
      ORDER BY seq ${query.after !== undefined ? db`ASC` : db`DESC`} LIMIT ${MESSAGE_PAGE_SIZE}`;
    if (query.after === undefined) candidates.reverse();
    const rows = query.thread === undefined ? await visibleMessages(db, input, candidates, query.after === undefined) : candidates;
    const seqHead = Number(allowed.data.seq_head);
    const full = candidates.length === MESSAGE_PAGE_SIZE || discussionStopped(input);
    return ok({
      ...(discussionIncomplete(input) ? { incomplete: true as const } : {}),
      items: await messageViews(db, rows, admission.data.id, input.accessSubject, input.locale),
      seqHead,
      rev: Number(allowed.data.rev),
      ...(query.after !== undefined
        ? { from: query.after + 1, to: full ? Number(candidates.at(-1)?.seq ?? query.after) : seqHead }
        : {
            from: full ? Number(candidates[0]?.seq ?? query.before ?? seqHead + 1) : 1,
            to: query.before !== undefined ? Math.min(query.before - 1, seqHead) : seqHead,
          }),
    });
  });
};
const snapshot = async (
  input: Input & { messageId?: string; thread?: string },
): Promise<Result<Omit<z.infer<typeof ChatSnapshotSchema>, "cursor">>> => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  const parsed = parse(SnapshotQuerySchema, { message: input.messageId, thread: input.thread }, input);
  if (!parsed.ok) return parsed;
  const opened = await openAdmittedParticipant(admission.data);
  if (!opened.ok) return opened;
  await prepareSystemReaderCounts(input);
  return sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (db) => {
    const allowed = await admission.data.read(db);
    if (!allowed.ok) return allowed;
    const selector = parsed.data.thread;
    const thread = selector && selector !== "general" ? await findThread(db, allowed.data.id, selector, input) : null;
    if (selector && selector !== "general" && !thread) return threadNotFound(input);
    const conversation = await projectConversation(
      { ...input, conversationId: admission.data.id, ...(selector !== undefined ? { selectedThread: thread?.id ?? null } : {}) },
      allowed.data,
      db,
    );
    if (!conversation.ok) return conversation;
    const filter = selector === undefined ? db`true` : thread ? db`thread_id = ${thread.id}::uuid` : db`thread_id IS NULL`;
    const id = MessageIdSchema.safeParse(input.messageId);
    const [candidateTarget] = id.success
      ? await db<{ short_id: string; seq: bigint | string; thread_id: string | null }[]>`SELECT short_id, seq, thread_id FROM chat.messages
          WHERE conversation_id = ${allowed.data.id}::uuid AND short_id = ${id.data} AND ${filter}`
      : [];
    const target = candidateTarget && (await canReadThread(db, input, candidateTarget.thread_id)) ? candidateTarget : undefined;
    const visible = selector === undefined ? await visibleThreadIdPage(db, input, allowed.data.id) : { ids: thread ? [thread.id] : [] };
    const states = await threadStates(db, input.accessSubject, allowed.data.id, visible.ids);
    const hasThreads = states.some((state) => state.id !== null);
    const starts = states
      .filter((state) => state.unread > 0 && (selector === undefined || state.id === (thread?.id ?? null)))
      .map((state) =>
        selector !== "general" && hasThreads
          ? Number(state.first_unread_seq) - 1
          : readStart(
              state.joined_seq === null
                ? null
                : {
                    joinedSeq: Number(state.joined_seq),
                    lastReadSeq: state.last_read_seq === null ? null : Number(state.last_read_seq),
                    unreadFromSeq: state.unread_from_seq === null ? null : Number(state.unread_from_seq),
                  },
            ),
      )
      .filter((start): start is number => start !== null);
    const start = starts.length ? Math.min(...starts) : null;
    const position = target
      ? Number(target.seq)
      : input.messageId === undefined && conversation.data.unread > 0 && start !== null
        ? start + 1
        : null;
    const candidates = await db<MessageRow[]>`SELECT * FROM chat.messages WHERE conversation_id = ${allowed.data.id}::uuid
      AND ${filter}
      AND ${position !== null ? db`seq < ${position + MESSAGE_PAGE_SIZE / 2}` : db`true`}
      ORDER BY seq DESC LIMIT ${MESSAGE_PAGE_SIZE}`;
    candidates.reverse();
    const rows = selector === undefined ? await visibleMessages(db, input, candidates, true) : candidates;
    const seqHead = Number(allowed.data.seq_head);
    const list = await projectThreads(
      {
        ...input,
        conversationId: admission.data.id,
        query: allowed.data.kind === "system" && selector === undefined ? { short: "true" } : undefined,
        selectedThread: selector === "general" ? "general" : thread?.short_id,
      },
      allowed.data,
      db,
    );
    if (!list.ok) return list;
    return ok({
      conversation: conversation.data,
      page: {
        ...(discussionIncomplete(input) ? { incomplete: true as const } : {}),
        items: await messageViews(db, rows, admission.data.id, input.accessSubject, input.locale),
        seqHead,
        rev: Number(allowed.data.rev),
        from: candidates.length === MESSAGE_PAGE_SIZE || discussionStopped(input) ? Number(candidates[0]?.seq ?? seqHead + 1) : 1,
        to: position !== null ? Math.min(position + MESSAGE_PAGE_SIZE / 2 - 1, seqHead) : seqHead,
      },
      threads: list.data,
      focus: target?.short_id ?? null,
    });
  });
};
const get = async (input: Input & { messageId: string }) => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  const allowed = await admission.data.read(sql);
  if (!allowed.ok) return allowed;
  const parsed = parse(MessageIdSchema, input.messageId, input);
  if (!parsed.ok) return parsed;
  const [row] = await sql<
    MessageRow[]
  >`SELECT * FROM chat.messages WHERE conversation_id = ${allowed.data.id}::uuid AND short_id = ${parsed.data}`;
  return row && (await canReadThread(sql, input, row.thread_id))
    ? ok((await messageViews(sql, [row], admission.data.id, input.accessSubject, input.locale))[0]!)
    : fail({ code: "NOT_FOUND", message: catalog(input).messageNotFound, status: 404 });
};
const changes = async (input: Input & { query: unknown }) => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  const parsed = parse(ChangesQuerySchema, input.query, input);
  if (!parsed.ok) return parsed;
  await prepareSystemReaderCounts(input);
  return sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (db) => {
    const allowed = await admission.data.read(db);
    if (!allowed.ok) return allowed;
    const afterRev = parsed.data.afterRev;
    const head = Number(allowed.data.rev);
    if (afterRev > head) return fail({ code: "RESYNC_REQUIRED", status: 409, message: catalog(input).resyncRequired });
    const changeLimit = CHANGES_PAGE_SIZE;
    const candidates = await db<
      MessageRow[]
    >`SELECT * FROM chat.messages WHERE conversation_id = ${allowed.data.id}::uuid AND rev > ${afterRev}
      ORDER BY rev LIMIT ${changeLimit}`;
    const rows = await visibleMessages(db, input, candidates);
    const conversation = Number(allowed.data.changed_rev) > afterRev ? await projectConversation(input, allowed.data, db) : null;
    if (conversation && !conversation.ok) return conversation;
    const more = candidates.length === changeLimit || discussionStopped(input);
    return ok({
      ...(discussionIncomplete(input) ? { incomplete: true as const } : {}),
      rev: more ? Number(candidates.at(-1)?.rev ?? afterRev) : head,
      more,
      conversation: conversation?.data ?? null,
      messages: await messageViews(db, rows, admission.data.id, input.accessSubject, input.locale),
    });
  });
};

export const messages = { send, list, get, changes, snapshot, edit: mutateMessage("edit"), delete: mutateMessage("delete") };
