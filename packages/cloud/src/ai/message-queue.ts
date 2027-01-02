import type { Message } from "@k2b/nessi";
import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import type { RequestAuthority, UserRequestActor } from "../server";
import { logger } from "../services/logging";
import { toPgTextArray } from "../services/postgres";
import { coreSettings } from "../services/settings/api";
import { isUnknownActionOutcome } from "./action-review";
import { chatCountsForPersonSql, personCounts, storedPersonChatAccessSql } from "./agents/chat-access";
import { aiChatAccessSubject } from "./assistant-models";
import { AiChatGone, chatsOfAskerSql, identityOfAsker, personOfRunSql } from "./chat-asker";
import { appendAiQueuedChatDone } from "./chat-done";
import {
  aiDraftTurnContent,
  aiDraftUploads,
  aiUploadPath,
  editAiDraftText,
  hasFormerProjectFile,
  namesFormerProjectFile,
  readAiDraftContent,
  type StoredAiDraftContentPart,
} from "./draft-content";
import { canonicalizeAiConversationAttachments } from "./file-context";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT } from "./files-store";
import { aiDraftContentProblem, aiInputToUserMessage, aiTurnInputToContent } from "./http";
import { queueUploads, unqueueUploads } from "./message-draft-files";
import { lockDraftPerson, returnIntoMessageDraft, takeMessageDraft } from "./message-drafts";
import { type AiOriginViewer, projectAiMessageOrigins } from "./message-origin";
import { assertNewMessageSend, recordMessageSend } from "./message-sends";
import { AiMessageQueueConflict } from "./queue-conflict";
import type { AiQueuedMessage, AiSendQueuedMessageResult } from "./queue-contracts";
import { AI_MESSAGE_QUEUE_LIMIT, AI_QUEUE_PROJECT_FILE_GONE, type AiStoredMessageOrigin } from "./queue-contracts";
import { aiQueueInterruptionContext, type InterruptedStep } from "./queue-interruption-context";
import {
  AI_QUEUE_RETRYABLE_ERRORS,
  AI_QUEUE_SWEEP_INTERVAL_MS,
  AI_QUEUED_START_TIMEOUT_MS,
  isAiQueueRetryableError,
  isQueuedAutomation,
  isQueuedByProgram,
  queuedMessageHoldsChat,
} from "./queue-waits";
import { queuedMessageRights, queuedMessageRightsSql } from "./queued-message-rights";
import { AiQuotaError, aiQuotas } from "./quotas";
import { aiNeutralizeQuoteMarkers } from "./quote-markers";
import { readAiSettingsState } from "./settings";
import { splitAiSourceContext } from "./source-context";
import { aiConversations } from "./store";
import { AiSenderRefused, currentAiSender } from "./stored-sender";
import { isAssistantChatTurn } from "./turn-policy";
import type { AiChatAsker, AiConversationDraft, AiConversationService, AiDraftContentPart, AiSettingsState } from "./types";
import { isAiSettingsError } from "./validate";
import { markAiWakeupMissed } from "./wakeup-store";

const log = logger("ai:message-queue");

/** Composer capacity agreed for the queue; automation places are counted separately below. */
export { AI_MESSAGE_QUEUE_LIMIT } from "./queue-contracts";
/** Separate from composer capacity: bound automation bursts without spending a person's slots. */
export const AUTOMATION_QUEUE_LIMIT = 32;
/** A scheduled source may leave one pending message; its next run must observe chat_busy. */
export const AUTOMATION_QUEUE_SOURCE_LIMIT = 1;
/** Operational breadth per drain, retained at 32 chats to bound serial transactions independently of queue capacity. */
const AI_QUEUE_SWEEP_CHAT_LIMIT = 32;

import { finishAiTurnAbort } from "./turn-abort";
import { AI_ACTION_BUDGET_MS } from "./turn-action-budget";
import { isQueueInterruptedResult, queuedClientInterruptionState } from "./turn-interruption";
import { mayWriteIntoAiTurn } from "./turn-writer";

export { migrateAiMessageQueue, migrateAiQueuedMessagesTable } from "./message-queue-migrate";
export { AiMessageQueueConflict } from "./queue-conflict";

export type QueuedChatSubmission = Parameters<AiConversationService["submitChatTurn"]>[0];
type Submission = QueuedChatSubmission;
export type ValidateQueuedChatStart = ((
  input: Submission,
  db: SQL,
  state: AiSettingsState | undefined,
  messageId: string,
) => Promise<Submission>) & {
  /** One scalar SQL expression over queued row q; wrapped because queries are thenable. */
  expiredReason?: () => Promise<{ expression: SQL.Query<unknown> }>;
};
export class AiQueuedChatStartError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/**
 * Whether the writer of a message may use the chat `chat`. The run works with the rights of its person, so nobody else asks
 * for it. Without an asker it is work that Cloud or an application does for the person of the run, and this person is asked as
 * a stored one. An account without a person never may, and a run that names nobody is not asked.
 */
const writerMaySql = ({ asker, runConfig }: Submission) => {
  const may = (who: AiChatAsker) => chatsOfAskerSql(who, { atLeast: "use", alias: "chat" });
  const subject = runConfig.accessSubject ?? aiChatAccessSubject(runConfig.actor);
  if (!subject) return asker ? may(asker) : sql`TRUE`;
  if (subject.type !== "user" || (asker && identityOfAsker(asker).userId !== subject.userId)) return sql`FALSE`;
  return may(asker ?? { storedPersonId: subject.userId });
};
/** Only what another part of Cloud sends names its writer and counts as automation. A program writes for its person. */
const automationSource = (writer: Submission["runConfig"]["writerOrigin"]) =>
  writer && writer.kind !== "person" ? `${writer.kind}:${writer.id}` : null;

/** The source of a row `q` that could not start: only automation keeps one. */
const sourceOfRefused = (db: SQL) => db`CASE WHEN ${isQueuedAutomation(db, "q")} THEN q.automation_source END`;
/**
 * Who wrote the queued row `row`. A program is named by the account that its key has now, because a key can move to an account of its
 * own. A key goes with its account. Then a message from before the keys had accounts of their own (its account has no
 * `access`) no longer says which one it was: the key itself stands for the writer, and no other program is named.
 */
const currentOrigin = (db: SQL, row = "q") => db`CASE WHEN ${isQueuedByProgram(db, row)} THEN jsonb_set(${db(row)}.origin, '{id}', COALESCE(
  (SELECT to_jsonb(sent_with.service_account_id) FROM auth.service_account_credentials sent_with
    WHERE sent_with.id = (${db(row)}.submission#>>'{runConfig,actor,credentialId}')::uuid),
  CASE WHEN NOT ${db(row)}.submission#>'{runConfig,actor,serviceAccount}' ? 'access'
    THEN NULLIF(${db(row)}.submission#>'{runConfig,actor,credentialId}', 'null'::jsonb) END,
  ${db(row)}.origin->'id')) ELSE ${db(row)}.origin END`;

