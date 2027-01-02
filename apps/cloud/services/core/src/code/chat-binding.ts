import { sql } from "@k2b/cloud";
import { chatsOfAskerSql, storedPersonChatAccessSql } from "@k2b/cloud/ai";
import { CODE_BOUND_CHAT_ID } from "@k2b/cloud/code";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, i18n, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { CHAT_OF_SHARED_AGENT, chatForCode, codeChatDestination, personalCodeRun } from "../ai-code-chat";
import { type CodeContext, CodeDataError, codePerson } from "./access";
import { CodeIdSchema } from "./contracts";
import { type CodeResourceContext, requireCodeView } from "./permissions";
import type { CodeRow } from "./store";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      chat_unbound: "This automation has no chat yet. Choose one on its page.",
      chat_unavailable: "This automation's chat is unavailable. Restore it or choose another chat on the automation's page.",
      chat_of_shared_agent:
        "Code writes only into chats of agents that belong to you alone. This chat belongs to a shared agent. Choose a chat of one of your own agents.",
    },
    de: {
      chat_unbound: "Diese Automation hat noch keinen Chat. Wähle einen auf ihrer Seite.",
      chat_unavailable:
        "Der Chat dieser Automation ist nicht verfügbar. Stelle ihn wieder her oder wähle auf ihrer Seite einen anderen Chat.",
      chat_of_shared_agent:
        "Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Wähle einen Chat eines deiner eigenen Agenten.",
    },
  },
});

type BindingRow = CodeRow & { chat_conversation_id: string | null; chat_binding_revision: number };
const revision = z.number().int().nonnegative().describe("Current revision from code.chat_binding.read.");
export const CodeChatBindingSchema = z.strictObject({
  codeId: CodeIdSchema,
  revision,
  canChange: z.boolean(),
  /** Whether the running version, or the newest one before any runs, writes with `chat.send` to this chat. */
  used: z.boolean(),
  chat: z
    .union([
      z.strictObject({
        state: z.literal("available"),
        id: z.string(),
        title: z.string(),
        href: z.string(),
      }),
      z.strictObject({
        state: z.literal("unavailable"),
        reason: z.literal("archived"),
        id: z.string().optional(),
        title: z.string().optional(),
      }),
      z.strictObject({ state: z.literal("unavailable"), reason: z.literal("deleted") }),
      z.strictObject({ state: z.literal("hidden") }),
    ])
    .nullable(),
});
export const codeChatBindingContracts = {
  read: { input: z.strictObject({ codeId: CodeIdSchema }), data: CodeChatBindingSchema },
  set: {
    input: z.strictObject({
      codeId: CodeIdSchema,
      chatId: z.string().min(1).max(200).describe("Short ID of your own active chat."),
      revision,
    }),
    data: CodeChatBindingSchema,
  },
};
export type CodeChatBinding = z.infer<typeof CodeChatBindingSchema>;

/** Code writes into its chat later and without a request, so the chat has to belong to an agent of its owner then. See `chatForCode()`. */
export const codeWritesThere = (owner: Parameters<typeof storedPersonChatAccessSql>[0]) =>
  storedPersonChatAccessSql(owner, { atLeast: "use", alias: "chat", ownAgentOnly: true });
/** Code that is created in a chat starts bound to it, or without a chat when it may not write there. Then its page asks for one. */
export async function firstChatOfCode(conversationId: string, owner: string): Promise<string | undefined> {
  const [chat] = await sql<{ id: string }[]>`SELECT chat.id FROM ai.conversations chat
    WHERE chat.id=${conversationId}::uuid AND ${codeWritesThere(owner)}`;
  return chat?.id;
}
export async function codeChatSchemaAvailable(db: SQL = sql): Promise<boolean> {
  const [row] = await db<{ available: boolean }[]>`SELECT to_regclass('ai.conversations') IS NOT NULL AS available`;
  return row?.available === true;
}
/**
 * The same predicate supplies attention, the Code page and Waiting for you. Alias c is the Code row. Synchronous on
 * purpose: a SQL fragment is thenable, so returning it from an async function would run it as a query of its own.
 */
