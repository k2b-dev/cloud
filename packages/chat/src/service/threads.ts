import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import { crypto } from "@k2b/stdlib";
import type { z } from "zod";
import { messagePreview } from "../system-messages";
import {
  type ChatContext,
  type ConversationContext,
  type ConversationRow,
  conversationAccess,
  messages,
  readConversation,
  subjectPrincipal,
} from "./access";
import {
  CreateThreadSchema,
  ForResourceSchema,
  MAX_THREADS,
  ThreadIdSchema,
  type ThreadListSchema,
  ThreadQuerySchema,
  type ThreadSchema,
  UpdateThreadSchema,
} from "./contracts";
import { providerFor } from "./discussion-read";
import { chatLive } from "./live";
import { appendMessage, type MessageRow, messageViews } from "./message-store";
import { discussionIncomplete, ItemRefSchema, readResource } from "./resource-access";
import { canReadThread, inspectedThreadCount, projectResource, SUMMARY_TRAVERSAL_BUDGET, visibleThreadPage } from "./thread-access";
import { threadStates } from "./thread-state";

type Input = ConversationContext & { query?: unknown; selectedThread?: string };
export type ThreadRow = {
  resource_type: string | null;
  resource_id: string | null;
  id: string;
  short_id: string;
  name: string;
  description: string | null;
  archived_at: Date | null;
  created_at: Date;
  last_activity_at: Date;
};
export const findThread = async (db: typeof sql, conversationId: string, id: string, context?: ChatContext) => {
  const [row] = await db<ThreadRow[]>`SELECT * FROM chat.threads WHERE conversation_id = ${conversationId}::uuid AND short_id = ${id}`;
  return row && (!context || (await canReadThread(db, context, row.id))) ? row : undefined;
};
export const threadNotFound = (context: ChatContext) => fail({ code: "NOT_FOUND", status: 404, message: messages(context).threadNotFound });
/** A place's most recent discussions: the short list's, and the cards of its General stream. */
const RECENT_THREADS = 4;
const projectList = async (
  db: typeof sql,
  input: Input,
  conversation: ConversationRow,
  onlyId?: string,
  limit?: number,
): Promise<z.infer<typeof ThreadListSchema>> => {
  const query = ThreadQuerySchema.parse(input.query ?? {});
  const conversationId = conversation.id;
  const system = conversation?.kind === "system";
  const pageLimit = limit ?? (system ? SUMMARY_TRAVERSAL_BUDGET : MAX_THREADS);
  // The opaque thread ID identifies the activity boundary. Page candidates before reader checks and filters,
  // so empty visible pages still advance without scanning an unbounded number of resources.
  // Keep the timestamp in Postgres: converting it to Date would truncate the cursor's microseconds.
  const after = db`(SELECT boundary.last_activity_at FROM chat.threads boundary
    WHERE boundary.conversation_id = ${conversationId}::uuid AND boundary.short_id = ${query.cursor ?? ""})`;
  const recent = db`SELECT id FROM chat.threads WHERE conversation_id = ${conversationId}::uuid ORDER BY last_activity_at DESC, short_id LIMIT ${RECENT_THREADS}`;
  const self = subjectPrincipal(input.accessSubject);
  const rows = await db<
    (ThreadRow & { recent: boolean; following: boolean })[]
  >`SELECT *, EXISTS(SELECT 1 FROM chat.thread_follows f WHERE f.thread_id = chat.threads.id
      AND f.principal_type = ${self.type} AND f.principal_id = ${self.id}::uuid) AS following, ${system && query.short ? db`id IN (${recent})` : db`false`} AS recent
    FROM chat.threads WHERE conversation_id = ${conversationId}::uuid
    AND ${onlyId ? db`short_id = ${onlyId}` : db`true`}
    AND ${
      system && query.cursor ? db`(last_activity_at < ${after} OR (last_activity_at = ${after} AND short_id > ${query.cursor}))` : db`true`
    }
    ORDER BY ${
      system
        ? query.short
          ? db`CASE WHEN short_id = ${query.selected ?? ""} THEN 0 ELSE 1 END, last_activity_at DESC, short_id`
          : db`last_activity_at DESC, short_id`
        : db`(archived_at IS NOT NULL), CASE WHEN archived_at IS NULL THEN last_activity_at END DESC,
      CASE WHEN archived_at IS NOT NULL THEN name END, short_id`
    } LIMIT ${pageLimit + 1}`;
  const page = rows.slice(0, pageLimit);
  // Candidate selection bounds both authorization and unread SQL. Never calculate
  // unread state for the whole directory just to choose a short refresh page.
  const visible = await visibleThreadPage(
    input,
    page.map((row) => ({ ...row, container_type: conversation?.resource_type, container_id: conversation?.resource_id })),
  );
  const states = await threadStates(
    db,
    input.accessSubject,
    conversationId,
    visible.map(({ row }) => row.id),
  );
  const latest = await db<MessageRow[]>`SELECT m.* FROM chat.threads t
    CROSS JOIN LATERAL (SELECT * FROM chat.messages WHERE conversation_id = ${conversationId}::uuid
      AND thread_id = t.id AND kind = 'text' AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1) m
    WHERE t.conversation_id = ${conversationId}::uuid AND t.id = ANY(${toPgUuidArray(visible.map(({ row }) => row.id))}::uuid[])
    UNION ALL
    (SELECT * FROM chat.messages WHERE conversation_id = ${conversationId}::uuid
      AND thread_id IS NULL AND kind = 'text' AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1)`;
  const views = await messageViews(db, latest, input.conversationId, input.accessSubject, input.locale);
  const previews = new Map(
    views.map((message) => [
      message.thread,
      {
        id: message.id,
        author: message.author,
        preview: messagePreview(message.body!, message.attachments, input.locale),
        createdAt: message.createdAt,
      },
    ]),
  );
  return {
    general: { unread: states.find((state) => state.id === null)!.unread, lastMessage: previews.get(null) ?? null },
    ...(system
      ? {
          nextCursor: query.short
            ? rows.length > inspectedThreadCount(input, page)
              ? ""
              : null
            : rows.length > inspectedThreadCount(input, page)
              ? (page[inspectedThreadCount(input, page) - 1]?.short_id ?? query.cursor ?? "")
              : null,
          ...(discussionIncomplete(input) ? { incomplete: true } : {}),
        }
      : {}),
    items: visible
      .filter(
        ({ row }) =>
          !system ||
          !query.short ||
          row.short_id === query.selected ||
          row.recent ||
          states.find((state) => state.id === row.id)!.unread > 0,
      )
      .map(({ row, resource }) => {
        const state = states.find((state) => state.id === row.id)!;
        return {
          ...(system && row.resource_type ? { following: row.following } : {}),
          id: row.short_id,
          name: resource?.title ?? row.name,
          description: resource ? (resource.context ?? null) : row.description,
          ...(row.resource_type ? { resource: projectResource(row, resource) } : {}),
          archived: row.archived_at !== null,
          unread: state.unread,
          read:
            state.last_read_seq === null && state.unread_from_seq === null
              ? null
              : {
                  lastReadSeq: state.last_read_seq === null ? null : Number(state.last_read_seq),
                  unreadFromSeq: state.unread_from_seq === null ? null : Number(state.unread_from_seq),
                },
          lastMessage: previews.get(row.short_id) ?? null,
          lastActivityAt: row.last_activity_at.toISOString(),
          createdAt: row.created_at.toISOString(),
        };
      })
      .filter(
        (thread) =>
          (!query.q || `${thread.name} ${thread.description ?? ""}`.toLocaleLowerCase().includes(query.q.toLocaleLowerCase())) &&
          (query.filter !== "done" || thread.resource?.done === true) &&
          (query.filter !== "open" || thread.resource?.done !== true) &&
          (query.filter !== "unread" || thread.unread > 0),
      ),
  };
};
const project = async (db: typeof sql, input: Input, conversation: ConversationRow, id: string) => {
  const row = (await projectList(db, input, conversation, id)).items.find((row) => row.id === id);
  if (!row) throw new Error("Thread projection has no thread");
  return row;
};
const publish = async (db: typeof sql, conversationId: string) => {
  // The collection also refetches summaries after a rename or archive.
  for (const prefix of ["c", "l"])
    await chatLive.publish(db, { key: `${prefix}:${conversationId}`, data: { type: "threads", conversationId } });
};
export const projectThreads = async (input: Input, conversation: ConversationRow, db: typeof sql) => {
  const admission = conversationAccess(input, "read");
  if (!admission.ok) return admission;
  if (conversation.short_id !== input.conversationId) return threadNotFound(input);
  if (!ThreadQuerySchema.safeParse(input.query ?? {}).success) return fail(err.badInput(messages(input).invalidInput));
  const selected = conversation.kind === "system" && !ThreadQuerySchema.parse(input.query ?? {}).short ? input.selectedThread : undefined;
  return ok(
    selected === "general"
      ? await projectList(db, input, conversation, undefined, RECENT_THREADS)
      : await projectList(db, input, conversation, selected),
  );
};
const read = async (input: Input, db: typeof sql) => {
  const allowed = await readConversation({ ...input, required: "read" }, db);
  return allowed.ok ? projectThreads(input, allowed.data, db) : allowed;
};
/** The chat's threads; inside a caller's transaction with `db`, for example the snapshot's. */
const list = async (input: Input, db?: typeof sql) => {
  const admission = conversationAccess(input, "read");
  if (!admission.ok) return admission;
  return db ? read(input, db) : sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", (transaction) => read(input, transaction));
};
type Created = { thread: z.infer<typeof ThreadSchema>; created: boolean };
const create = async (input: Input & { input: unknown }): Promise<Result<Created>> => {
  const admission = conversationAccess(input, "admin");
  if (!admission.ok) return admission;
  const parsed = CreateThreadSchema.safeParse(input.input);
  if (!parsed.success) return fail(err.badInput(messages(input).invalidInput));
  const result = await sql.begin(async (db): Promise<Result<Created>> => {
    await db`SELECT id FROM chat.conversations WHERE short_id = ${input.conversationId} FOR UPDATE`;
    const allowed = await readConversation({ ...input, required: "admin" }, db);
    if (!allowed.ok) return allowed;
    if (allowed.data.kind === "system") return fail(err.forbidden(messages(input).forbidden));
    const conversation = allowed.data;
    const self = subjectPrincipal(input.accessSubject);
    const { name, description, createKey } = parsed.data;
    const payload = JSON.stringify({ conversationId: conversation.id, name, description: description ?? null });
    if (createKey) {
      await db`SELECT pg_advisory_xact_lock(hashtextextended(${`chat.thread.create_intent:${self.type}:${self.id}:${createKey}`}, 0))`;
      const [retry] = await db<
        { short_id: string; same_payload: boolean }[]
      >`SELECT t.short_id, i.payload = ${payload}::jsonb AS same_payload
        FROM chat.thread_create_intents i JOIN chat.threads t ON t.id = i.thread_id
        WHERE i.principal_type = ${self.type}
          AND i.principal_id = ${self.id}::uuid AND i.create_key = ${createKey}::uuid`;
      if (retry)
        return retry.same_payload
          ? ok({ thread: await project(db, input, conversation, retry.short_id), created: false })
          : fail(err.conflict(messages(input).threadCreateIntentChanged));
    }
    const [channel] =
      await db`SELECT 1 FROM chat.conversation_access WHERE conversation_id = ${conversation.id}::uuid AND role = 'discoverable' LIMIT 1`;
    if (channel) return fail({ code: "THREADS_UNAVAILABLE", status: 409, message: messages(input).threadsUnavailable });
    const [duplicate] =
      await db`SELECT 1 FROM chat.threads WHERE conversation_id = ${conversation.id}::uuid AND lower(name) = lower(${name})`;
    if (duplicate) return fail({ code: "THREAD_NAME_TAKEN", status: 409, message: messages(input).threadNameTaken });
    const [count] = await db<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM chat.threads WHERE conversation_id = ${conversation.id}::uuid`;
    if (count!.count >= MAX_THREADS) return fail({ code: "THREAD_LIMIT", status: 409, message: messages(input).threadLimit });
    let row: ThreadRow | undefined;
    for (let attempt = 0; attempt < 10 && !row; attempt++) {
      [row] = await db<ThreadRow[]>`INSERT INTO chat.threads (short_id, conversation_id, name, description, created_by_type, created_by_id)
        VALUES (${crypto.common.readableId(6)}, ${conversation.id}::uuid, ${name}, ${description ?? null}, ${self.type}, ${self.id}::uuid)
        ON CONFLICT (short_id) DO NOTHING RETURNING *`;
    }
    if (!row) throw new Error("Thread ID could not be allocated");
    if (createKey)
      await db`INSERT INTO chat.thread_create_intents (principal_type, principal_id, conversation_id, create_key, payload, thread_id)
      VALUES (${self.type}, ${self.id}::uuid, ${conversation.id}::uuid, ${createKey}::uuid, ${payload}::jsonb, ${row.id}::uuid)`;
    await appendMessage(db, conversation, input, {
      kind: "system",
      system: { code: "thread_created", params: { thread: { id: row.short_id, name } } },
    });
    await publish(db, input.conversationId);
    return ok({ thread: await project(db, input, conversation, row.short_id), created: true });
  });
  if (result.ok && result.data.created) chatLive.wake();
  return result;
};
const update = async (input: Input & { threadId: string; input: unknown }) => {
  const admission = conversationAccess(input, "admin");
  if (!admission.ok) return admission;
  const parsed = UpdateThreadSchema.safeParse(input.input);
  if (!parsed.success || !ThreadIdSchema.safeParse(input.threadId).success) return fail(err.badInput(messages(input).invalidInput));
  const result = await sql.begin(async (db) => {
    await db`SELECT id FROM chat.conversations WHERE short_id = ${input.conversationId} FOR UPDATE`;
    const allowed = await readConversation({ ...input, required: "admin" }, db);
    if (!allowed.ok) return allowed;
    if (allowed.data.kind === "system") return fail(err.forbidden(messages(input).forbidden));
    const row = await findThread(db, allowed.data.id, input.threadId);
    if (!row) return threadNotFound(input);
    const { name, description, archived } = parsed.data;
    if (name !== undefined) {
      const [duplicate] = await db`SELECT 1 FROM chat.threads WHERE conversation_id = ${allowed.data.id}::uuid
        AND id <> ${row.id}::uuid AND lower(name) = lower(${name})`;
      if (duplicate) return fail({ code: "THREAD_NAME_TAKEN", status: 409, message: messages(input).threadNameTaken });
    }
    await db`UPDATE chat.threads SET name = ${name ?? row.name}, description = ${description === undefined ? row.description : description},
      archived_at = ${archived === undefined ? row.archived_at : archived ? (row.archived_at ?? new Date()) : null} WHERE id = ${row.id}::uuid`;
    // A new name shows as a quiet line in the thread, so its members know why it reads differently now.
    if (name !== undefined && name !== row.name)
      await appendMessage(db, allowed.data, input, {
        kind: "system",
        system: { code: "thread_renamed", params: { from: row.name, to: name } },
        threadId: row.id,
      });
    else await db`UPDATE chat.conversations SET rev = rev + 1, changed_rev = rev + 1 WHERE id = ${allowed.data.id}::uuid`;
    await publish(db, input.conversationId);
    return ok(await project(db, input, allowed.data, row.short_id));
  });
  if (result.ok) chatLive.wake();
  return result;
};
const forResource = async (input: Input & { input: unknown }): Promise<Result<Created>> => {
  const admission = conversationAccess(input, "write");
  if (!admission.ok) return admission;
  const parsed = ForResourceSchema.safeParse(input.input);
  if (!parsed.success || !ItemRefSchema.safeParse(parsed.data.ref).success) return fail(err.badInput(messages(input).invalidInput));
  const result = await sql.begin(async (db): Promise<Result<Created>> => {
    await db`SELECT id FROM chat.conversations WHERE short_id = ${input.conversationId} FOR UPDATE`;
    const allowed = await readConversation({ ...input, required: "write" }, db);
    if (!allowed.ok) return allowed;
    const c = allowed.data;
    if (c.kind !== "system") return fail(err.badInput(messages(input).invalidInput));
    const ref = parsed.data.ref;
    const resource = (await providerFor(input, ref.type, "item")) ? await readResource(input, ref) : null;
    if (!resource || resource.container?.ref.type !== c.resource_type || resource.container.ref.id !== c.resource_id)
      return threadNotFound(input);
    const [existing] = await db<ThreadRow[]>`SELECT * FROM chat.threads WHERE conversation_id = ${c.id}::uuid
      AND resource_type = ${ref.type} AND resource_id = ${ref.id}`;
    if (existing) return ok({ thread: await project(db, input, c, existing.short_id), created: false });
    const self = subjectPrincipal(input.accessSubject);
    let row: ThreadRow | undefined;
    for (let attempt = 0; attempt < 10 && !row; attempt++) {
      [row] = await db<ThreadRow[]>`INSERT INTO chat.threads
        (short_id, conversation_id, name, description, created_by_type, created_by_id, resource_type, resource_id)
        VALUES (${crypto.common.readableId(6)}, ${c.id}::uuid, ${Array.from(resource.title).slice(0, 80).join("")},
          ${resource.context == null ? null : Array.from(resource.context).slice(0, 80).join("")}, ${self.type}, ${self.id}::uuid, ${ref.type}, ${ref.id})
        ON CONFLICT (short_id) DO NOTHING RETURNING *`;
    }
    if (!row) throw new Error("Thread ID could not be allocated");
    await db`UPDATE chat.conversations SET rev = rev + 1, changed_rev = rev + 1 WHERE id = ${c.id}::uuid`;
    // Existing viewers have no item decision yet. This metadata-free container
    // hint prompts an authorized HTTP refresh; item payloads still use t:/s:.
    await publish(db, c.short_id);
    // No thread_created line: item metadata belongs to its owning application.
    for (const prefix of ["t", "s"])
      await chatLive.publish(db, { key: `${prefix}:${c.short_id}:${row.short_id}`, data: { type: "threads", conversationId: c.short_id } });
    return ok({ thread: await project(db, input, c, row.short_id), created: true });
  });
  if (result.ok && result.data.created) chatLive.wake();
  return result;
};
export const threads = { list, create, update, forResource };