const originForQueueActor = (
  actor: Submission["runConfig"]["actor"],
  /** The person for whom the chat counts, for a run that names nobody. */
  person: string | null,
): AiStoredMessageOrigin => {
  if (actor?.kind === "user") return { kind: "person", id: actor.user.id };
  if (actor) return { kind: "automation", id: actor.serviceAccount.id };
  if (!person) throw new AiMessageQueueConflict("A queue writer is required.");
  return { kind: "person", id: person };
};

/** The waiting messages of a chat, as `viewer` sees them. Without an `asker` nobody may do anything with them. */
export const listQueuedMessages = async (
  conversationId: string,
  { asker, ...viewer }: AiOriginViewer & { asker?: AiChatAsker } = {},
): Promise<Array<AiQueuedMessage & { failed: boolean }>> => {
  const rights = asker && queuedMessageRightsSql(asker);
  const rows = await sql<
    {
      id: string;
      content: StoredAiDraftContentPart[];
      error: string | null;
      status: string;
      origin: AiStoredMessageOrigin;
      author_user_id: string | null;
      created_at: Date;
      send_requested_at: Date | null;
      may_edit: boolean;
      may_send: boolean;
      may_remove: boolean;
    }[]
  >`
    SELECT queued.id, queued.content, queued.error, queued.status, ${currentOrigin(sql, "queued")} AS origin, queued.author_user_id, queued.created_at,
      queued.send_requested_at, ${rights?.mayEdit ?? sql`FALSE`} AS may_edit, ${rights?.maySend ?? sql`FALSE`} AS may_send,
      ${rights?.mayRemove ?? sql`FALSE`} AS may_remove
    FROM ai.queued_messages queued JOIN ai.conversations chat ON chat.id = queued.conversation_id
    WHERE chat.id = ${conversationId}::uuid
      AND ${queuedMessageHoldsChat(sql, "queued")} ORDER BY queued.position`;
  const origins = await projectAiMessageOrigins(
    rows.map((row) => row.origin),
    viewer,
  );
  return rows.map((row, index) => {
    const content = readAiDraftContent(row.content);
    // The file is gone already while the message waits, so its author reads that from the start and not only when its turn comes.
    const error = hasFormerProjectFile(row.content) ? AI_QUEUE_PROJECT_FILE_GONE : row.error;
    return {
      id: row.id,
      content,
      text: queuedText({ content, origin: row.origin }),
      origin: origins[index]!,
      state: row.send_requested_at ? "sending" : error ? "failed" : "pending",
      createdAt: new Date(row.created_at).toISOString(),
      authorIsViewer: Boolean(viewer.userId && row.author_user_id === viewer.userId),
      mayEdit: row.may_edit,
      maySend: row.may_send,
      mayRemove: row.may_remove,
      failed: Boolean(error),
      error,
      retrying: row.status === "pending" && error === "dispatch_failed",
    };
  });
};

/** What a queued entry says; one an automation or another chat wrote shows its instruction without its source data. */
const queuedText = (row: { content: AiDraftContentPart[]; origin: AiStoredMessageOrigin }) => {
  const text = row.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  return row.origin.kind === "person" ? text : splitAiSourceContext(text).text;
};

/** Durable receipt survives promotion and cancellation; absence from the queue is never proof of failure. */
export const queuedMessageReceipt = async (conversationId: string, id: string): Promise<AiSendQueuedMessageResult | null> => {
  const [row] = await sql<{ status: string; send_requested_at: Date | null; turn_id: string | null; error: string | null }[]>`
    SELECT q.status, q.send_requested_at, q.error, t.short_id AS turn_id FROM ai.queued_messages q
    LEFT JOIN ai.turns t ON t.id=q.submitted_turn_id WHERE q.id=${id}::uuid AND q.conversation_id=${conversationId}::uuid`;
  if (!row) return null;
  const state = row.status === "submitted" ? "submitted" : row.send_requested_at ? "sending" : "failed";
  // A failed send names its cause; a request that never arrived has none, so a client can tell the two apart.
  return {
    id,
    state,
    turnId: row.turn_id,
    ...(state === "failed" ? { error: row.error ?? (row.status === "cancelled" ? "cancelled" : null) } : {}),
  };
};

/** In the transaction of a caller who has asked who may use the chat and holds it, or in one of its own. */
const inTransaction = <T>(db: SQL | undefined, run: (tx: SQL) => Promise<T>): Promise<T> => (db ? run(db) : sql.begin(run));

/** One serialized request. An entry keeps its FIFO position even when explicitly sent ahead. */
export const requestQueuedMessageSendNow = async (conversationId: string, id: string, db?: SQL) =>
  inTransaction(db, async (tx) => {
    const [conversation] =
      await tx`SELECT id FROM ai.conversations WHERE id=${conversationId}::uuid AND archived_at IS NULL FOR NO KEY UPDATE`;
    if (!conversation) return null;
    const [entry] = await tx<{ status: string; send_requested_at: Date | null; automated: boolean; content: StoredAiDraftContentPart[] }[]>`
    SELECT status,send_requested_at,${isQueuedAutomation(tx)} AS automated,content FROM ai.queued_messages WHERE id=${id}::uuid AND conversation_id=${conversationId}::uuid`;
    if (!entry || entry.status === "cancelled" || (entry.status === "failed" && entry.automated)) return null;
    if (entry.status === "submitted" || entry.send_requested_at) return { interrupt: null };
    // It cannot start, so it must not stop the answer that runs now either.
    if (hasFormerProjectFile(entry.content)) {
      await tx`UPDATE ai.queued_messages SET status='failed',error=${AI_QUEUE_PROJECT_FILE_GONE} WHERE id=${id}::uuid`;
      return { interrupt: null };
    }
    const [other] = await tx`SELECT id FROM ai.queued_messages WHERE conversation_id=${conversationId}::uuid
    AND status IN ('pending','failed') AND send_requested_at IS NOT NULL`;
    if (other) throw new AiMessageQueueConflict("Another queued message is being sent.");
    const [active] = await tx<{ id: string }[]>`SELECT id FROM ai.turns WHERE conversation_id=${conversationId}::uuid
    AND NOT COALESCE(run_config ? 'background',false) AND status IN ('queued','running','waiting_for_action') FOR NO KEY UPDATE`;
    const [client] = active
      ? await tx<{ deadline: Date; call_ids: string[] }[]>`SELECT array_agg(p.call_id) AS call_ids, LEAST(t.deadline,
      min(p.created_at) + (${AI_ACTION_BUDGET_MS} * interval '1 millisecond')) AS deadline
    FROM ai.pending_actions p JOIN ai.turns t ON t.id=p.turn_id WHERE p.turn_id=${active.id}::uuid
    AND p.kind='client_tool' AND (p.status='pending' OR (p.status='resolved' AND NOT p.consumed_inline
      AND NOT EXISTS (SELECT 1 FROM ai.messages m WHERE m.loop_id=p.turn_id::text AND m.role='tool_result'
        AND m.message->>'callId'=regexp_replace(p.call_id,'-client-[0-9]+$','')))) GROUP BY t.deadline`
      : [];
    const interrupt = active
      ? await aiConversations.requestTurnAbort({ conversationId, turnId: active.id, reason: "queue_interrupt" }, { db: tx })
      : null;
    const steps = active
      ? await tx<{ call_id: string; tool_name: string; started: boolean }[]>`
    SELECT call_id,tool_name,started_at IS NOT NULL AS started FROM ai.tool_calls WHERE turn_id=${active.id}::uuid
    AND completed_at IS NULL ORDER BY started_at NULLS LAST,call_id`
      : [];
    await tx`UPDATE ai.queued_messages SET send_requested_at=clock_timestamp(), interrupted_turn_id=${active?.id ?? null}::uuid,
    interruption_deadline=${client?.deadline ?? null}, interruption_client_calls=${toPgTextArray(client?.call_ids)}::text[],
    interruption_steps=${JSON.stringify(steps.map((step) => ({ callId: step.call_id, name: step.tool_name, started: step.started })))}::text::jsonb,
    status='pending', error=NULL WHERE id=${id}::uuid`;
    return { interrupt: active && interrupt ? { turnId: active.id, request: interrupt, waitingForClient: Boolean(client) } : null };
  });