export function codeChatMissingCondition(chatSchemaAvailable: boolean, db: SQL = sql) {
  const missing = chatSchemaAvailable
    ? db`NOT EXISTS(SELECT 1 FROM ai.conversations chat WHERE chat.id=c.chat_conversation_id
        AND chat.archived_at IS NULL AND ${codeWritesThere(sql`c.owner_user_id`)})`
    : db`TRUE`;
  return db`(c.owner_kind='person' AND ${codeUsesBoundChatCondition(db)} AND ${missing})`;
}
/** SQL form of `codeUsesBoundChat` (`bound-chat.ts`) for Code c: its running version, or its newest before one runs. */
export function codeUsesBoundChatCondition(db: SQL = sql) {
  return db`COALESCE((SELECT v.manifest->'permissions'
      @> '[{"operation":"core.ai.chat.send","target":{"type":"core.ai.chat","id":null}}]'::jsonb
    AND NOT v.manifest->'permissions' @> '[{"operation":"core.ai.chat.create"}]'::jsonb
    FROM code.versions v WHERE v.code_id=c.id
    ORDER BY (v.id=c.active_version_id) IS TRUE DESC,v.number DESC LIMIT 1),false)`;
}
export async function codeChatMissing(codeId: string, db: SQL = sql): Promise<boolean> {
  const condition = codeChatMissingCondition(await codeChatSchemaAvailable(db), db);
  const [row] = await db<{ missing: boolean }[]>`SELECT ${condition} AS missing FROM code.codes c WHERE c.id=${codeId}`;
  return row?.missing === true;
}
type BindingChat = { short_id: string; title: string; archived_at: Date | null };
/** With `shownTo` it is for somebody who sees the chat in the answer, so they have to read it as well. */
async function readBindingChat(
  row: Pick<BindingRow, "chat_conversation_id" | "owner_user_id">,
  chatSchemaAvailable: boolean,
  db: SQL,
  shownTo?: RequestAuthority,
): Promise<BindingChat | null> {
  if (!row.chat_conversation_id || !chatSchemaAvailable) return null;
  const [chat] = await db<BindingChat[]>`SELECT chat.short_id,chat.title,chat.archived_at FROM ai.conversations chat
    WHERE chat.id=${row.chat_conversation_id}::uuid AND ${codeWritesThere(row.owner_user_id)}
      AND ${shownTo ? chatsOfAskerSql(shownTo, { atLeast: "read", alias: "chat" }) : sql`TRUE`}`;
  return chat ?? null;
}
/** Internal data only. Callers must authorize Code access before exposing this projection. */
export async function readCodeChatBinding(codeId: string, db: SQL, shownTo?: RequestAuthority) {
  const [code] = await db<BindingRow[]>`SELECT * FROM code.codes WHERE id=${codeId}`;
  return code
    ? { code, chat: code.chat_conversation_id ? await readBindingChat(code, await codeChatSchemaAvailable(db), db, shownTo) : null }
    : null;
}
/**
 * Internal projection for the authenticated personal owner. The caller authorizes and probes schema availability.
 * `shownTo` sees the chat in the answer, so a chat that this request may not read is missing here too.
 * Names remain the canonical reader's responsibility. Unused, unbound or non-personal bindings cost no statement here.
 */