export const assertQueuedMessageQuota = async (conversationId: string, id: string): Promise<void> => {
  const [row] = await sql<{ submission: Submission }[]>`SELECT submission FROM ai.queued_messages
    WHERE id=${id}::uuid AND conversation_id=${conversationId}::uuid AND status IN ('pending','failed')`;
  if (!row) return;
  const subject = row.submission.runConfig.accessSubject ?? aiChatAccessSubject(row.submission.runConfig.actor);
  try {
    if (isAssistantChatTurn(row.submission.runConfig) && subject) await aiQuotas.assertAllowed(subject, row.submission.modelId);
  } catch (error) {
    if (error instanceof AiQuotaError)
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM ai.conversations WHERE id=${conversationId}::uuid FOR NO KEY UPDATE`;
        const [failed] = await tx<{ origin_kind: string }[]>`
          UPDATE ai.queued_messages q SET status='failed',error=${error.code},quota_checked_at=clock_timestamp(),
            automation_source=${sourceOfRefused(tx)}
          WHERE id=${id}::uuid AND conversation_id=${conversationId}::uuid AND status IN ('pending','failed') AND send_requested_at IS NULL
          RETURNING origin->>'kind' AS origin_kind`;
        if (failed?.origin_kind === "chat") await appendAiQueuedChatDone(id, tx);
      });
    throw error;
  }
};

/** Dedicated capability insertion never consumes the person's draft. */
export const enqueueAutomationChatMessage = (id: string, input: Submission, content: AiDraftContentPart[], db: SQL) => {
  if (input.draft) throw new AiMessageQueueConflict("A send cannot consume a draft.");
  return enqueueChatMessage(id, input, content, db);
};

/** Puts a message into the queue of a chat. Throws `AiChatGone` when its writer may not use the chat any more. */
export const enqueueChatMessage = async (id: string, input: Submission, content: AiDraftContentPart[], db?: SQL) => {
  const enqueue = async (tx: SQL) => {
    const [conversation] = await tx<{ person: string | null; archived: boolean }[]>`
    SELECT ${chatCountsForPersonSql("chat")} AS person, chat.archived_at IS NOT NULL AS archived FROM ai.conversations chat
    WHERE chat.id = ${input.conversationId}::uuid FOR UPDATE`;
    if (!conversation) throw new AiChatGone();
    if (conversation.archived) throw new AiMessageQueueConflict("Conversation not found.");
    if (input.sendKey) await assertNewMessageSend(input.conversationId, input.sendKey, tx);
    // A statement of its own after the lock: it sees a right that was taken away while this one waited.
    const [entry] = await tx<{ may_write: boolean; existing: boolean }[]>`SELECT ${writerMaySql(input)} AS may_write,
      EXISTS (SELECT 1 FROM ai.queued_messages WHERE id = ${id}::uuid AND conversation_id = chat.id) AS existing
      FROM ai.conversations chat WHERE chat.id = ${input.conversationId}::uuid`;
    if (!entry?.may_write) throw new AiChatGone();
    if (entry.existing) return;
    const draftOwner = input.draft && (await takeMessageDraft(tx, { ...input.draft, conversationId: input.conversationId }));
    const origin = input.runConfig.writerOrigin ?? originForQueueActor(input.runConfig.actor, conversation.person);
    const source = automationSource(input.runConfig.writerOrigin);
    const [count] = await tx<{ count: number; same_source: number }[]>`
      SELECT count(*)::int AS count,count(*) FILTER(WHERE automation_source=${source})::int AS same_source
      FROM ai.queued_messages q WHERE conversation_id=${input.conversationId}::uuid
        AND (CASE WHEN ${source}::text IS NULL THEN NOT ${isQueuedAutomation(tx, "q")} AND status IN ('pending','failed')
          ELSE ${isQueuedAutomation(tx, "q")} AND status='pending' END)`;
    if (
      source
        ? count!.count >= AUTOMATION_QUEUE_LIMIT || count!.same_source >= AUTOMATION_QUEUE_SOURCE_LIMIT
        : count!.count >= AI_MESSAGE_QUEUE_LIMIT
    )
      throw new AiMessageQueueConflict(
        source ? "The message queue has no free slot for this source." : `The message queue is full (${AI_MESSAGE_QUEUE_LIMIT} messages).`,
      );
    const [size] = await tx<
      { size: number }[]
    >`SELECT COALESCE(sum(f.size),0)::float8 AS size FROM ai.queued_message_files f JOIN ai.queued_messages q ON q.id = f.message_id WHERE q.conversation_id = ${input.conversationId}::uuid`;
    if (
      Number(size!.size) + (input.runConfig.files?.attached ?? []).reduce((sum, file) => sum + file.size, 0) >
      AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT
    )
      throw new AiMessageQueueConflict("Queued attachments exceed the conversation file budget.");
    const { draft: _draft, sendKey, uploads, asker: _asker, ...queued } = input;
    const submission = {
      ...queued,
      ...(uploads ? { uploads: { files: uploads.files } } : {}),
      runConfig: { ...queued.runConfig, writerOrigin: origin },
    };
    const author = origin?.kind === "person" ? origin.id : null;
    await tx`INSERT INTO ai.queued_messages(id, conversation_id, submission, content, origin, author_user_id, automation_source)
      VALUES (${id}::uuid, ${input.conversationId}::uuid, (${JSON.stringify(submission)}::text)::jsonb,
        (${JSON.stringify(content)}::text)::jsonb, (${JSON.stringify(origin)}::text)::jsonb, ${author}::uuid, ${source})`;
    if (uploads) {
      const userId = draftOwner ?? (await lockDraftPerson(uploads.authority ?? null, input.conversationId, tx));
      await queueUploads(tx, { conversationId: input.conversationId, userId }, id, uploads.files);
    }
    const uploadPaths = new Set(uploads?.files.map(aiUploadPath));
    for (const file of input.runConfig.files?.attached ?? []) {
      if (uploadPaths.has(file.path)) continue;
      const copied =
        await tx`INSERT INTO ai.queued_message_files(message_id,path,bytes,media_type,size,origin,dictation_recorded_at,updated_at,version)
      SELECT ${id}::uuid,path,bytes,media_type,size,origin,dictation_recorded_at,updated_at,version FROM ai.files
      WHERE conversation_id = ${input.conversationId}::uuid AND path = ${file.path} AND version = ${file.version ?? -1} RETURNING path`;
      if (!copied.length) throw new AiMessageQueueConflict("An attached file changed before the message was queued.");
    }
    if (sendKey) await recordMessageSend(tx, input.conversationId, sendKey, { queuedMessageId: id });
    await tx`UPDATE ai.conversations SET last_used_at = now(), done = CASE WHEN done IS TRUE THEN NULL ELSE done END, queue_held_at = CASE WHEN ${origin.kind === "person"} THEN NULL ELSE queue_held_at END WHERE id = ${input.conversationId}::uuid`;
  };
  return inTransaction(db, enqueue);
};

/** Retires a waiting entry and its files, which `rescue` can take before. The caller has locked the chat. */
const cancelQueuedMessage = async (tx: SQL, conversationId: string, id: string, rescue?: () => Promise<void>): Promise<boolean> => {
  const [cancelled] = await tx<{ origin_kind: string }[]>`UPDATE ai.queued_messages SET status = 'cancelled', error = NULL,
    revision = revision + 1, submission = ${retiredSubmission(tx)}, content = '[]'::jsonb
    WHERE id = ${id}::uuid AND conversation_id = ${conversationId}::uuid AND ${queuedMessageHoldsChat(tx)}
      AND NOT EXISTS (SELECT 1 FROM ai.queued_messages q WHERE q.conversation_id=${conversationId}::uuid AND q.send_requested_at IS NOT NULL AND q.status IN ('pending','failed'))
    RETURNING origin->>'kind' AS origin_kind`;
  if (!cancelled) return false;
  await rescue?.();
  await tx`DELETE FROM ai.queued_message_files WHERE message_id = ${id}::uuid`;
  if (cancelled.origin_kind === "chat") await appendAiQueuedChatDone(id, tx);
  return true;
};

/** Cancellation and retry share the conversation lock with promotion. */
export const updateQueuedMessage = async (conversationId: string, id: string, action: "cancel" | "retry", db?: SQL) => {
  const timeZone = action === "retry" ? (await coreSettings.get<string>("app.timezone")) || "UTC" : "UTC";
  return inTransaction(db, async (tx) => {
    await tx`SELECT id FROM ai.conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
    if (action === "cancel") return cancelQueuedMessage(tx, conversationId, id);
    const changed = await tx`UPDATE ai.queued_messages SET status = 'pending', error = NULL, revision=revision+1
    WHERE id = ${id}::uuid AND conversation_id = ${conversationId}::uuid AND ${queuedMessageHoldsChat(tx)}
      AND NOT ${isQueuedAutomation(tx)}
      AND (NOT (submission->'runConfig' ? 'codeOrigin')
        OR (created_at AT TIME ZONE ${timeZone})::date >= (clock_timestamp() AT TIME ZONE ${timeZone})::date)
      AND NOT EXISTS (SELECT 1 FROM ai.queued_messages q WHERE q.conversation_id=${conversationId}::uuid AND q.send_requested_at IS NOT NULL AND q.status IN ('pending','failed')) RETURNING id`;
    return Boolean(changed.length);
  });
};

/**
 * The paths of the files that the chat no longer has as the entry `id` carries them. A file that was deleted and added again
 * starts at the first version, so the content has to match too. The caller has locked the chat.
 */
const changedQueuedFiles = async (tx: SQL, conversationId: string, id: string): Promise<Set<string>> => {
  const rows = await tx<{ path: string }[]>`SELECT copy.path FROM ai.queued_message_files copy WHERE copy.message_id = ${id}::uuid
    AND NOT EXISTS (SELECT 1 FROM ai.files file WHERE file.conversation_id = ${conversationId}::uuid
      AND file.path = copy.path AND file.version = copy.version
      AND file.media_type = copy.media_type AND file.bytes = copy.bytes)`;
  return new Set(rows.map((row) => row.path));
};

/**
 * Takes a waiting message back: it leaves the queue and stands behind the draft of the person whose message it is, in the
 * same transaction, so its text is in one of the two places at any moment. What another chat or an alarm wrote for them comes
 * as the words that the queue shows. The draft only names a file of the chat, and the copy of the message goes: a file that is
 * another one by now stays out of the draft, and `missingFiles` names it. Null when the entry does not wait any more or is
 * somebody else's. Throws `AiMessageDraftError` for everybody who may not write in the chat.
 */
export const takeBackQueuedMessage = async (input: {
  authority: RequestAuthority;
  conversationId: string;
  id: string;
}): Promise<{ draft: AiConversationDraft; content: AiDraftContentPart[]; missingFiles: string[] } | null> =>
  sql.begin(async (tx) => {
    await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId}::uuid AND archived_at IS NULL FOR UPDATE`;
    // Before anything about the message: a chat that a person may not open answers like one that does not exist.
    const author = await lockDraftPerson(input.authority, input.conversationId, tx);
    const rights = await queuedMessageRights({ asker: input.authority, conversationId: input.conversationId, id: input.id }, tx);
    if (!rights?.mayEdit) return null;
    const [row] = await tx<{ content: StoredAiDraftContentPart[]; origin: AiStoredMessageOrigin; by_program: boolean }[]>`
      SELECT content, origin, ${isQueuedByProgram(tx)} AS by_program FROM ai.queued_messages
      WHERE id = ${input.id}::uuid AND conversation_id = ${input.conversationId}::uuid AND ${queuedMessageHoldsChat(tx)} FOR UPDATE`;
    if (!row) return null;
    const stored = readAiDraftContent(row.content);
    const content: AiDraftContentPart[] =
      row.origin.kind === "person" || row.by_program
        ? stored
        : [{ type: "text", text: queuedText({ content: stored, origin: row.origin }) }, ...stored.filter((part) => part.type !== "text")];
    const owner = { conversationId: input.conversationId, userId: author };
    const changedFiles = await changedQueuedFiles(tx, input.conversationId, input.id);
    const rescue = () => unqueueUploads(tx, owner, input.id, aiDraftUploads(content));
    if (!(await cancelQueuedMessage(tx, input.conversationId, input.id, rescue))) return null;
    const returned = await returnIntoMessageDraft(tx, { ...input, content, changedFiles, problem: aiDraftContentProblem });
    if ("problem" in returned) throw new AiQueuedMessageTooLarge(returned.problem);
    return { draft: returned.draft, content: returned.returned, missingFiles: returned.missingFiles };
  });

/** An edit that would break the bounds of one message; the person hears why and the queued message stays as it was. */
export class AiQueuedMessageTooLarge extends Error {}

/**
 * Edit only queued text; immutable attachments, checked quotes, and the independent composer draft stay intact. Text
 * from a source without a signed-in session restricts the queued turn; editing stays possible. Only the author may
 * edit, and the message keeps running as the actor that queued it, so `author` must also be allowed to write into it.
 */
export const editQueuedMessage = async (
  conversationId: string,
  id: string,
  text: string,
  source: { signedInSession: boolean; author: UserRequestActor },
  db?: SQL,
): Promise<"edited" | "not_found" | "forbidden"> =>
  inTransaction(db, async (tx) => {
    await tx`SELECT id FROM ai.conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
    const [row] = await tx<
      { submission: Submission; content: StoredAiDraftContentPart[]; error: string | null }[]
    >`SELECT submission, content, error FROM ai.queued_messages
    WHERE id = ${id}::uuid AND conversation_id = ${conversationId}::uuid AND status IN ('pending','failed')
      AND author_user_id=${source.author.user.id}::uuid
      AND NOT EXISTS (SELECT 1 FROM ai.queued_messages q WHERE q.conversation_id=${conversationId}::uuid AND q.send_requested_at IS NOT NULL AND q.status IN ('pending','failed')) FOR UPDATE`;
    if (!row) return "not_found";
    if (row.submission.runConfig.writerOrigin && row.submission.runConfig.writerOrigin.kind !== "person") return "not_found";
    if (!mayWriteIntoAiTurn(source.author, row.submission.runConfig.actor)) return "forbidden";
    // Typed text never passes for a quote; the edited message keeps the bounds of any message, quotes included.
    const content = editAiDraftText(readAiDraftContent(row.content), aiNeutralizeQuoteMarkers(text));
    const problem = aiDraftContentProblem(content);
    if (problem) throw new AiQueuedMessageTooLarge(problem);
    // The quotes stay as the server checked them when the message was queued.
    const parts = aiDraftTurnContent(content, row.submission.runConfig.quotes ?? []);
    const { message } = aiInputToUserMessage(aiTurnInputToContent({ content: parts }));
    const userMessage = canonicalizeAiConversationAttachments(message, row.submission.runConfig.files);
    if (userMessage.role !== "user") throw new Error("Queued message must be a user message.");
    const submission = {
      ...row.submission,
      userMessage,
      runConfig: {
        ...row.submission.runConfig,
        ...(source.signedInSession ? {} : { sourceRestricted: true as const }),
        input: userMessage.content,
        selectedSkillIds: [
          ...new Set(content.flatMap((part) => (part.type === "resource" && part.ref.type === "core.ai.skill" ? [part.ref.id] : []))),
        ],
      },
    };
    // The edited text holds the file of a former Project only as words. An edit made while the message still waited may
    // come from a page that never said so: a text that goes on naming the file stays here once and says why.
    const told = row.error === AI_QUEUE_PROJECT_FILE_GONE;
    const gone = !told && namesFormerProjectFile(row.content, text);
    await tx`UPDATE ai.queued_messages SET submission = (${JSON.stringify(submission)}::text)::jsonb,
    content = (${JSON.stringify(content)}::text)::jsonb, revision=revision+1,
    status = CASE WHEN ${gone} THEN 'failed' WHEN ${told} THEN 'pending' ELSE status END,
    error = CASE WHEN ${gone} THEN ${AI_QUEUE_PROJECT_FILE_GONE} WHEN ${told} THEN NULL ELSE error END WHERE id = ${id}::uuid`;
    return "edited";
  });