export async function codeChatReadModelState(
  code: Pick<BindingRow, "owner_kind" | "owner_user_id" | "chat_conversation_id">,
  options: { usesBoundChat: boolean; chatSchemaAvailable: boolean; shownTo: RequestAuthority },
  db: SQL = sql,
) {
  if (code.owner_kind !== "person" || !options.usesBoundChat) return { missing: false, target: null };
  if (!code.chat_conversation_id) return { missing: true, target: null };
  const found = await readBindingChat(code, options.chatSchemaAvailable, db, options.shownTo);
  const chat = found && !found.archived_at ? found : null;
  return { missing: !chat, target: chat ? { type: "core.ai.chat", id: chat.short_id } : null };
}
/** Resolve only within a current personal Code run; ordinary literal destinations keep their identity. */
export async function resolveCodeChatDestination(
  context: CapabilityExecutionContext,
  db: SQL,
): Promise<Result<{ chatId: string; binding: { codeId: string; revision: number } | null }>> {
  const destination = codeChatDestination(context);
  if (destination !== CODE_BOUND_CHAT_ID) return ok({ chatId: destination, binding: null });
  const run = personalCodeRun(context);
  if (!run) return fail(err.forbidden("A bound chat requires a personal Code run."));
  const [current] = await db<{ id: string }[]>`SELECT code.id FROM code.codes code JOIN code.runs run ON run.code_id=code.id
    WHERE run.id=${run.runId}::uuid AND run.version_id=${run.versionId}::uuid
    AND code.owner_kind='person' AND code.owner_user_id=${run.userId}::uuid
    AND (code.state='active' OR (code.state='paused' AND code.pause_reason='manual' AND run.trigger='path'))
    AND code.active_version_id=run.version_id AND run.state='running'`;
  if (!current) return fail(err.forbidden("The personal Code run is no longer current."));
  const binding = await readCodeChatBinding(current.id, db);
  if (!binding || binding.code.owner_kind !== "person" || binding.code.owner_user_id !== run.userId)
    return fail(err.forbidden("The personal Code owner changed."));
  const t = messages.resolve([context.locale ?? "en"]).t;
  if (!binding.code.chat_conversation_id) return fail({ code: "chat_unbound", status: 409, message: t.chat_unbound });
  if (!binding.chat || binding.chat.archived_at) return fail({ code: "chat_unavailable", status: 409, message: t.chat_unavailable });
  return ok({ chatId: binding.chat.short_id, binding: { codeId: current.id, revision: binding.code.chat_binding_revision } });
}
async function bindingRow(codeId: string, db: SQL) {
  const [row] = await db<BindingRow[]>`SELECT * FROM code.codes WHERE id=${codeId} FOR UPDATE`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return row;
}
export function requireCodeChatOwner(row: Pick<BindingRow, "owner_kind" | "owner_user_id">, context: CodeContext) {
  const user = codePerson(context, true);
  if (row.owner_kind !== "person" || row.owner_user_id !== user.id)
    throw new CodeDataError("FORBIDDEN", "Only the personal Code owner may change its chat.");
  return user;
}
async function presentBinding(row: BindingRow, context: CodeContext, db: SQL, loadedChat?: BindingChat | null): Promise<CodeChatBinding> {
  const canChange = row.owner_kind === "person" && row.owner_user_id === codePerson(context).id;
  // Only personal Code has a chat; whether it writes there decides if a list may name the chat or say it is missing.
  const [usage] =
    row.owner_kind === "person"
      ? await db<{ used: boolean }[]>`SELECT ${codeUsesBoundChatCondition(db)} AS used FROM code.codes c WHERE c.id=${row.id}`
      : [];
  const base = { codeId: row.id, revision: row.chat_binding_revision, canChange, used: usage?.used === true };
  if (!row.chat_conversation_id) return { ...base, chat: null };
  if (!canChange) return { ...base, chat: { state: "hidden" } };
  // Mutating callers already verified schema availability in this transaction; reads supply loadedChat.
  const chat = loadedChat === undefined ? await readBindingChat(row, true, db, context.authority) : loadedChat;
  if (!chat) return { ...base, chat: { state: "unavailable", reason: "deleted" } };
  if (chat.archived_at) return { ...base, chat: { state: "unavailable", reason: "archived", id: chat.short_id, title: chat.title } };
  return {
    ...base,
    chat: {
      state: "available",
      id: chat.short_id,
      title: chat.title,
      href: `/app/assistant?conversation=${encodeURIComponent(chat.short_id)}`,
    },
  };
}
export async function getCodeChatBinding(input: z.infer<typeof codeChatBindingContracts.read.input>, context: CodeResourceContext) {
  await requireCodeView(input.codeId, context);
  const binding = await readCodeChatBinding(input.codeId, sql, context.authority);
  if (!binding) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return presentBinding(binding.code, context, sql, binding.chat);
}
/** The chat that somebody chooses. Code writes there later, when nobody sits there, so the stored person must be enough too. */
async function chosenChat(chatId: string, userId: string, context: CodeContext, db: SQL) {
  const locale = context.locale ?? "en";
  const later = await chatForCode({ storedPersonId: userId }, chatId, db, locale, { lock: true });
  const chat = later.ok ? await chatForCode(context.authority, chatId, db, locale) : later;
  if (chat.ok) return chat.data;
  throw chat.error.code === CHAT_OF_SHARED_AGENT
    ? new CodeDataError("FORBIDDEN", messages.resolve([locale]).t.chat_of_shared_agent)
    : new CodeDataError("NOT_FOUND", "Chat not found.");
}
/** The Action transport retains idempotent responses; the revision serializes distinct requests and reviews. */
export async function reviewCodeChatBinding(input: z.infer<typeof codeChatBindingContracts.set.input>, context: CodeResourceContext) {
  await requireCodeView(input.codeId, context);
  return sql.begin(async (db) => {
    const row = await bindingRow(input.codeId, db);
    const user = requireCodeChatOwner(row, context);
    if (row.chat_binding_revision !== input.revision) throw new CodeDataError("CONFLICT", "Chat binding changed. Read it again.");
    if (!(await codeChatSchemaAvailable(db))) throw new CodeDataError("NOT_FOUND", "Chat not found.");
    return { row, chat: await chosenChat(input.chatId, user.id, context, db), user };
  });
}
export async function setCodeChatBinding(input: z.infer<typeof codeChatBindingContracts.set.input>, context: CodeResourceContext) {
  await requireCodeView(input.codeId, context);
  return sql.begin(async (db) => {
    const row = await bindingRow(input.codeId, db);
    const user = requireCodeChatOwner(row, context);
    if (row.chat_binding_revision !== input.revision) throw new CodeDataError("CONFLICT", "Chat binding changed. Read it again.");
    if (!(await codeChatSchemaAvailable(db))) throw new CodeDataError("NOT_FOUND", "Chat not found.");
    const chat = await chosenChat(input.chatId, user.id, context, db);
    const [updated] = await db<BindingRow[]>`UPDATE code.codes SET chat_conversation_id=${chat.id}::uuid,
      chat_binding_revision=chat_binding_revision+1 WHERE id=${input.codeId} RETURNING *`;
    if (!updated) throw new CodeDataError("NOT_FOUND", "Code not found.");
    await audit.record(
      {
        action: "core.code.chat_binding.changed",
        outcome: "allowed",
        actor: { userId: user.id },
        target: { type: "code", id: row.id },
        requestId: context.requestId,
        metadata: { before: row.chat_conversation_id, after: chat.id, revision: updated.chat_binding_revision },
      },
      db,
    );
    return presentBinding(updated, context, db);
  });
}