type QueuedInterruption = { id: string; conversation_id: string; interrupted_turn_id: string };

/** What a retired entry keeps: only its send receipt and initiator. */
const retiredSubmission = (db: SQL) =>
  db`CASE WHEN submission->'runConfig' ? 'send' THEN jsonb_build_object('runConfig',jsonb_build_object('send',submission#>'{runConfig,send}','turnTrigger',submission#>'{runConfig,turnTrigger}')) ELSE '{}'::jsonb END`;

/** Expired or invalid Code messages leave the queue even while something ahead of them blocks the chat;
 * otherwise one stuck chat would keep its owner's other Codes busy. One statement, bounded by the queue
 * limit; rows another dispatcher holds are left to it. */
const retireExpiredCodeStarts = async (
  expiredReason: NonNullable<ValidateQueuedChatStart["expiredReason"]>,
  conversationId: string | undefined,
) => {
  const { expression: reason } = await expiredReason();
  return sql<QueuedInterruption[]>`WITH expired AS (
      SELECT q.id, ${reason} AS reason FROM ai.queued_messages q
      WHERE q.status='pending' AND q.submission->'runConfig' ? 'codeOrigin' AND ${reason} IS NOT NULL
        AND (${conversationId ?? null}::uuid IS NULL OR q.conversation_id = ${conversationId ?? null}::uuid)
        AND NOT EXISTS (SELECT 1 FROM ai.turns t WHERE t.id=q.interrupted_turn_id AND q.send_requested_at IS NOT NULL AND t.status IN ('queued','running','waiting_for_action'))
      ORDER BY q.position LIMIT ${AUTOMATION_QUEUE_LIMIT} FOR UPDATE OF q SKIP LOCKED
    ), retired AS (
      UPDATE ai.queued_messages SET status='failed', error=expired.reason, send_requested_at=NULL, submission=${retiredSubmission(sql)}, content='[]'::jsonb
      FROM expired WHERE ai.queued_messages.id = expired.id RETURNING ai.queued_messages.id
    ), retired_files AS (
      DELETE FROM ai.queued_message_files f USING retired WHERE f.message_id = retired.id
    )
    -- Reuse the sweep's round trip for durable interruption recovery (DATA-13).
    SELECT id,conversation_id,interrupted_turn_id FROM ai.queued_messages WHERE status='pending'
      AND send_requested_at IS NOT NULL AND interrupted_turn_id IS NOT NULL
      AND (${conversationId ?? null}::uuid IS NULL OR conversation_id=${conversationId ?? null}::uuid)
    ORDER BY send_requested_at LIMIT ${AI_MESSAGE_QUEUE_LIMIT}`;
};

/** Reconcile durable effect receipts; never infer a successful interruption from a lost worker. */
export const reconcileQueuedInterruptions = async (conversationId?: string): Promise<void> => {
  const rows = await sql<QueuedInterruption[]>`
    SELECT id,conversation_id,interrupted_turn_id FROM ai.queued_messages WHERE status='pending'
    AND send_requested_at IS NOT NULL AND interrupted_turn_id IS NOT NULL
    AND (${conversationId ?? null}::uuid IS NULL OR conversation_id=${conversationId ?? null}::uuid)
    ORDER BY send_requested_at LIMIT ${AI_MESSAGE_QUEUE_LIMIT}`;
  await reconcileQueuedInterruptionRows(rows);
};

const reconcileQueuedInterruptionRows = async (rows: QueuedInterruption[]): Promise<void> => {
  for (const row of rows) {
    const ready = await sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id=${row.conversation_id}::uuid FOR NO KEY UPDATE`;
      const [entry] = await tx<
        { expired: boolean; expected_count: number; client_wait: boolean; steps: InterruptedStep[] }[]
      >`SELECT interruption_deadline < now() AS expired, COALESCE(cardinality(interruption_client_calls),0) AS expected_count, interruption_deadline IS NOT NULL AS client_wait, interruption_steps AS steps
        FROM ai.queued_messages WHERE id=${row.id}::uuid AND status='pending' AND send_requested_at IS NOT NULL FOR UPDATE`;
      if (!entry) return false;
      const [turn] = await tx<
        { ownerless: boolean }[]
      >`SELECT (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < now()) AS ownerless
        FROM ai.turns WHERE id=${row.interrupted_turn_id}::uuid AND cancellation_reason='queue_interrupt'
        AND status IN ('queued','running','waiting_for_action') FOR NO KEY UPDATE`;
      if (!turn) return false;
      const actions = await tx<
        { status: "pending" | "resolved" | "aborted"; resolved_event: import("@k2b/nessi").InboundEvent | null; late: boolean }[]
      >`
        SELECT p.status,p.resolved_event,p.resolved_at > q.interruption_deadline AS late
        FROM ai.pending_actions p JOIN ai.queued_messages q ON q.id=${row.id}::uuid
        WHERE p.turn_id=${row.interrupted_turn_id}::uuid AND p.call_id=ANY(q.interruption_client_calls) FOR UPDATE OF p`;
      let state: "waiting" | "confirmed" | "unconfirmed" = "waiting";
      if (entry.client_wait) {
        state = queuedClientInterruptionState({
          expectedCount: entry.expected_count,
          expired: entry.expired,
          actions: actions.map((action) => ({ status: action.status, resolvedEvent: action.resolved_event, late: action.late })),
        });
      } else if (turn.ownerless) {
        const results = await tx<{ message: Message }[]>`SELECT message FROM ai.messages
          WHERE loop_id=${row.interrupted_turn_id}::text AND role='tool_result'`;
        const outcomes = new Map(
          results.flatMap(({ message }) => (message.role === "tool_result" ? [[message.callId, message.result] as const] : [])),
        );
        state = (entry.steps ?? []).some((step) => {
          const result = outcomes.get(step.callId);
          return (
            step.started &&
            (!outcomes.has(step.callId) || isUnknownActionOutcome(result) || (isQueueInterruptedResult(result) && result.started))
          );
        })
          ? "unconfirmed"
          : "confirmed";
      }
      if (state === "unconfirmed") {
        const [failed] = await tx<{ origin_kind: string }[]>`
          UPDATE ai.queued_messages q SET status='failed',error='interruption_unconfirmed',send_requested_at=NULL,
          automation_source=${sourceOfRefused(tx)},
          interruption_deadline=NULL,interruption_client_calls=NULL,interrupted_turn_id=NULL,interruption_steps=NULL WHERE id=${row.id}::uuid
          RETURNING origin->>'kind' AS origin_kind`;
        await tx`UPDATE ai.turns SET cancel_requested_at=NULL,cancellation_reason=NULL WHERE id=${row.interrupted_turn_id}::uuid
          AND cancellation_reason='queue_interrupt'`;
        if (failed?.origin_kind === "chat") await appendAiQueuedChatDone(row.id, tx);
        return false;
      }
      return state === "confirmed" && turn.ownerless;
    });
    if (ready)
      await finishAiTurnAbort(
        { conversationId: row.conversation_id, turnId: row.interrupted_turn_id },
        { found: true, ownerless: true, status: "waiting_for_action" },
      );
  }
};

/** Lifecycle check before a live worker commits to stopping; control-message delivery is only a hint. */
export const readQueuedTurnInterruption = async (conversationId: string, turnId: string) => {
  const [entry] = await sql<
    {
      client_wait: boolean;
      expected_count: number;
      expired: boolean;
      actions: Parameters<typeof queuedClientInterruptionState>[0]["actions"];
    }[]
  >`SELECT q.interruption_deadline IS NOT NULL AS client_wait,
    COALESCE(cardinality(q.interruption_client_calls),0) AS expected_count,
    q.interruption_deadline < now() AS expired,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('status',p.status,'resolvedEvent',p.resolved_event,
      'late',p.resolved_at > q.interruption_deadline)), '[]'::jsonb)
      FROM ai.pending_actions p WHERE p.turn_id=t.id AND p.call_id=ANY(q.interruption_client_calls)) AS actions
    FROM ai.queued_messages q JOIN ai.turns t ON t.id=q.interrupted_turn_id
    WHERE q.conversation_id=${conversationId}::uuid AND t.id=${turnId}::uuid
      AND t.status IN ('queued','running','waiting_for_action')
      AND t.cancellation_reason='queue_interrupt' AND q.status='pending' AND q.send_requested_at IS NOT NULL`;
  if (!entry) return "withdrawn" as const;
  if (!entry.client_wait) return "confirmed" as const;
  return queuedClientInterruptionState({ expectedCount: entry.expected_count, expired: entry.expired, actions: entry.actions });
};

/** Read the current payload and revision under the chat lock; Send now only changes its priority. */
export const drainQueuedMessages = async (
  enqueue: (job: { conversationId: string; turnId: string }) => Promise<unknown>,
  conversationId?: string,
  validateStart?: ValidateQueuedChatStart,
) => {
  const interruptions = validateStart?.expiredReason
    ? await retireExpiredCodeStarts(validateStart.expiredReason, conversationId).catch((error) =>
        log.warn("Expired Code messages could not be retired", {
          code: "queue_expiry_failed",
          conversationId,
          error,
        }),
      )
    : undefined;
  if (interruptions) await reconcileQueuedInterruptionRows(interruptions);
  else await reconcileQueuedInterruptions(conversationId);
  // A refused message that an older Core marked as automation was hidden there, perhaps for long: the person starts it again.
  const chats = await sql<{ conversation_id: string; person: boolean }[]>`
    SELECT q.conversation_id,NOT ${isQueuedAutomation(sql, "q")} AS person FROM ai.queued_messages q JOIN ai.conversations c ON c.id=q.conversation_id
    WHERE (q.status='pending' OR (q.status='failed' AND q.automation_source IS NULL AND q.error IN ${sql([...AI_QUEUE_RETRYABLE_ERRORS])}))
      AND (q.error IS DISTINCT FROM 'dispatch_failed' OR q.quota_checked_at IS NULL
        OR q.quota_checked_at <= clock_timestamp() - (${AI_QUEUE_SWEEP_INTERVAL_MS} * interval '1 millisecond'))
      AND (${Boolean(validateStart)} OR NOT ${isQueuedAutomation(sql, "q")})
      AND (q.send_requested_at IS NOT NULL OR c.queue_held_at IS NULL)
      AND (${isQueuedAutomation(sql, "q")} OR c.archived_at IS NULL)
      AND (q.origin->>'kind' IS DISTINCT FROM 'wakeup' OR c.archived_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM ai.queued_messages earlier WHERE earlier.conversation_id=q.conversation_id
        AND ((earlier.send_requested_at IS NOT NULL AND q.send_requested_at IS NULL)
          OR ((earlier.send_requested_at IS NULL) = (q.send_requested_at IS NULL) AND earlier.position<q.position))
        AND ${queuedMessageHoldsChat(sql, "earlier")})
      AND (${conversationId ?? null}::uuid IS NULL OR q.conversation_id=${conversationId ?? null}::uuid)
      AND NOT EXISTS (SELECT 1 FROM ai.turns t WHERE t.conversation_id=q.conversation_id
        AND NOT COALESCE(t.run_config ? 'background',false) AND t.status IN ('queued','running','waiting_for_action'))
    ORDER BY q.send_requested_at NULLS LAST,q.quota_checked_at NULLS FIRST,q.position LIMIT ${AI_QUEUE_SWEEP_CHAT_LIMIT}`;
  for (const chat of chats) {
    // Composer settings use their normal cache; load the catalog snapshot before holding the chat lock.
    const personSettings = chat.person
      ? await readAiSettingsState().then(
          (state) => ({ state }),
          (error: unknown) => ({ error }),
        )
      : undefined;
    // At most the automation capacity can fail in one drain; person failures still stop FIFO.
    for (let remaining = AUTOMATION_QUEUE_LIMIT + 1; remaining > 0; remaining--) {
      const outcome = await sql
        .begin(async (tx) => {
          const [conversation] = await tx<{ archived_at: unknown; queue_held_at: Date | string | null }[]>`
          SELECT archived_at,queue_held_at FROM ai.conversations WHERE id=${chat.conversation_id}::uuid FOR UPDATE`;
          const [busy] = await tx`SELECT id FROM ai.turns WHERE conversation_id=${chat.conversation_id}::uuid
          AND NOT COALESCE(run_config ? 'background',false) AND status IN ('queued','running','waiting_for_action') LIMIT 1`;
          if (busy) return null;
          const [row] = await tx<
            {
              id: string;
              submission: Submission;
              content: StoredAiDraftContentPart[];
              revision: string;
              send_requested_at: Date | string | null;
              status: string;
              quota_checked_at: Date | null;
              created_at: Date;
              error: string | null;
              automated: boolean;
              marked: boolean;
              origin: AiStoredMessageOrigin;
              interrupted_turn_id: string | null;
              interruption_steps: InterruptedStep[] | null;
            }[]
          >`
          SELECT id,submission,content,revision::text,send_requested_at,status,error,${isQueuedAutomation(tx, "q")} AS automated,automation_source IS NOT NULL AS marked,quota_checked_at,created_at,${currentOrigin(tx)} AS origin,interrupted_turn_id,interruption_steps FROM ai.queued_messages q
          WHERE conversation_id=${chat.conversation_id}::uuid AND ${queuedMessageHoldsChat(tx, "q")}
          ORDER BY send_requested_at NULLS LAST, position LIMIT 1 FOR UPDATE`;
          if (!row || (row.status === "failed" && (row.marked || !isAiQueueRetryableError(row.error)))) return null;
          if (row.submission.runConfig?.wakeup && (!conversation || conversation.archived_at)) return null;
          if (conversation?.queue_held_at && !row.send_requested_at) return null;
          if (!row.automated && (!conversation || conversation.archived_at)) return null;
          // The person was asked for `use` with the request, so here it is enough that they still have the chat: in a private chat
          // nobody writes without a request, and the message would never start. A program writes for its person.
          const [author] = row.automated
            ? []
            : await tx<{ person: string | null; may: boolean; counts: boolean }[]>`
              SELECT author.person, ${storedPersonChatAccessSql(tx`author.person`, { atLeast: "read", alias: "c" })} AS may,
                ${personCounts(tx`author.person`)} AS counts
              FROM ai.queued_messages q JOIN ai.conversations c ON c.id=q.conversation_id
                CROSS JOIN LATERAL (SELECT COALESCE(q.author_user_id, ${personOfRunSql(tx`(q.submission->'runConfig')`)}) AS person) author
              WHERE q.id=${row.id}::uuid`;
          // Recheck the retry deadline after locking: another dispatcher may just have failed this head.
          let dispatchExpired = false;
          if (row.error === "dispatch_failed" && row.quota_checked_at) {
            const [retry] = await tx<{ due: boolean; expired: boolean }[]>`SELECT ${row.created_at}::timestamptz <=
              clock_timestamp() - (${AI_QUEUED_START_TIMEOUT_MS} * interval '1 millisecond') AS expired,
              ${row.quota_checked_at}::timestamptz <=
              clock_timestamp() - (${AI_QUEUE_SWEEP_INTERVAL_MS} * interval '1 millisecond') AS due`;
            dispatchExpired = retry!.expired;
            if (!retry!.due && !dispatchExpired) return null;
          }
          const needsSettings = isAssistantChatTurn(row.submission.runConfig) || Boolean(row.submission.runConfig.send);
          // If a different kind of head replaced the selected one, prefetch on the next sweep.
          if (!row.automated && needsSettings && !personSettings) return null;
          // Runtime startup/shutdown is not a permanent source refusal. Leave work for the next host sweep.
          if (row.automated && !validateStart) return null;
          try {
            // Reuse the queued-turn deadline; composer entries otherwise have no expiry.
            if (dispatchExpired) throw new AiQueuedChatStartError("dispatch_failed");
            // Its file is gone with the Project. The entry stays with its text until the person changes or removes it.
            if (hasFormerProjectFile(row.content)) throw new AiQueuedChatStartError(AI_QUEUE_PROJECT_FILE_GONE);
            // Savepoint prevents a failed submission from committing partial turn/message writes.
            const result = await tx.savepoint(async (attempt) => {
              let input = row.submission;
              if (row.automated && !input.runConfig.send) throw new AiQueuedChatStartError("source_restricted");
              if (!input.runConfig.send && input.runConfig.actor)
                input = {
                  ...input,
                  runConfig: {
                    ...input.runConfig,
                    actor: await currentAiSender(input.runConfig.actor, author?.person ?? null, attempt),
                  },
                };
              // Who may still send may have lost the chat. They see why, and only "try again" starts the message.
              if (!row.automated && !author?.may) {
                if (author?.counts) throw new AiQueuedChatStartError("chat_unavailable");
                throw new AiSenderRefused("sender_blocked");
              }
              if (!row.automated && needsSettings && personSettings && "error" in personSettings) throw personSettings.error;
              const state = !needsSettings
                ? undefined
                : row.automated
                  ? await readAiSettingsState(attempt)
                  : personSettings && "state" in personSettings
                    ? personSettings.state
                    : undefined;
              if (validateStart && input.runConfig.send) input = await validateStart(input, attempt, state, row.id);
              let systemPrompt = input.runConfig.systemPrompt;
              if (row.interrupted_turn_id) {
                const [messages, conversation, turn] = await Promise.all([
                  aiConversations.listTurnMessages({
                    conversationId: chat.conversation_id,
                    loopId: row.interrupted_turn_id,
                    includeCompacted: true,
                  }),
                  aiConversations.getConversationUnchecked({ conversationId: chat.conversation_id }),
                  aiConversations.getTurn({ conversationId: chat.conversation_id, turnId: row.interrupted_turn_id }),
                ]);
                systemPrompt = [
                  systemPrompt,
                  aiQueueInterruptionContext({
                    turnId: turn?.shortId ?? "",
                    messages,
                    steps: row.interruption_steps ?? [],
                    todoPlan: conversation?.todoPlan,
                    origin: row.origin,
                  }),
                ]
                  .filter(Boolean)
                  .join("\n\n");
              }
              // Keep the admitted source restriction, quotes, trigger, send receipt and Code reservation metadata.
              input = { ...input, runConfig: { ...input.runConfig, writerOrigin: row.origin, systemPrompt } };
              await attempt`UPDATE ai.queued_messages SET submission=(${JSON.stringify(input)}::text)::jsonb,
                origin=(${JSON.stringify(row.origin)}::text)::jsonb WHERE id=${row.id}::uuid`;
              input = { ...input, queuedMessageId: row.id, queuedMessageRevision: row.revision };
              const quotaSubject = input.runConfig.accessSubject ?? aiChatAccessSubject(input.runConfig.actor);
              if (isAssistantChatTurn(input.runConfig) && quotaSubject)
                await aiQuotas.assertAllowed(quotaSubject, input.modelId, state, attempt);
              await attempt`UPDATE ai.queued_messages SET status='pending',error=NULL WHERE id=${row.id}::uuid`;
              return aiConversations.submitChatTurn(input, attempt);
            });
            return { turnId: result.turn.id };
          } catch (error) {
            // The savepoint rolled back: lock contention, serialization retries and cancellation leave admission unchanged.
            if (typeof error === "object" && error !== null) {
              const sqlState = ["errno" in error ? String(error.errno) : "", "code" in error ? String(error.code) : ""].find((state) =>
                ["55P03", "40P01", "40001", "57014"].includes(state),
              );
              if (sqlState) {
                log.warn("Queued message start contended", {
                  code: "queue_start_contended",
                  conversationId: chat.conversation_id,
                  messageId: row.id,
                  sqlState,
                });
                return null;
              }
            }
            const reason = error instanceof Error ? error.message : String(error);
            if (reason === "Queued message is no longer ready." || reason.includes("idx_ai_turns_one_active_per_conversation")) return null;
            const code =
              error instanceof AiQuotaError || error instanceof AiQueuedChatStartError
                ? error.code
                : error instanceof AiSenderRefused
                  ? error.refusal
                  : isAiSettingsError(error)
                    ? error.aiError.code
                    : "dispatch_failed";
            const terminal = code !== "dispatch_failed" || error instanceof AiQueuedChatStartError;
            const retired = terminal && row.automated;
            await tx`UPDATE ai.queued_messages q SET status=${terminal ? "failed" : "pending"},error=${code},
              quota_checked_at=clock_timestamp(),revision=revision+1,
              send_requested_at=CASE WHEN ${terminal} THEN NULL ELSE send_requested_at END,
              automation_source=${sourceOfRefused(tx)},
              submission=CASE WHEN ${retired} THEN ${retiredSubmission(tx)} ELSE submission END,
              content=CASE WHEN ${retired} THEN '[]'::jsonb ELSE content END
              WHERE id=${row.id}::uuid`;
            if (terminal && row.origin?.kind === "chat") await appendAiQueuedChatDone(row.id, tx);
            if (terminal && row.submission.runConfig?.wakeup)
              await markAiWakeupMissed(
                chat.conversation_id,
                row.id,
                error instanceof AiQuotaError || code.startsWith("host_budget") ? "budget" : "access",
                row.submission.runConfig.locale ?? "en",
                tx,
              );
            if (retired) await tx`DELETE FROM ai.queued_message_files WHERE message_id=${row.id}::uuid`;
            log.warn("Queued message could not start", {
              conversationId: chat.conversation_id,
              messageId: row.id,
              code,
              retryExpired: dispatchExpired,
              errorType: error instanceof Error ? error.constructor.name : "unknown",
            });
            return retired ? { failed: true as const } : null;
          }
        })
        .catch((error: unknown) => {
          log.warn("Queued chat dispatch will be retried", {
            code: "dispatch_failed",
            conversationId: chat.conversation_id,
            errorType: error instanceof Error ? error.constructor.name : "unknown",
          });
          return null;
        });
      if (!outcome) break;
      const { turnId } = outcome;
      if (turnId !== undefined) {
        // A failed wake is recovered by the ordinary turn sweep; never fail an already committed admission.
        await enqueue({ conversationId: chat.conversation_id, turnId }).catch(() =>
          log.warn("Queued turn wake failed", { conversationId: chat.conversation_id, turnId }),
        );
        break;
      }
    }
  }
};
