import type { DoneReason, InboundEvent, LoopAggregate, Message, SessionStore, StoreEntry } from "@k2b/nessi";
import type { Usage } from "@k2b/nessi/ai";
import type { SQL } from "bun";
import { capabilityRequestHash } from "../capabilities/claims";
import { presentReview } from "../capabilities/legacy-review-view";
import { restoreReviewSnapshot, serializeReviewSnapshot } from "../capabilities/review-storage";
import { type CapabilityActionReviewPresentation, CapabilityActionReviewPresentationSchema } from "../contracts/capabilities";
import { sql } from "../runtime/clients";
import { withoutRequestSql } from "../runtime/request-sql";
import { logger } from "../services/logging";
import { escapeLikePattern, isUniqueViolation, toPgTextArray } from "../services/postgres";
import { AI_TOOL_CHECK_STALE_MS, type AiActionCheck, type AiStoredActionReview } from "./action-review";
import { appendAiChatDone, appendAiQueuedChatDone } from "./chat-done";
import { AiChoiceConflict, resolveAiChoice } from "./choices";
import { aiCodeDecisionContext } from "./code-review-turn";
import { conversationCreationOwnerFilter, conversationOwner, conversationOwnerFilter, conversationOwnerIds } from "./conversation-owner";
import { AiFormConflict, resolveAiForm } from "./forms";
import { AiMapSchema } from "./map-contracts";
import { assertInteractiveChatTurn } from "./retired-routines";

export { AI_TOOL_CHECK_STALE_MS };

import { AI_WEBSITE_APPROVAL_TOOL } from "./approvals";
import { projectSettledAiToolChecks } from "./capability-result";
import {
  type CapabilityMigrationHistoryRow,
  capabilityMigrationHistoryJoin,
  projectCapabilityMigrationError,
  projectMigratedCapabilityCalls,
} from "./capability-targets-history";
import { aiTurnErrorText } from "./chat/turn-error";
import { AI_MESSAGE_SEARCH_TEXT_MAX_CHARS, AI_SIDEBAR_CONVERSATIONS_MAX } from "./limits";
import { projectAiMaps } from "./map-store";
import { AI_MEMORY_LEARNING_DEFAULT_ENABLED } from "./prefs";
import type { AiTurnBlock } from "./protocol";
import { AiMessageQueueConflict } from "./queue-conflict";
import { AI_QUEUED_START_TIMEOUT_MS, queuedMessageHoldsChat } from "./queue-waits";
import { type AiMessageQuote, aiCheckedQuotesOnly } from "./quote-markers";
import { collectRecentSentResourceRefs, RECENT_SENT_CONVERSATION_SCAN_LIMIT, RECENT_SENT_MESSAGE_SCAN_LIMIT } from "./recent-sent-refs";
import { modelCapabilityMessage } from "./result-view";
import {
  compactCapabilityReview,
  compactReviewMapSql,
  compactReviewMetaSql,
  compactReviewSql,
  compactStoredReview,
  storedReviewWithContent,
} from "./review-content";
import { AiRunTimeout } from "./run-timeout";
import { withAiShortIdForDb } from "./short-id";
import { parseAiTodoPlan } from "./todo-contracts";
import { queuedClientInterruptionState } from "./turn-interruption";
import { activeTurnWaits } from "./turn-timing";
import { mayWriteIntoAiTurn } from "./turn-writer";
import type {
  AiConversation,
  AiConversationDraft,
  AiConversationOwner,
  AiConversationOwnerInput,
  AiConversationPage,
  AiConversationResourceOccurrence,
  AiConversationResourceRef,
  AiConversationService,
  AiConversationSource,
  AiConversationTimelineEntry,
  AiEnrichmentOverview,
  AiEnrichmentOverviewRun,
  AiEnrichmentRun,
  AiFrontendToolMode,
  AiPendingTurnAction,
  AiPendingTurnActionRecord,
  AiQuoteSourceRow,
  AiStoredMessage,
  AiToolPresentation,
  AiTurn,
  AiTurnClaim,
  AiTurnError,
  AiTurnRunConfig,
  AiTurnStatus,
  AiTurnSteer,
  AiTurnSweepResult,
  AiWebsiteReceipt,
} from "./types";

/**
 * Read issued inputs and their Cloud attribution/answers, including compacted history, in one query. Whatever settles
 * an input comes after it, so a reader of a page needs nothing from before the page's first message (`fromSeq`).
 */
const choiceMessageRows = (db: SQL, conversationId: string, fromSeq: number | null = null): Promise<MessageRow[]> => db<MessageRow[]>`
  WITH results AS (
    SELECT * FROM ai.messages WHERE conversation_id = ${conversationId}::uuid AND role = 'tool_result'
      AND (${fromSeq}::int IS NULL OR seq >= ${fromSeq}::int)
      AND jsonb_path_exists(message->'result'->'view', '$.** ? (@.kind == "Choice" || @.kind == "Form")')
  )
  SELECT * FROM results
  UNION ALL
  SELECT message.* FROM ai.messages message WHERE conversation_id = ${conversationId}::uuid
    AND ((role = 'user' AND (meta ? 'choice' OR meta ? 'form') AND (${fromSeq}::int IS NULL OR seq >= ${fromSeq}::int)) OR (role = 'assistant' AND EXISTS (
      SELECT 1 FROM results WHERE results.loop_id = message.loop_id
        AND message.meta->'toolPresentations' ? (results.message->>'callId')
    )))
  ORDER BY seq
`;

/**
 * What decides about one submission, read under the conversation's lock: the form's result with its call, and the
 * newest later form of the same app. The form's result holds its own answer, so nothing older is read. As in `viewForm`,
 * a form is a block of the view or of its sections; data inside a block, such as a table's row, never counts as one.
 */
const formMessageRows = (db: SQL, conversationId: string, source: { turnId: string; toolCallId: string }): Promise<MessageRow[]> =>
  db<MessageRow[]>`
  WITH source AS (
    SELECT result.id, result.seq, call.id AS call_id, call.meta->'toolPresentations'->${source.toolCallId}::text->>'appId' AS app_id
    FROM ai.messages result JOIN ai.messages call ON call.conversation_id = result.conversation_id AND call.loop_id = result.loop_id
      AND call.role = 'assistant' AND call.meta->'toolPresentations' ? ${source.toolCallId}::text
    WHERE result.conversation_id = ${conversationId}::uuid AND result.loop_id = ${source.turnId}::text AND result.role = 'tool_result'
      AND result.message->>'callId' = ${source.toolCallId}
  ), newer AS (
    SELECT result.id, call.id AS call_id
    FROM source JOIN ai.messages result ON result.conversation_id = ${conversationId}::uuid AND result.seq > source.seq
      AND result.role = 'tool_result' AND NOT COALESCE((result.message->>'isError')::boolean, false)
      AND EXISTS (
        WITH RECURSIVE blocks AS (
          SELECT block FROM jsonb_path_query(result.message->'result'->'view', '$.blocks[*]') block
          UNION ALL
          SELECT child FROM blocks, jsonb_path_query(blocks.block, '$ ? (@.kind == "Section").children[*]') child
        )
        SELECT 1 FROM blocks WHERE jsonb_path_exists(blocks.block, '$ ? (@.kind == "Form" && exists(@.then))')
      )
    JOIN ai.messages call ON call.conversation_id = result.conversation_id AND call.loop_id = result.loop_id AND call.role = 'assistant'
      AND call.meta->'toolPresentations'->(result.message->>'callId')->>'appId' = source.app_id
    ORDER BY result.seq DESC LIMIT 1
  )
  SELECT message.* FROM ai.messages message WHERE message.id IN (
    SELECT id FROM source UNION SELECT call_id FROM source UNION SELECT id FROM newer UNION SELECT call_id FROM newer
  )
  ORDER BY message.seq
`;

/** A queued turn this old without a claim is considered lost and re-enqueued by the sweep. */
const SWEEP_STALE_QUEUED_MS = 15_000;
const CONVERSATION_BM25_INDEX = "ai.conversations_search_bm25_idx";
const MESSAGE_BM25_INDEX = "ai.messages_search_bm25_idx";
const SEARCH_CAPABILITY_ERROR_CODES = new Set(["0A000", "42704", "42883", "55000"]);
const log = logger("ai:conversation-search");

/**
 * Marker texts of the owner's latest sent messages, newest first. The candidates carry no message bodies; only the
 * newest few are read for their resource markers.
 */
export const recentSentResourceMarkersQuery = (owner: string | AiConversationOwner) => sql<
  { conversation_id: string; short_id: string; created_at: Date | string; markers: string[] }[]
>`
      WITH conversations AS MATERIALIZED (
        SELECT id FROM ai.conversations
        WHERE ${conversationOwnerFilter({ owner: typeof owner === "string" ? { type: "user", userId: owner } : owner })} AND archived_at IS NULL
        ORDER BY updated_at DESC
        LIMIT ${RECENT_SENT_CONVERSATION_SCAN_LIMIT}
      ), recent_messages AS MATERIALIZED (
        SELECT candidate.id, candidate.conversation_id, candidate.created_at FROM conversations
        CROSS JOIN LATERAL (
          SELECT message.id, message.conversation_id, message.created_at
          FROM ai.messages message
          WHERE message.conversation_id = conversations.id
            AND message.role = 'user' AND message.kind = 'message'
            AND NOT (COALESCE(message.meta, '{}'::jsonb) ? 'scheduledTask')
            AND NOT (COALESCE(message.meta, '{}'::jsonb) ? 'agentMessage')
          ORDER BY message.seq DESC
          LIMIT ${RECENT_SENT_MESSAGE_SCAN_LIMIT}
        ) candidate
        ORDER BY candidate.created_at DESC, candidate.id DESC
        LIMIT ${RECENT_SENT_MESSAGE_SCAN_LIMIT}
      )
      SELECT recent_messages.conversation_id, sent.short_id, recent_messages.created_at,
             array_agg(part->>'text' ORDER BY ordinal) AS markers
      FROM recent_messages
      JOIN ai.messages sent ON sent.id = recent_messages.id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(sent.message->'content') = 'array' THEN sent.message->'content' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS content(part, ordinal)
      WHERE part->>'type' = 'text' AND ltrim(part->>'text') LIKE '[Attached Cloud resource %'
      GROUP BY recent_messages.id, recent_messages.conversation_id, sent.short_id, recent_messages.created_at
      ORDER BY recent_messages.created_at DESC, recent_messages.id DESC
    `;

type ConversationSearchBackend = "native" | "bm25";
let conversationSearchBackendPromise: Promise<ConversationSearchBackend> | null = null;

const detectConversationSearchBackend = async (): Promise<ConversationSearchBackend> => {
  const [row] = await sql<{ available: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_textsearch')
      AND EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_am am ON am.oid = c.relam
        WHERE c.oid = to_regclass(${CONVERSATION_BM25_INDEX}) AND am.amname = 'bm25'
      )
      AND EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_am am ON am.oid = c.relam
        WHERE c.oid = to_regclass(${MESSAGE_BM25_INDEX}) AND am.amname = 'bm25'
      ) AS available
  `;
  return row?.available ? "bm25" : "native";
};

const getConversationSearchBackend = (): Promise<ConversationSearchBackend> => {
  conversationSearchBackendPromise ??= withoutRequestSql(detectConversationSearchBackend).catch((error) => {
    log.warn("Conversation search backend detection failed; using native PostgreSQL FTS", {
      error,
    });
    return "native";
  });
  return conversationSearchBackendPromise;
};

const isSearchCapabilityError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && SEARCH_CAPABILITY_ERROR_CODES.has(String(error.code));

type ConversationRow = {
  activity?: AiConversation["activity"];
  id: string;
  short_id: string;
  title: string;
  title_source: string | null;
  place_type: string | null;
  place_id: string | null;
  place_title: string | null;
  description: string | null;
  description_source: string | null;
  keywords: string[] | null;
  pinned_at: Date | string | null;
  archived_at: Date | string | null;
  done: boolean | null;
  last_used_at: Date | string;
  is_done?: boolean;
  background_received_at?: Date | string | null;
  last_viewed_at: Date | string | null;
  latest_turn_status?: AiTurnStatus | null;
  latest_browser_pending?: boolean;
  latest_turn_error?: string | null;
  latest_turn_completed_at?: Date | string | null;
  latest_turn_short_id?: string | null;
  enrich_fail_count: number | null;
  project_id: string | null;
  draft_content: unknown;
  draft_revision: number | string;
  draft_updated_at: Date | string | null;
  created_by_user_id: string | null;
  created_by_service_account_id: string | null;
  launched_by_app_id: string | null;
  allowed_tools: string[] | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type CountRow = {
  total: number | string;
};

type EnrichmentRunRow = {
  id: string;
  conversation_id: string;
  conversation_title?: string;
  status: "ok" | "failed" | "skipped";
  trigger: "scheduled" | "manual";
  model_profile_id: string | null;
  mode: string | null;
  duration_ms: number | string | null;
  title_updated: boolean;
  keywords_count: number | string | null;
  error: string | null;
  created_at: Date | string;
};

type MessageRow = {
  id: string;
  short_id: string;
  conversation_id: string;
  seq: number;
  kind: "message" | "summary";
  message: unknown;
  loop_id: string | null;
  model_profile_id: string | null;
  provider_model: string | null;
  usage: unknown;
  stop_reason: string | null;
  loop_aggregate: unknown;
  loop_done_reason: DoneReason | null;
  compacted_at: Date | string | null;
  meta: unknown;
  feedback_rating: number | string | null;
  feedback_reasons: string[] | null;
  feedback_comment: string | null;
  feedback_updated_at: Date | string | null;
  created_at: Date | string;
};

type TurnRow = {
  deadline?: Date | string | null;
  run_budget_ms?: number | null;
  cancel_requested_at?: Date | string | null;
  cancellation_reason?: string | null;
  id: string;
  short_id: string;
  conversation_id: string;
  status: AiTurnStatus;
  attempt: number;
  model_profile_id: string | null;
  created_at: Date | string;
  completed_at: Date | string | null;
  error: string | null;
  run_config?: unknown;
  live_blocks?: unknown;
  live_seq?: number | string;
  lease_owner?: string | null;
  lease_expires_at?: Date | string | null;
};

type PendingActionRow = {
  review_digest?: string;
  approval_id: string | null;
  turn_id: string;
  conversation_id: string;
  call_id: string;
  kind: "approval" | "custom_approval" | "client_tool";
  status: "pending" | "resolved" | "aborted";
  tool_name: string;
  args: unknown;
  message: string | null;
  review: unknown | null;
  approval_scope: string;
  allow_always: boolean;
  allow_chat: boolean | null;
  remember_tool_name: string | null;
  frontend_mode: AiFrontendToolMode | null;
  resolved_event: unknown | null;
};

type TurnSteerRow = {
  id: string;
  conversation_id: string;
  turn_id: string;
  seq: number;
  client_request_id: string;
  text: string;
  status: "pending" | "consumed" | "discarded";
  message_id: string | null;
  created_at: Date | string;
  consumed_at: Date | string | null;
};

type ConversationResourceRefRow = {
  context: string | null;
  status: string | null;
  resource_type: string;
  resource_id: string;
  title: string | null;
  preview: string | null;
  icon: string | null;
  href: string | null;
  source_turn_id: string | null;
  source_call_id: string | null;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
};

type ConversationResourceOccurrenceRow = ConversationResourceRefRow & {
  conversation_short_id: string;
  conversation_title: string;
  conversation_updated_at: Date | string;
};

type ConversationSourceRow = {
  context: string | null;
  status: string | null;
  source_kind: AiConversationSource["kind"];
  source_key: string;
  title: string;
  preview: string | null;
  icon: string | null;
  href: string | null;
  path: string | null;
  media_type: string | null;
  size: number | string | null;
  resource_type: string | null;
  resource_id: string | null;
  occurrences: number | string;
  source_turn_id: string | null;
  source_call_id: string | null;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
};

type TimelineRow = {
  model_replacement: { kind: "model_replaced"; previousLabel: string; nextLabel: string } | null;
  id: string;
  seq: number;
  loop_id: string | null;
  user_preview: string | null;
  assistant_preview: string | null;
  is_steer: boolean;
  input_file_count: number | string | null;
  output_file_count: number | string | null;
  tool_count: number | string | null;
  created_at: Date | string;
};

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

const rowToConversationResourceRef = (row: ConversationResourceRefRow): AiConversationResourceRef => ({
  ref: { type: row.resource_type, id: row.resource_id },
  context: row.context,
  status: row.status,
  title: row.title,
  preview: row.preview,
  icon: row.icon,
  href: row.href,
  sourceTurnId: row.source_turn_id,
  sourceCallId: row.source_call_id,
  firstSeenAt: iso(row.first_seen_at),
  lastSeenAt: iso(row.last_seen_at),
});

type ResourceCursor = { at: string; type: string; id: string };
const encodeResourceCursor = (row: ConversationResourceRefRow & { cursor_at: string }): string =>
  encodeURIComponent(JSON.stringify({ at: row.cursor_at, type: row.resource_type, id: row.resource_id } satisfies ResourceCursor));
const encodeSourceCursor = (row: ConversationSourceRow & { cursor_at: string }): string =>
  encodeURIComponent(JSON.stringify({ at: row.cursor_at, type: row.source_kind, id: row.source_key } satisfies ResourceCursor));
const decodeResourceCursor = (value: string | undefined): ResourceCursor | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<ResourceCursor>;
    return typeof parsed.at === "string" &&
      !Number.isNaN(Date.parse(parsed.at)) &&
      typeof parsed.type === "string" &&
      typeof parsed.id === "string"
      ? { at: parsed.at, type: parsed.type, id: parsed.id }
      : null;
  } catch {
    return null;
  }
};

const rowToConversationResourceOccurrence = (row: ConversationResourceOccurrenceRow): AiConversationResourceOccurrence => ({
  ...rowToConversationResourceRef(row),
  chat: {
    shortId: row.conversation_short_id,
    title: row.conversation_title,
    updatedAt: iso(row.conversation_updated_at),
  },
});

const rowToConversationSource = (row: ConversationSourceRow): AiConversationSource => ({
  kind: row.source_kind,
  context: row.context,
  status: row.status,
  key: row.source_key,
  title: row.title,
  preview: row.preview,
  icon: row.icon || "ti ti-link",
  href: row.href,
  path: row.path,
  mediaType: row.media_type,
  size: row.size === null ? null : Number(row.size),
  ref: row.resource_type && row.resource_id ? { type: row.resource_type, id: row.resource_id } : null,
  occurrences: Number(row.occurrences),
  firstSeenAt: iso(row.first_seen_at),
  lastSeenAt: iso(row.last_seen_at),
  sourceTurnId: row.source_turn_id,
  sourceCallId: row.source_call_id,
  sourceMessageSeq: null,
});

type ResourceOccurrenceCursor = ResourceCursor & { chat: string };
const encodeResourceOccurrenceCursor = (row: ConversationResourceOccurrenceRow & { cursor_at: string }): string =>
  encodeURIComponent(
    JSON.stringify({
      at: row.cursor_at,
      type: row.resource_type,
      id: row.resource_id,
      chat: row.conversation_short_id,
    } satisfies ResourceOccurrenceCursor),
  );
const decodeResourceOccurrenceCursor = (value: string | undefined): ResourceOccurrenceCursor | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<ResourceOccurrenceCursor>;
    return typeof parsed.at === "string" &&
      !Number.isNaN(Date.parse(parsed.at)) &&
      typeof parsed.type === "string" &&
      typeof parsed.id === "string" &&
      typeof parsed.chat === "string"
      ? { at: parsed.at, type: parsed.type, id: parsed.id, chat: parsed.chat }
      : null;
  } catch {
    return null;
  }
};

const sanitizePagination = (input: { page: number; perPage: number }) => {
  const page = Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
  const perPage = Number.isInteger(input.perPage) && input.perPage > 0 ? Math.min(input.perPage, 100) : 20;
  return { page, perPage, offset: (page - 1) * perPage };
};

const searchPattern = (value: string | undefined): string | null => {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? `%${escapeLikePattern(trimmed)}%` : null;
};

const conversationSearchRank = (backend: ConversationSearchBackend, query: string) => {
  const pattern = `%${escapeLikePattern(query.toLowerCase())}%`;
  const exactBoost = sql`
    CASE
      WHEN LOWER(conversation.title) = LOWER(${query}) THEN 40
      WHEN LOWER(conversation.title) LIKE ${pattern} THEN 20
      WHEN LOWER(conversation.search_summary) LIKE ${pattern} THEN 8
      WHEN LOWER(conversation.description) LIKE ${pattern} THEN 4
      ELSE 0
    END
  `;
  if (backend === "bm25") {
    return sql`${exactBoost}
      - (conversation.search_text <@> to_bm25query(${query}, ${CONVERSATION_BM25_INDEX}))
      + COALESCE((
          SELECT MAX(-(message.search_text <@> to_bm25query(${query}, ${MESSAGE_BM25_INDEX})))
          FROM ai.messages message
          WHERE message.conversation_id = conversation.id AND message.search_text <> ''
        ), 0)`;
  }
  return sql`${exactBoost}
    + ts_rank_cd(conversation.search_document, websearch_to_tsquery('simple', ${query})) * 10
    + COALESCE((
        SELECT MAX(ts_rank_cd(message.search_document, websearch_to_tsquery('simple', ${query})))
        FROM ai.messages message
        WHERE message.conversation_id = conversation.id
      ), 0)`;
};

const withConversationSearchBackend = async <T>(
  query: string | null,
  run: (backend: ConversationSearchBackend) => Promise<T>,
): Promise<T> => {
  const backend = query ? await getConversationSearchBackend() : "native";
  try {
    return await run(backend);
  } catch (error) {
    if (backend !== "bm25" || !isSearchCapabilityError(error)) throw error;
    log.warn("Conversation BM25 query failed; falling back to native PostgreSQL FTS", {
      error,
    });
    conversationSearchBackendPromise = Promise.resolve("native");
    return run("native");
  }
};

const parseJsonValue = <T>(value: unknown): T => {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
};

const parseCapabilityActionReview = (value: unknown): CapabilityActionReviewPresentation | undefined => {
  if (value === null || value === undefined) return undefined;
  const raw = restoreReviewSnapshot(parseJsonValue(value));
  const presentation = presentReview(raw);
  if (presentation && typeof presentation === "object" && "editedFields" in presentation) {
    const { editedFields: _edited, ...rest } = presentation;
    return CapabilityActionReviewPresentationSchema.parse(rest);
  }
  const parsed = CapabilityActionReviewPresentationSchema.safeParse(presentation);
  return parsed.success ? parsed.data : undefined;
};

const fieldSource = (value: string | null): AiConversation["titleSource"] => (value === "auto" || value === "user" ? value : "default");

// Pins stay active; otherwise explicit choices win and automatic completion never hides pending work.
const effectiveDone = () => sql`(conversation.pinned_at IS NULL AND COALESCE(conversation.done,
  conversation.last_used_at <= now() - interval '7 days'
  AND NOT EXISTS (SELECT 1 FROM ai.turns active_turn
    WHERE active_turn.conversation_id = conversation.id
      AND NOT COALESCE(active_turn.run_config ? 'background', false)
      AND active_turn.status IN ('queued', 'running', 'waiting_for_action'))
  AND NOT EXISTS (SELECT 1 FROM ai.queued_messages pending WHERE pending.conversation_id = conversation.id AND ${queuedMessageHoldsChat(sql, "pending")})))`;

const browserWorkPending = () => sql`(
  latest.status = 'waiting_for_action'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(latest.live_blocks) = 'array' THEN latest.live_blocks ELSE '[]'::jsonb END) block
    WHERE block->>'kind' = 'tool' AND block->>'status' = 'awaiting_client' AND block->>'frontendMode' = 'client'
  )
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(latest.live_blocks) = 'array' THEN latest.live_blocks ELSE '[]'::jsonb END) block
    WHERE block->>'kind' = 'tool' AND (
      block->>'status' = 'awaiting_approval'
      OR (block->>'status' = 'awaiting_client' AND COALESCE(block->>'frontendMode', '') <> 'client')
    )
  )
)`;

const conversationRunStatus = (status: AiTurnStatus | null | undefined, browserPending = false): AiConversation["runStatus"] => {
  if (status === "queued") return "queued";
  if (status === "running") return "running";
  if (status === "waiting_for_action") return browserPending ? "waiting_for_browser" : "needs_attention";
  if (status === "failed") return "failed";
  return "idle";
};

// Bun SQL may return historical JSON payloads as string-encoded JSON.
const todoMessageJson = () => sql`(CASE WHEN jsonb_typeof(message) = 'string' THEN (message #>> '{}')::jsonb ELSE message END)`;
/** Both stores are read by name, so a column only one of them has cannot break the union. */
const turnMessageColumns = () => sql`id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id,
  provider_model, usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at, meta,
  feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at`;

const todoMetaJson = () => sql`(CASE WHEN jsonb_typeof(meta) = 'string' THEN (meta #>> '{}')::jsonb ELSE meta END)`;

/** Copies retain plans, reviews/checks and host facts so their display and model trust boundary stay the same. */
const copiedMessageMetaJson = () => sql`NULLIF(jsonb_strip_nulls(jsonb_build_object(
  'todoPlan', ${todoMetaJson()}->'todoPlan',
  'resultRef', ${todoMetaJson()}->'resultRef',
  'resultHidden', ${todoMetaJson()}->'resultHidden',
  'retainedSeqs', ${todoMetaJson()}->'retainedSeqs',
  'steerId', ${todoMetaJson()}->'steerId',
  'toolReviews', ${todoMetaJson()}->'toolReviews',
  'toolChecks', ${todoMetaJson()}->'toolChecks',
  'codeDecision', ${todoMetaJson()}->'codeDecision',
  'codeReviewStart', ${todoMetaJson()}->'codeReviewStart',
  'writerOrigin', ${todoMetaJson()}->'writerOrigin',
  'automationTurnStop', ${todoMetaJson()}->'automationTurnStop',
  'wakeupEvent', ${todoMetaJson()}->'wakeupEvent',
  'chatDone', ${todoMetaJson()}->'chatDone',
  'turnTrigger', ${todoMetaJson()}->'turnTrigger'
)), '{}'::jsonb)`;

// A summary can retain the original request and steering. When copying its active context, keep exactly
// those user rows too, still archived. The summary references rows in its own conversation only.
const copiedContext = (sourceId: string, through: number) => sql`(
  compacted_at IS NULL OR (role = 'user' AND seq IN (
    SELECT jsonb_array_elements_text(${todoMetaJson()}->'retainedSeqs')::int FROM ai.messages
    WHERE conversation_id = ${sourceId}::uuid AND kind = 'summary' AND compacted_at IS NULL AND seq <= ${through}
  ))
)`;

// A background result arriving during an interactive turn becomes context on the next turn.
const visibleToTurn = (turnId?: string) => sql`(
  NOT COALESCE(${todoMetaJson()} ?| ARRAY['wakeupEvent','chatDone'], false) AND (
  ${turnId ?? null}::text IS NULL OR NOT COALESCE(meta ?| ARRAY['scheduledTask','codeDecision'], false) OR seq < ALL (
    SELECT input_message.seq FROM ai.messages input_message
    WHERE input_message.loop_id = ${turnId ?? null} AND input_message.role = 'user'
  ))
)`;

const rowToConversation = (row: ConversationRow): AiConversation => ({
  place: row.place_type && row.place_id ? { ref: { type: row.place_type, id: row.place_id }, title: row.place_title ?? "" } : null,
  ...(row.activity ? { activity: row.activity } : {}),
  id: row.id,
  shortId: row.short_id,
  title: row.title,
  titleSource: fieldSource(row.title_source),
  description: row.description ?? "",
  descriptionSource: fieldSource(row.description_source),
  keywords: row.keywords ?? [],
  pinnedAt: row.pinned_at ? iso(row.pinned_at) : null,
  archivedAt: row.archived_at ? iso(row.archived_at) : null,
  done: row.done,
  isDone: row.pinned_at
    ? false
    : (row.is_done ??
      row.done ??
      (new Date(row.last_used_at).getTime() <= Date.now() - 7 * 86400000 &&
        !["queued", "running", "waiting_for_action"].includes(row.latest_turn_status ?? ""))),
  lastUsedAt: iso(row.last_used_at),
  runStatus: conversationRunStatus(row.latest_turn_status, row.latest_browser_pending),
  runError: row.latest_turn_status === "failed" ? row.latest_turn_error?.trim() || "Assistant response failed." : null,
  runTurnId: row.latest_turn_short_id ?? null,
  unreadCompletion:
    Boolean(
      row.background_received_at &&
        (!row.last_viewed_at || new Date(row.background_received_at).getTime() > new Date(row.last_viewed_at).getTime()),
    ) ||
    (row.latest_turn_status === "completed" &&
      Boolean(row.latest_turn_completed_at) &&
      (!row.last_viewed_at || new Date(row.latest_turn_completed_at!).getTime() > new Date(row.last_viewed_at).getTime())),
  projectId: row.project_id,
  draft: {
    content: parseJsonValue<AiConversationDraft["content"]>(row.draft_content ?? []),
    revision: Number(row.draft_revision ?? 0),
    updatedAt: row.draft_updated_at ? iso(row.draft_updated_at) : null,
  },
  createdByUserId: row.created_by_user_id,
  createdByServiceAccountId: row.created_by_service_account_id,
  launchedByAppId: row.launched_by_app_id,
  allowedTools: row.allowed_tools ?? null,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

const rowToEnrichmentRun = (row: EnrichmentRunRow): AiEnrichmentRun => ({
  id: row.id,
  conversationId: row.conversation_id,
  status: row.status,
  trigger: row.trigger,
  modelId: row.model_profile_id,
  mode: row.mode,
  durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
  titleUpdated: row.title_updated,
  keywordsCount: Number(row.keywords_count ?? 0),
  error: row.error,
  createdAt: iso(row.created_at),
});

const rowToEnrichmentOverviewRun = (row: EnrichmentRunRow): AiEnrichmentOverviewRun => ({
  ...rowToEnrichmentRun(row),
  conversationTitle: row.conversation_title ?? "",
});

const numberOrNull = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const intValue = (value: number | string | null | undefined): number => Math.max(0, Math.trunc(numberOrNull(value) ?? 0));

const rowToMessage = (row: MessageRow): AiStoredMessage => {
  const message = parseJsonValue<Message>(row.message);
  const meta = row.meta ? parseJsonValue<AiStoredMessage["meta"]>(row.meta) : null;
  if (meta?.toolReviews)
    meta.toolReviews = Object.fromEntries(
      Object.entries(meta.toolReviews).map(([callId, review]) => [
        callId,
        compactStoredReview(review, { conversationId: row.conversation_id, turnId: row.loop_id ?? "", callId }),
      ]),
    );
  return {
    id: row.id,
    shortId: row.short_id,
    conversationId: row.conversation_id,
    seq: row.seq,
    kind: row.kind,
    message,
    loopId: row.loop_id,
    modelId: row.model_profile_id,
    providerModel: row.provider_model,
    usage: row.usage ? parseJsonValue<Usage>(row.usage) : null,
    stopReason: row.stop_reason,
    loopAggregate: row.loop_aggregate ? parseJsonValue<LoopAggregate>(row.loop_aggregate) : null,
    loopDoneReason: row.loop_done_reason,
    compactedAt: row.compacted_at ? iso(row.compacted_at) : null,
    meta,
    feedback:
      Number(row.feedback_rating) === 1 || Number(row.feedback_rating) === -1
        ? {
            rating: Number(row.feedback_rating) === 1 ? "up" : "down",
            reasons: (row.feedback_reasons ?? []) as NonNullable<AiStoredMessage["feedback"]>["reasons"],
            comment: row.feedback_comment,
            updatedAt: iso(row.feedback_updated_at!),
          }
        : null,
    createdAt: iso(row.created_at),
  };
};

const rowToTurn = (row: TurnRow): AiTurn => {
  const config = row.run_config ? parseJsonValue<AiTurnRunConfig>(row.run_config) : null;
  return {
    ...(config && config.kind !== "compact" && config.codeOrigin ? { codeOrigin: config.codeOrigin } : {}),
    deadline: row.deadline ? iso(row.deadline) : null,
    runBudgetMs: row.run_budget_ms ?? null,
    cancelRequestedAt: row.cancel_requested_at ? iso(row.cancel_requested_at) : null,
    cancellationReason: row.cancellation_reason ?? null,
    id: row.id,
    shortId: row.short_id,
    conversationId: row.conversation_id,
    status: row.status,
    attempt: Number(row.attempt ?? 0),
    modelId: row.model_profile_id,
    createdAt: iso(row.created_at),
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    error: row.error,
  };
};

const rowToLiveBlocks = (row: TurnRow): AiTurnBlock[] => {
  if (!row.live_blocks) return [];
  const parsed = parseJsonValue<AiTurnBlock[]>(row.live_blocks);
  return Array.isArray(parsed)
    ? parsed.map((block) => {
        if (block.kind !== "tool") return block;
        const location = { conversationId: row.conversation_id, turnId: row.id, callId: block.callId };
        const review = block.review ? compactStoredReview(block.review, location) : undefined;
        const approvalReview = block.approval?.review ? parseCapabilityActionReview(block.approval.review) : undefined;
        return {
          ...block,
          ...(review ? { review } : {}),
          ...(block.approval
            ? { approval: { ...block.approval, ...(approvalReview ? { review: compactCapabilityReview(approvalReview, location) } : {}) } }
            : {}),
        };
      })
    : [];
};

const pendingActionToPublicEvent = (row: PendingActionRow): AiPendingTurnAction =>
  row.kind === "client_tool"
    ? {
        type: "frontend_tool",
        turnId: row.turn_id,
        conversationId: row.conversation_id,
        callId: row.call_id,
        name: row.tool_name,
        args: row.args,
        mode: row.frontend_mode ?? "client",
      }
    : {
        type: "approval_request",
        requestId: row.approval_id ?? undefined,
        digest: row.review_digest ?? undefined,
        turnId: row.turn_id,
        conversationId: row.conversation_id,
        callId: row.call_id,
        name: row.tool_name,
        args: row.args,
        message: row.message ?? undefined,
        review: (() => {
          const review = parseCapabilityActionReview(row.review);
          return review
            ? compactCapabilityReview(review, {
                conversationId: row.conversation_id,
                turnId: row.turn_id,
                callId: row.kind === "custom_approval" ? row.call_id.replace(/-approval-[0-9]+$/, "") : row.call_id,
              })
            : undefined;
        })(),
        allowAlways: row.allow_always,
        allowChat: row.allow_always || row.allow_chat === true,
        ...(row.remember_tool_name === AI_WEBSITE_APPROVAL_TOOL ? { website: row.approval_scope } : {}),
      };

const rowToPendingActionRecord = (row: PendingActionRow): AiPendingTurnActionRecord => ({
  approvalId: row.approval_id ?? undefined,
  digest: row.review_digest ?? undefined,
  turnId: row.turn_id,
  conversationId: row.conversation_id,
  callId: row.call_id,
  kind: row.kind,
  status: row.status,
  name: row.tool_name,
  args: row.args,
  message: row.message ?? undefined,
  review: (() => {
    const review = parseCapabilityActionReview(row.review);
    return review
      ? compactCapabilityReview(review, {
          conversationId: row.conversation_id,
          turnId: row.turn_id,
          callId: row.kind === "custom_approval" ? row.call_id.replace(/-approval-[0-9]+$/, "") : row.call_id,
        })
      : undefined;
  })(),
  approvalScope: row.approval_scope,
  allowAlways: row.allow_always,
  allowChat: row.allow_always || row.allow_chat === true,
  ...(row.remember_tool_name ? { rememberToolName: row.remember_tool_name } : {}),
  frontendMode: row.frontend_mode ?? undefined,
  resolvedEvent: row.resolved_event ? parseJsonValue<InboundEvent>(row.resolved_event) : null,
});

const rowToTurnSteer = (row: TurnSteerRow): AiTurnSteer => ({
  id: row.id,
  conversationId: row.conversation_id,
  turnId: row.turn_id,
  seq: Number(row.seq),
  clientRequestId: row.client_request_id,
  text: row.text,
  status: row.status,
  messageId: row.message_id,
  createdAt: iso(row.created_at),
  consumedAt: row.consumed_at ? iso(row.consumed_at) : null,
});

const boundedMs = (value: number, fallback: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), min), max);
};

const loadConversationSummary = async (
  input: Partial<AiConversationOwnerInput> & {
    conversationId?: string;
    shortId?: string;
    archived?: boolean;
  },
): Promise<AiConversation | null> => {
  const rows = await sql<ConversationRow[]>`
    SELECT
      conversation.*,
      ${effectiveDone()} AS is_done,
      latest.status AS latest_turn_status,
      ${browserWorkPending()} AS latest_browser_pending,
      latest.error AS latest_turn_error,
      latest.completed_at AS latest_turn_completed_at, latest.short_id AS latest_turn_short_id
    FROM ai.conversations conversation
    LEFT JOIN LATERAL (
      SELECT short_id, status, error, completed_at, live_blocks
      FROM ai.turns
      WHERE conversation_id = conversation.id AND NOT COALESCE(run_config ? 'background', false)
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON TRUE
    WHERE (${input.conversationId ?? null}::uuid IS NULL OR conversation.id = ${input.conversationId ?? null}::uuid)
      AND (${input.shortId ?? null}::text IS NULL OR conversation.short_id = ${input.shortId ?? null})
      AND ${conversationOwnerFilter(input, "conversation", true)}
      AND (${Boolean(input.archived)}::boolean = (conversation.archived_at IS NOT NULL))
    LIMIT 1
  `;
  if (!rows[0]) return null;
  const plans = await sql<{ seq: number; plan: unknown }[]>`
    SELECT seq, CASE WHEN role = 'tool_result' THEN ${todoMessageJson()}->'result' ELSE ${todoMetaJson()}->'todoPlan' END AS plan
    FROM ai.messages WHERE conversation_id = ${rows[0].id}
      AND ((role = 'tool_result' AND ${todoMessageJson()}->>'name' = 'todo_write' AND COALESCE(${todoMessageJson()}->>'isError','false') = 'false') OR ${todoMetaJson()} ? 'todoPlan')
    ORDER BY seq DESC, id DESC LIMIT 1
  `;
  const plan = parseAiTodoPlan(plans[0]?.plan);
  return { ...rowToConversation(rows[0]), ...(plan ? { todoPlan: { seq: Number(plans[0]!.seq), todos: plan.todos } } : {}) };
};

const firstText = (message: Message): string => {
  if (message.role !== "user") return "";
  const part = message.content.find(
    (entry): entry is string | { type: "text"; text: string } => typeof entry === "string" || entry.type === "text",
  );
  if (!part) return "";
  const text = typeof part === "string" ? part : part.text;
  return text.trim().replace(/\s+/g, " ").slice(0, 80);
};

const messageColumns = (message: Message) => ({
  usage: message.role === "assistant" ? (message.usage ?? null) : null,
  providerModel: message.role === "assistant" ? (message.model ?? null) : null,
  stopReason: message.role === "assistant" ? (message.stopReason ?? null) : null,
});

const messageSearchText = (message: Message): string => {
  if (message.role === "tool_result") return "";
  const text = message.content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.type === "text") return part.text;
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
  return text.slice(0, AI_MESSAGE_SEARCH_TEXT_MAX_CHARS);
};

/**
 * An ended turn uses no further approval: cancel its open questions and the turn's own approvals that no call used.
 * Linked chat-code decisions follow the same lifecycle; consumed approvals remain execution evidence.
 */
const cancelTurnApprovals = async (db: typeof sql, turnId: string): Promise<void> => {
  await db`
    UPDATE approvals.requests SET status = 'cancelled'
    WHERE id IN (SELECT approval_id FROM ai.pending_actions WHERE turn_id = ${turnId} AND approval_id IS NOT NULL)
      AND (status = 'pending' OR (status = 'approved' AND requester_kind = 'assistant_turn'))
  `;
};

/**
 * Record how a turn ended on its messages when its loop could not record it: a stop while an approval waits, a run
 * time limit, or a turn the sweep finalizes. History reads the ending from the last assistant message, so such a turn
 * never looks finished. A failure replaces the `aborted` that a loop cut off by its run time limit recorded, so the
 * limit never looks like a user stop. A call the user approved that never returned keeps its approval in history, and
 * one whose approval still waited records that the approval expired, so history shows it as not run. A failure's
 * reason goes to the turn's last message, also when that is the user's own, so history can say why the turn failed and
 * what to do next.
 */
const recordTurnEnd = async (
  db: typeof sql,
  input: { conversationId: string; turnId: string; reason: "aborted" | "error"; turnError?: AiTurnError | null },
): Promise<void> => {
  const replaces = input.reason === "error" ? "aborted" : null;
  for (const table of ["ai.messages"]) {
    if (input.reason === "aborted")
      await db`UPDATE ${db(table)} SET meta=COALESCE(meta,'{}'::jsonb) || '{"queueInterrupted":true}'::jsonb
      WHERE id=(SELECT id FROM ${db(table)} WHERE conversation_id=${input.conversationId}::uuid AND loop_id=${input.turnId}::text ORDER BY seq DESC LIMIT 1)
      AND EXISTS (SELECT 1 FROM ai.turns WHERE id=${input.turnId}::uuid AND cancellation_reason='queue_interrupt')`;
    if (input.turnError) {
      await db`
        UPDATE ${db(table)}
        SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('turnError', ${JSON.stringify(input.turnError)}::text::jsonb)
        WHERE id = (
          SELECT id
          FROM ${db(table)}
          WHERE conversation_id = ${input.conversationId}
            AND loop_id = ${input.turnId}::text
            AND kind = 'message'
          ORDER BY seq DESC
          LIMIT 1
        )
      `;
    }
    await db`
      UPDATE ${db(table)}
      SET loop_done_reason = ${input.reason}
      WHERE id = (
        SELECT id
        FROM ${db(table)}
        WHERE conversation_id = ${input.conversationId}
          AND loop_id = ${input.turnId}::text
          AND compacted_at IS NULL
          AND kind = 'message'
          AND role = 'assistant'
        ORDER BY seq DESC
        LIMIT 1
      )
        AND (loop_done_reason IS NULL OR loop_done_reason = ${replaces}::text)
    `;
    // An approved call without a result keeps the decision on the message that holds the call; an approval nobody
    // answered is recorded as expired. A custom approval belongs to the call that asked for it, and one approved request
    // of that call outweighs a later one that expired.
    await db`
      UPDATE ${db(table)} target
      SET meta = jsonb_set(
        COALESCE(target.meta, '{}'::jsonb),
        '{toolOutcomes}',
        COALESCE(target.meta->'toolOutcomes', '{}'::jsonb) || outcomes.value
      )
      FROM (
        SELECT message.id, jsonb_object_agg(decided.call_id, decided.outcome) AS value
        FROM (
          SELECT
            CASE
              WHEN action.kind = 'custom_approval' THEN COALESCE(substring(action.call_id FROM '^(.*)-approval-[0-9]+$'), action.call_id)
              ELSE action.call_id
            END AS call_id,
            CASE WHEN bool_or(action.resolved_event IS NOT NULL) THEN 'approved' ELSE 'expired' END AS outcome
          FROM ai.pending_actions action
          WHERE action.turn_id = ${input.turnId}
            AND action.kind IN ('approval', 'custom_approval')
            AND (
              action.resolved_event IS NULL
              OR (action.resolved_event->>'type' = 'approval_response' AND action.resolved_event->>'approved' = 'true')
            )
          GROUP BY 1
        ) decided
        JOIN ${db(table)} message
          ON message.conversation_id = ${input.conversationId}
          AND message.loop_id = ${input.turnId}::text
          AND message.role = 'assistant'
          AND message.message->'content' @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', decided.call_id))
        WHERE NOT EXISTS (
          SELECT 1
          FROM ${db(table)} result
          WHERE result.conversation_id = ${input.conversationId}
            AND result.loop_id = ${input.turnId}::text
            AND result.role = 'tool_result'
            AND result.message->>'callId' = decided.call_id
        )
        GROUP BY message.id
      ) outcomes
      WHERE target.id = outcomes.id
    `;
  }
};

/**
 * Records requests a website approval let through on the assistant message that holds the tool call, as each one
 * goes out, so the chat keeps every receipt whether the call succeeds, fails, or its turn stops. Website approvals
 * apply only to interactive chats, whose messages live in `ai.messages`. A receipt with a known index replaces itself.
 */
export const recordAiWebsiteReceipts = async (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  receipts: AiWebsiteReceipt[];
}): Promise<void> => {
  if (!input.receipts.length) return;
  const receipts = Object.fromEntries(input.receipts.map(({ index, method, url }) => [String(index), { method, url }]));
  await sql`
    UPDATE ai.messages
    SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object(
      'websiteReceipts',
      COALESCE(meta->'websiteReceipts', '{}'::jsonb) || jsonb_build_object(
        ${input.callId}::text,
        COALESCE(meta->'websiteReceipts'->${input.callId}::text, '{}'::jsonb) || (${JSON.stringify(receipts)}::text)::jsonb
      )
    )
    WHERE conversation_id = ${input.conversationId}::uuid
      AND loop_id = ${input.turnId}::text
      AND role = 'assistant'
      AND message->'content' @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', ${input.callId}::text))
  `;
};

/** Reviews and outcome checks belong to the assistant message containing the call, including scheduled turns. */
const recordAiToolMeta = async (
  input: { conversationId: string; turnId: string; callId: string; presentation?: AiToolPresentation },
  key: "toolReviews" | "toolChecks",
  value: AiStoredActionReview | AiActionCheck,
  db = sql,
): Promise<void> => {
  let written = false;
  for (const table of ["ai.messages"]) {
    const rows = await db<{ id: string }[]>`
      UPDATE ${db(table)}
      SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object(
        ${key}::text, COALESCE(meta->${key}::text, '{}'::jsonb) ||
          jsonb_build_object(${input.callId}::text, ${key === "toolReviews" ? serializeReviewSnapshot(value) : JSON.stringify(value)}::text::jsonb)
      ) || ${input.presentation ? db`jsonb_build_object('toolPresentations', COALESCE(meta->'toolPresentations', '{}'::jsonb) || jsonb_build_object(${input.callId}::text, ${JSON.stringify(input.presentation)}::text::jsonb))` : db`'{}'::jsonb`}
      WHERE conversation_id = ${input.conversationId}::uuid AND loop_id = ${input.turnId}::text
        AND role = 'assistant'
        AND message->'content' @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', ${input.callId}::text))
      RETURNING id`;
    written ||= rows.length > 0;
  }
  if (!written) throw new Error("AI tool call message is unavailable.");
};

export const recordAiToolReview = async (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  review: AiStoredActionReview;
  presentation?: AiToolPresentation;
}): Promise<AiStoredActionReview> => {
  const stored = storedReviewWithContent(input.review, input);
  await recordAiToolMeta(input, "toolReviews", stored);
  return compactStoredReview(stored, input);
};

export const recordAiToolCheck = (input: { conversationId: string; turnId: string; callId: string; check: AiActionCheck }, db = sql) =>
  recordAiToolMeta(input, "toolChecks", input.check, db);

/**
 * Writes one call's check only where `allowed` holds for its current state, in one statement per table, so two Core
 * replicas or the executor and a person's re-check can never both hold a check, and a settled result is never replaced.
 */
const writeAiToolCheckWhere = async (
  input: { conversationId: string; turnId: string; callId: string },
  check: AiActionCheck,
  allowed: (current: SQL.Query<unknown>) => SQL.Query<unknown>,
): Promise<boolean> => {
  let written = false;
  for (const table of ["ai.messages"]) {
    const current = sql`meta->'toolChecks'->${input.callId}::text`;
    const rows = await sql<{ id: string }[]>`
      UPDATE ${sql(table)}
      SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object(
        'toolChecks', COALESCE(meta->'toolChecks', '{}'::jsonb) ||
          jsonb_build_object(${input.callId}::text, ${JSON.stringify(check)}::text::jsonb)
      )
      WHERE conversation_id = ${input.conversationId}::uuid AND loop_id = ${input.turnId}::text
        AND role = 'assistant'
        AND message->'content' @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', ${input.callId}::text))
        AND (${allowed(current)})
      RETURNING id`;
    written ||= rows.length > 0;
  }
  return written;
};

/**
 * Claims the check of one call: stores `checking` at `at`, which is the claim's token, when no check holds and none
 * settled. A call without any check yet may be claimed only with `first`, which the executor uses after an unknown
 * outcome. A `checking` older than `staleBefore` belonged to a worker or request that stopped and may be taken over.
 */
export const claimAiToolCheck = (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  at: string;
  staleBefore: string;
  first?: boolean;
}): Promise<boolean> =>
  writeAiToolCheckWhere(
    input,
    { state: "checking", at: input.at },
    (current) => sql`
      ${input.first ? sql`${current} IS NULL OR` : sql``}
      ${current}->>'state' IN ('pending', 'failed')
      OR (${current}->>'state' = 'checking' AND COALESCE(${current}->>'at', '') < ${input.staleBefore}::text)`,
  );

/** Stores the result of the claim made at `claimedAt`, only while that claim still holds. */
export const settleAiToolCheck = (input: {
  conversationId: string;
  turnId: string;
  callId: string;
  claimedAt: string;
  check: AiActionCheck;
}): Promise<boolean> =>
  writeAiToolCheckWhere(
    input,
    input.check,
    (current) => sql`${current}->>'state' = 'checking' AND ${current}->>'at' = ${input.claimedAt}::text`,
  );

/** The stored check of one call, or null. */
export const readAiToolCheck = async (input: { conversationId: string; turnId: string; callId: string }): Promise<AiActionCheck | null> => {
  // Keep live-message precedence without a second database round trip for the archive.
  const [row] = await sql<{ check: AiActionCheck }[]>`
    SELECT meta->'toolChecks'->${input.callId}::text AS check
    FROM (
      SELECT meta, message, conversation_id, loop_id, role, 0 AS source FROM ai.messages
      UNION ALL
      SELECT meta, message, conversation_id, loop_id, role, 1 AS source FROM ai.task_messages
    ) messages
    WHERE conversation_id = ${input.conversationId}::uuid AND loop_id = ${input.turnId}::text
      AND role = 'assistant'
      AND message->'content' @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', ${input.callId}::text))
      AND meta->'toolChecks'->${input.callId}::text <> 'null'::jsonb
    ORDER BY source ASC
    LIMIT 1`;
  return row?.check ?? null;
};

/** Insert a message inside an open conversation-lock transaction and bump the conversation. */
const insertMessageLocked = async (
  input: {
    conversationId: string;
    message: Message;
    kind?: "message" | "summary";
    seq?: number;
    loopId?: string | null;
    modelId?: string | null;
    meta?: AiStoredMessage["meta"];
  },
  db: typeof sql = sql,
): Promise<MessageRow> => {
  const { usage, providerModel, stopReason } = messageColumns(input.message);
  const seqRows = input.seq
    ? [{ seq: input.seq }]
    : await db<
        { seq: number }[]
      >`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM ai.messages WHERE conversation_id = ${input.conversationId} AND seq > 0`;
  const seq = seqRows[0]?.seq ?? 1;

  const rows = await withAiShortIdForDb(
    db,
    "idx_ai_messages_conversation_short_id",
    (attempt, shortId) => attempt<MessageRow[]>`
    INSERT INTO ai.messages (
      short_id,
      conversation_id,
      seq,
      kind,
      role,
      message,
      search_text,
      loop_id,
      model_profile_id,
      provider_model,
      usage,
      stop_reason,
      meta
    )
    VALUES (
      ${shortId},
      ${input.conversationId},
      ${seq},
      ${input.kind ?? "message"},
      ${input.message.role},
      ${JSON.stringify(input.message)}::text::jsonb,
      ${messageSearchText(input.message)},
      ${input.loopId ?? null},
      ${input.modelId ?? null},
      ${providerModel},
      ${usage ? JSON.stringify(usage) : null}::text::jsonb,
      ${stopReason},
      ${input.meta ? JSON.stringify(input.meta) : null}::text::jsonb
    )
    RETURNING *
  `,
  );

  const title = firstText(input.message);
  if (seq === 1 && title) {
    // First-message snapshot title stays title_source 'default': it is a
    // placeholder ("Hi", …) that the enrichment job may replace freely.
    // 'auto' is reserved for enrichment-set titles.
    await db`
      UPDATE ai.conversations
      SET title = CASE WHEN title_source = 'default' THEN ${title} ELSE title END, updated_at = now()
      WHERE id = ${input.conversationId}
    `;
  } else {
    await db`UPDATE ai.conversations SET updated_at = now() WHERE id = ${input.conversationId}`;
  }
  return rows[0]!;
};

/** Append a turn-owned (assistant/tool_result/summary) message, guarded by lease ownership in one statement. */
const appendTurnOwnedMessage = async (input: {
  conversationId: string;
  turnId: string;
  leaseOwner: string;
  message: Message;
  kind?: "message" | "summary";
  seq?: number;
  loopId: string | null;
  modelId?: string | null;
  meta?: AiStoredMessage["meta"];
}): Promise<AiStoredMessage | null> => {
  return sql.begin(async (tx) => {
    await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId}::uuid FOR UPDATE`;
    const { usage, providerModel, stopReason } = messageColumns(input.message);
    const rows = await withAiShortIdForDb(
      tx,
      "idx_ai_messages_conversation_short_id",
      (attempt, shortId) => attempt<MessageRow[]>`
    INSERT INTO ai.messages (
      short_id,
      conversation_id,
      seq,
      kind,
      role,
      message,
      loop_id,
      model_profile_id,
      provider_model,
      usage,
      stop_reason,
      meta
    )
    SELECT
      ${shortId},
      ${input.conversationId},
      CASE
        WHEN ${input.kind === "summary"} AND ${input.seq ?? null}::int IS NOT NULL AND ${input.seq ?? null}::int > 0 THEN ${input.seq ?? null}::int
        ELSE (SELECT COALESCE(MAX(seq), 0) + 1 FROM ai.messages WHERE conversation_id = ${input.conversationId} AND seq > 0)
      END,
      ${input.kind ?? "message"},
      ${input.message.role},
      ${JSON.stringify(input.message)}::text::jsonb,
      ${input.loopId},
      ${input.modelId ?? null},
      ${providerModel},
      ${usage ? JSON.stringify(usage) : null}::text::jsonb,
      ${stopReason},
      ${input.meta ? JSON.stringify(input.meta) : null}::text::jsonb
    WHERE EXISTS (
      SELECT 1
      FROM ai.turns
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND status IN ('running', 'waiting_for_action')
        AND lease_owner = ${input.leaseOwner}
    )
    RETURNING *
  `,
    );
    if (rows[0]) {
      await tx`UPDATE ai.conversations SET updated_at = now() WHERE id = ${input.conversationId}`;
      return rowToMessage(rows[0]);
    }
    return null;
  });
};

const toolMessageMeta = (
  message: Message,
  presentations: ReadonlyMap<string, AiToolPresentation> | undefined,
  rejectedToolCallIds: ReadonlySet<string> | undefined,
  approvedToolCallIds?: ReadonlySet<string>,
): AiStoredMessage["meta"] => {
  if (message.role === "tool_result" && rejectedToolCallIds?.has(message.callId)) {
    return { toolOutcomes: { [message.callId]: "rejected" } };
  }
  if (message.role === "tool_result" && approvedToolCallIds?.has(message.callId)) {
    return { toolOutcomes: { [message.callId]: "approved" } };
  }
  if (message.role !== "assistant" || !presentations || presentations.size === 0) return null;
  const toolPresentations = Object.fromEntries(
    message.content.flatMap((block) => {
      if (block.type !== "tool_call") return [];
      const presentation = presentations.get(block.name);
      return presentation ? ([[block.id, presentation]] as const) : [];
    }),
  );
  return Object.keys(toolPresentations).length > 0 ? { toolPresentations } : null;
};

/**
 * Whether the chat still has this message and nothing newer that counts: the rest of the same answer does not, and
 * neither does a note that another chat is done.
 */
export const isNewestAiMessage = async (conversationId: string, messageId: string, db: SQL = sql): Promise<boolean> => {
  const [current] = await db`SELECT 1 FROM ai.messages seen
    WHERE seen.id = ${messageId}::uuid AND seen.conversation_id = ${conversationId}::uuid
      AND NOT EXISTS (SELECT 1 FROM ai.messages newer WHERE newer.conversation_id = seen.conversation_id AND newer.seq > seen.seq
        AND NOT COALESCE(newer.meta ? 'chatDone', false)
        AND (newer.role = 'user' OR newer.loop_id IS NULL OR newer.loop_id IS DISTINCT FROM seen.loop_id))`;
  return Boolean(current);
};

/** A draft names a file that the chat no longer has in this version. */
export class AiDraftFileChanged extends Error {
  constructor(readonly path: string) {
    super(`Conversation file changed or no longer exists: ${path}`);
  }
}

export const saveAiDraftInTransaction = async (
  tx: SQL,
  input: Parameters<AiConversationService["saveDraft"]>[0],
): ReturnType<AiConversationService["saveDraft"]> => {
  const [conversation] = await tx<{ draft_content: unknown; draft_revision: number | string; draft_updated_at: Date | string | null }[]>`
        SELECT draft_content, draft_revision, draft_updated_at
        FROM ai.conversations
        WHERE id = ${input.conversationId}::uuid
          AND ${conversationOwnerFilter(input, "")}
          AND archived_at IS NULL
        FOR UPDATE
      `;
  if (!conversation) return { ok: false as const, reason: "not_found" as const };
  if (Number(conversation.draft_revision) !== input.expectedRevision) {
    return { ok: false as const, reason: "conflict" as const };
  }
  const [sameDraft] = await tx<{ same: boolean }[]>`
        SELECT ${JSON.stringify(input.content)}::text::jsonb = ${JSON.stringify(parseJsonValue(conversation.draft_content))}::text::jsonb AS same
      `;
  if (sameDraft?.same) {
    return {
      ok: true as const,
      draft: {
        content: input.content,
        revision: Number(conversation.draft_revision),
        updatedAt: conversation.draft_updated_at ? iso(conversation.draft_updated_at) : null,
      },
    };
  }

  for (const part of input.content) {
    if (part.type !== "file") continue;
    const [file] = await tx<{ exists: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM ai.files
            WHERE conversation_id = ${input.conversationId}::uuid
              AND path = ${part.path}
              AND media_type = ${part.mediaType}
              AND size = ${part.size}
              AND version = ${part.version}
          ) AS exists
        `;
    if (!file?.exists) throw new AiDraftFileChanged(part.path);
  }

  const [saved] = await tx<{ draft_content: unknown; draft_revision: number | string; draft_updated_at: Date | string }[]>`
        UPDATE ai.conversations
        SET draft_content = ${JSON.stringify(input.content)}::text::jsonb,
            draft_revision = draft_revision + 1,
            draft_updated_at = now()
        WHERE id = ${input.conversationId}::uuid
        RETURNING draft_content, draft_revision, draft_updated_at
      `;
  return {
    ok: true as const,
    draft: {
      content: parseJsonValue<AiConversationDraft["content"]>(saved!.draft_content),
      revision: Number(saved!.draft_revision),
      updatedAt: iso(saved!.draft_updated_at),
    },
  };
};

export class AiConversationCreationError extends Error {
  constructor(readonly reason: "conflict" | "unavailable" | "project_unavailable") {
    super(
      reason === "conflict"
        ? "This creation request was already used with different input."
        : reason === "project_unavailable"
          ? "The Project is no longer available."
          : "The conversation from this request is no longer available.",
    );
  }
}

export class AiConversationRestoreConflict extends Error {
  constructor() {
    super("Archive the current chat at this place before restoring an older one.");
  }
}

const conversationPlaceFilter = (place: import("./types").AiConversationPlaceFilter = "none") => {
  if (place === "any") return sql`conversation.place_type IS NOT NULL`;
  if (place === "none") return sql`conversation.place_type IS NULL`;
  const separator = place.indexOf(":");
  if (separator <= 0 || separator === place.length - 1) throw new Error("Invalid place reference.");
  return sql`conversation.place_type = ${place.slice(0, separator)} AND conversation.place_id = ${place.slice(separator + 1)}`;
};

/** Model rule: any text from a source without a signed-in session restricts the turn. It keeps running,
 * but loses rights that need a person's session, such as writing to another chat. */
const restrictTurnSource = (tx: SQL, input: { conversationId: string; turnId: string }) =>
  tx`UPDATE ai.turns SET run_config=jsonb_set(run_config,'{sourceRestricted}','true'::jsonb)
    WHERE id=${input.turnId}::uuid AND conversation_id=${input.conversationId}::uuid AND run_config->>'kind'='chat'`;

/**
 * A suspended client step has no live Nessi loop to journal its receipt.
 * Serialize with queue promotion and skip any result the live loop already saved.
 * With `declined`, a question the person declined becomes the result of its call too, if the call asked nothing after it.
 * An approval is no result: nothing proves what became of the call, so recordTurnEnd keeps only the decision.
 */
const saveClientReceipts = async (tx: typeof sql, input: { conversationId: string; turnId: string }, declined = false): Promise<void> => {
  const receipts = await tx<PendingActionRow[]>`SELECT action.* FROM ai.pending_actions action WHERE turn_id=${input.turnId}::uuid
    AND status='resolved' AND (kind='client_tool' OR (${declined} AND resolved_event->>'approved'='false' AND NOT EXISTS (
      SELECT 1 FROM ai.pending_actions later WHERE later.turn_id=action.turn_id AND later.created_at>action.created_at
        AND regexp_replace(later.call_id,'-approval-[0-9]+$','')=regexp_replace(action.call_id,'-approval-[0-9]+$',''))))
    ORDER BY resolved_at,call_id`;
  for (const receipt of receipts) {
    const action = rowToPendingActionRecord(receipt);
    if (!action.resolvedEvent) continue;
    const parent = action.callId.replace(/-(client|approval)-[0-9]+$/, "");
    const [existing] = await tx`SELECT id FROM ai.messages WHERE loop_id=${input.turnId}::text AND role='tool_result'
      AND message->>'callId'=${parent} LIMIT 1`;
    if (existing) continue;
    if (action.resolvedEvent.type === "approval_response") {
      // The result names the tool as the model called it, like every result the loop saves; the action has Cloud's own name.
      const [call] = await tx<
        { name: string }[]
      >`SELECT block->>'name' AS name FROM ai.messages, jsonb_array_elements(message->'content') block
        WHERE conversation_id=${input.conversationId}::uuid AND loop_id=${input.turnId}::text AND role='assistant'
          AND block->>'type'='tool_call' AND block->>'id'=${parent} LIMIT 1`;
      await insertMessageLocked(
        {
          conversationId: input.conversationId,
          loopId: input.turnId,
          message: {
            role: "tool_result",
            callId: parent,
            name: call?.name ?? action.name,
            // As Nessi words it. A call that asked while it ran can have had effects before the question.
            result:
              action.kind === "approval"
                ? "User denied this action"
                : "User denied this action. What they denied did not run, and the turn ended before the call returned. Check any earlier effects of this call before you repeat it.",
            isError: true,
            reason: "approval_denied",
          },
          meta: { toolOutcomes: { [parent]: "rejected" } },
        },
        tx,
      );
      continue;
    }
    const [tool] = await tx<{ tool_name: string }[]>`SELECT tool_name FROM ai.tool_calls
      WHERE turn_id=${input.turnId}::uuid AND call_id=${parent}`;
    await insertMessageLocked(
      {
        conversationId: input.conversationId,
        loopId: input.turnId,
        message: {
          role: "tool_result",
          callId: parent,
          name: tool?.tool_name ?? action.name,
          result:
            parent === action.callId
              ? action.resolvedEvent.result
              : {
                  error: "Turn interrupted after the client step finished.",
                  clientResult: { callId: action.callId, name: action.name, result: action.resolvedEvent.result },
                },
        },
      },
      tx,
    );
  }
};

export const aiConversations: AiConversationService = {
  getDraftSubmission: async (input) => {
    const { conversationId, revision } = input;
    const [row] = await sql<{ message_id: string; turn_id: string | null }[]>`
      SELECT message.short_id AS message_id, turn.short_id AS turn_id
      FROM ai.messages message
      JOIN ai.conversations conversation ON conversation.id = message.conversation_id
      LEFT JOIN ai.turns turn ON turn.id::text = message.loop_id AND turn.conversation_id = conversation.id
      WHERE conversation.id = ${conversationId}::uuid AND ${conversationOwnerFilter(input, "conversation")}
        AND conversation.archived_at IS NULL AND message.role = 'user'
        AND message.meta->>'submittedDraftRevision' = ${String(revision)}
      LIMIT 1
    `;
    return row ? { messageId: row.message_id, turnId: row.turn_id } : null;
  },
  createConversation: async (input) => {
    const normalized = {
      title: input.title?.trim() || input.defaultTitle?.trim() || "New chat",
      description: input.description?.trim() ?? "",
      projectId: input.projectId ?? null,
      draft: input.draft ?? [],
      preloadTools: input.preloadTools ?? [],
      allowedTools: input.allowedTools ?? null,
      launchedByAppId: input.launchedByAppId?.trim() || null,
    };
    const insert = async (db: SQL) => {
      const rows = await withAiShortIdForDb(
        db,
        "idx_ai_conversations_short_id",
        (attempt, shortId) => attempt<ConversationRow[]>`
      INSERT INTO ai.conversations (
        short_id,
        title,
        title_source,
        description,
        project_id,
        draft_content,
        draft_revision,
        loaded_tools,
        draft_updated_at,
        created_by_user_id,
        created_by_service_account_id,
        launched_by_app_id,
        allowed_tools
      )
      SELECT
        ${shortId},
        ${normalized.title},
        ${input.title?.trim() ? "user" : "default"},
        ${normalized.description},
        ${input.projectId ?? null}::uuid,
        ${JSON.stringify(input.draft ?? [])}::text::jsonb,
        ${input.draft?.length ? 1 : 0},
        ${toPgTextArray(input.preloadTools ?? [])}::text[],
        ${input.draft?.length ? new Date() : null},
        ${conversationOwnerIds(input).userId}::uuid,
        ${conversationOwnerIds(input).accountId}::uuid,
        ${input.launchedByAppId?.trim() || null},
        ${input.allowedTools === undefined ? null : toPgTextArray(input.allowedTools)}::text[]
      WHERE ${input.projectId ?? null}::uuid IS NULL
         OR EXISTS (SELECT 1 FROM ai.projects project WHERE project.id = ${input.projectId ?? null}::uuid)
      RETURNING *
      `,
      );
      if (!rows[0]) throw new AiConversationCreationError("project_unavailable");
      return rowToConversation(rows[0]);
    };
    if (!input.requestId) return insert(sql);
    // The replay identity is what the caller asked for; a default title follows the request's locale and may differ.
    const hash = capabilityRequestHash({ ...normalized, title: input.title?.trim() || "New chat" });
    return sql.begin(async (tx) => {
      const reserved = await tx<{ request_id: string }[]>`
        INSERT INTO ai.conversation_creations (owner_user_id, owner_service_account_id, request_id, input_hash)
        VALUES (${conversationOwnerIds(input).userId}::uuid, ${conversationOwnerIds(input).accountId}::uuid, ${input.requestId}::uuid, ${hash})
        ON CONFLICT DO NOTHING RETURNING request_id
      `;
      const [claim] = await tx<{ input_hash: string; conversation_id: string | null }[]>`
        SELECT input_hash, conversation_id FROM ai.conversation_creations
        WHERE ${conversationCreationOwnerFilter(input)} AND request_id = ${input.requestId}::uuid
        FOR UPDATE
      `;
      if (!claim || claim.input_hash !== hash) throw new AiConversationCreationError("conflict");
      if (!reserved.length) {
        const [existing] = await tx<ConversationRow[]>`
          SELECT * FROM ai.conversations WHERE id = ${claim.conversation_id}::uuid
            AND ${conversationOwnerFilter(input, "")} AND archived_at IS NULL
        `;
        if (!existing) throw new AiConversationCreationError("unavailable");
        return rowToConversation(existing);
      }
      const conversation = await insert(tx);
      await tx`UPDATE ai.conversation_creations SET conversation_id = ${conversation.id}::uuid
        WHERE ${conversationCreationOwnerFilter(input)} AND request_id = ${input.requestId}::uuid`;
      return conversation;
    });
  },

  findPlaceConversation: async (input) => {
    const { ref } = input;
    const [row] = await sql<ConversationRow[]>`
      SELECT * FROM ai.conversations
      WHERE ${conversationOwnerFilter(input, "")} AND archived_at IS NULL
        AND place_type = ${ref.type} AND place_id = ${ref.id}
    `;
    return row ? loadConversationSummary({ ...input, conversationId: row.id }) : null;
  },

  createPlaceConversation: async (input) => {
    const { requestId, place, draft } = input;
    if (!draft.length) throw new Error("A place chat is created with its first message.");
    return sql.begin(async (tx) => {
      if (requestId) {
        const hash = capabilityRequestHash({ ref: place.ref, draft });
        const reserved = await tx<{ request_id: string }[]>`
          INSERT INTO ai.conversation_creations(owner_user_id, owner_service_account_id, request_id, input_hash)
          VALUES (${conversationOwnerIds(input).userId}::uuid, ${conversationOwnerIds(input).accountId}::uuid, ${requestId}::uuid, ${hash})
          ON CONFLICT DO NOTHING RETURNING request_id`;
        const [claim] = await tx<{ input_hash: string; conversation_id: string | null }[]>`
          SELECT input_hash, conversation_id FROM ai.conversation_creations
          WHERE ${conversationCreationOwnerFilter(input)} AND request_id = ${requestId}::uuid FOR UPDATE`;
        if (!claim || claim.input_hash !== hash) throw new AiConversationCreationError("conflict");
        if (!reserved.length) {
          const [existing] = await tx<ConversationRow[]>`SELECT * FROM ai.conversations
            WHERE id = ${claim.conversation_id}::uuid AND ${conversationOwnerFilter(input, "")} AND archived_at IS NULL`;
          if (!existing) throw new AiConversationCreationError("unavailable");
          return rowToConversation(existing);
        }
      }
      const [row] = await withAiShortIdForDb(
        tx,
        "idx_ai_conversations_short_id",
        (db, shortId) => db<ConversationRow[]>`
        INSERT INTO ai.conversations (short_id, created_by_user_id, created_by_service_account_id, title, place_type, place_id, place_title,
          draft_content, draft_revision, draft_updated_at)
        VALUES (${shortId}, ${conversationOwnerIds(input).userId}::uuid, ${conversationOwnerIds(input).accountId}::uuid, ${place.title.slice(0, 120)}, ${place.ref.type}, ${place.ref.id}, ${place.title},
          ${JSON.stringify(draft)}::text::jsonb, 1, now())
        ON CONFLICT (${sql.unsafe(conversationOwner(input).type === "user" ? "created_by_user_id" : "created_by_service_account_id")}, place_type, place_id) WHERE archived_at IS NULL AND place_type IS NOT NULL
          DO UPDATE SET place_title = EXCLUDED.place_title
        RETURNING *
      `,
      );
      if (!row) throw new Error("Could not create the place chat.");
      // A second first-send request must never silently submit the other tab's draft.
      if (capabilityRequestHash(parseJsonValue<AiConversationDraft["content"]>(row.draft_content)) !== capabilityRequestHash(draft)) {
        throw new AiConversationCreationError("conflict");
      }
      await tx`INSERT INTO ai.conversation_resource_refs (conversation_id, resource_type, resource_id, title)
        VALUES (${row.id}::uuid, ${place.ref.type}, ${place.ref.id}, ${place.title})
        ON CONFLICT (conversation_id, resource_type, resource_id) DO UPDATE SET title = EXCLUDED.title`;
      if (requestId)
        await tx`UPDATE ai.conversation_creations SET conversation_id = ${row.id}::uuid
        WHERE ${conversationCreationOwnerFilter(input)} AND request_id = ${requestId}::uuid`;
      return rowToConversation(row);
    });
  },

  archivePlaceConversation: async (input) => {
    const { conversationId, ref } = input;
    const conversation = await aiConversations.getConversation({ ...input, conversationId });
    if (conversation?.place?.ref.type !== ref.type || conversation.place.ref.id !== ref.id) return false;
    return (await aiConversations.archiveConversation({ ...input, conversationId })) !== false;
  },

  forkConversation: async (input) => {
    return sql.begin(async (tx) => {
      const source = await tx<ConversationRow[]>`
        SELECT * FROM ai.conversations WHERE id = ${input.sourceConversationId}::uuid FOR SHARE
      `;
      if (!source[0]) throw new Error("Source conversation no longer exists.");
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_conversations_short_id",
        (attempt, shortId) => attempt<ConversationRow[]>`
          INSERT INTO ai.conversations (
            short_id, title, description, project_id, created_by_user_id, created_by_service_account_id, allowed_tools
          )
          SELECT
            ${shortId}, ${input.title?.trim() || source[0]!.title}, description, project_id, ${conversationOwnerIds(input).userId}::uuid, ${conversationOwnerIds(input).accountId}::uuid, allowed_tools
          FROM ai.conversations WHERE id = ${input.sourceConversationId}::uuid
          RETURNING *
        `,
      );
      const target = rows[0];
      if (!target) throw new Error("Failed to fork conversation.");
      // Copies keep their original send time because Recent orders by it.
      await tx`
        INSERT INTO ai.messages (
          short_id, conversation_id, seq, kind, role, message, search_text, loop_id,
          model_profile_id, provider_model, usage, stop_reason, loop_aggregate, loop_done_reason, meta, compacted_at, created_at
        )
        SELECT
          short_id, ${target.id}::uuid, seq, kind, role, message, search_text, loop_id,
          model_profile_id, provider_model, usage, stop_reason, loop_aggregate, loop_done_reason,
          ${copiedMessageMetaJson()},
          compacted_at,
          created_at
        FROM ai.messages
        WHERE conversation_id = ${input.sourceConversationId}::uuid
          AND ${copiedContext(input.sourceConversationId, Math.floor(input.throughSeq))}
          AND seq <= ${Math.floor(input.throughSeq)}
        ORDER BY seq ASC
      `;
      await tx`
        INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version)
        SELECT ${target.id}::uuid, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version
        FROM ai.files WHERE conversation_id = ${input.sourceConversationId}::uuid
      `;
      // A fork owns independent snapshots. Rewrite only copied map references, never the source conversation.
      const mapRows = await tx<
        { id: string; snapshot: unknown; retry: unknown }[]
      >`SELECT id,snapshot,retry FROM ai.maps WHERE conversation_id=${input.sourceConversationId}::uuid AND (id IN (SELECT (message->'result'->'map'->>'id')::uuid FROM ai.messages WHERE conversation_id=${target.id}::uuid AND role='tool_result' AND message->>'name'='map') OR snapshot->>'originCallId' IN (SELECT block->>'id' FROM ai.messages CROSS JOIN LATERAL jsonb_array_elements(message->'content') block WHERE conversation_id=${target.id}::uuid AND role='assistant' AND block->>'type'='tool_call' AND block->>'name'='map'))`;
      for (const saved of mapRows) {
        const id = crypto.randomUUID();
        const snapshot = AiMapSchema.parse(typeof saved.snapshot === "string" ? JSON.parse(saved.snapshot) : saved.snapshot);
        const next = { ...snapshot, id, conversationId: target.short_id };
        await tx`INSERT INTO ai.maps(id,conversation_id,revision,snapshot,retry) VALUES(${id}::uuid,${target.id}::uuid,${snapshot.revision},${JSON.stringify(next)}::text::jsonb,${saved.retry ? JSON.stringify(saved.retry) : null}::text::jsonb)`;
        await tx`UPDATE ai.messages SET message=jsonb_set(message,'{result,map}',${JSON.stringify({ ...next })}::text::jsonb) WHERE conversation_id=${target.id}::uuid AND role='tool_result' AND message->>'name'='map' AND message->'result'->'map'->>'id'=${saved.id}`;
      }
      return rowToConversation(target);
    });
  },

  listConversations: async (input) => {
    const pattern = searchPattern(input.search);
    const query = input.search?.trim() || null;
    const archived = Boolean(input.archived);
    const status = input.status ?? null;
    const limit = input.limit && input.limit > 0 ? Math.min(input.limit, 500) : 100;
    const refs = input.refs ?? [];
    const rows = await withConversationSearchBackend(query, async (backend) => {
      const order = query
        ? sql`${conversationSearchRank(backend, query)} DESC, conversation.pinned_at DESC NULLS LAST, conversation.updated_at DESC, conversation.created_at DESC, conversation.id DESC`
        : input.done === true
          ? sql`conversation.last_used_at DESC, conversation.id DESC`
          : sql`conversation.pinned_at DESC NULLS LAST, conversation.updated_at DESC, conversation.created_at DESC, conversation.id DESC`;
      return sql<ConversationRow[]>`
      SELECT
        conversation.*,
        ${effectiveDone()} AS is_done,
        latest.status AS latest_turn_status,
        ${browserWorkPending()} AS latest_browser_pending,
        latest.error AS latest_turn_error,
        latest.completed_at AS latest_turn_completed_at, latest.short_id AS latest_turn_short_id
      FROM ai.conversations conversation
      LEFT JOIN LATERAL (
        SELECT short_id, status, error, completed_at, live_blocks
        FROM ai.turns
        WHERE NOT COALESCE(run_config ? 'background', false) AND conversation_id = conversation.id
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE (${conversationPlaceFilter(input.place)})
        AND ${conversationOwnerFilter(input, "conversation")}
        AND (${archived}::boolean = (conversation.archived_at IS NOT NULL))
        AND (${input.done ?? null}::boolean IS NULL OR ${input.done ?? null}::boolean = ${effectiveDone()})
        AND (${input.projectId ?? null}::uuid IS NULL OR conversation.project_id = ${input.projectId ?? null}::uuid)
        AND (NOT ${Boolean(input.unassigned)}::boolean OR conversation.project_id IS NULL)
        AND (${refs.length === 0}::boolean OR NOT EXISTS (
          SELECT 1
          FROM jsonb_to_recordset((${JSON.stringify(refs)}::text)::jsonb) requested(type text, id text)
          WHERE NOT EXISTS (
            SELECT 1
            FROM ai.conversation_resource_refs indexed
            WHERE indexed.conversation_id = conversation.id
              AND indexed.resource_type = requested.type
              AND indexed.resource_id = requested.id
          )
        ))
        AND (${pattern}::text IS NULL
          OR LOWER(conversation.title) LIKE ${pattern}
          OR LOWER(conversation.description) LIKE ${pattern}
          OR LOWER(conversation.search_summary) LIKE ${pattern}
          OR LOWER(array_to_string(conversation.keywords, ' ')) LIKE ${pattern}
          OR conversation.search_document @@ websearch_to_tsquery('simple', ${query ?? ""})
          OR EXISTS (
            SELECT 1 FROM ai.messages message
            WHERE message.conversation_id = conversation.id
              AND (LOWER(message.search_text) LIKE ${pattern}
                OR message.search_document @@ websearch_to_tsquery('simple', ${query ?? ""}))
          ))
        AND (${status}::text IS NULL
          OR (${status} = 'running' AND (latest.status IN ('queued', 'running') OR ${browserWorkPending()}))
          OR (${status} = 'needs_attention' AND latest.status = 'waiting_for_action' AND NOT ${browserWorkPending()})
          OR (${status} = 'failed' AND latest.status = 'failed')
          OR (${status} = 'unread' AND (
            (latest.status = 'completed' AND latest.completed_at > COALESCE(conversation.last_viewed_at, '-infinity'))
            OR conversation.background_received_at > COALESCE(conversation.last_viewed_at, '-infinity'))))
      ORDER BY ${order}
      LIMIT ${limit}
    `;
    });
    return rows.map(rowToConversation);
  },

  listSidebarConversations: async (input) => {
    // One more than the sidebar shows is allowed, so a caller can tell that more exist without a second statement.
    const sidebarLimit = (limit: number | undefined) =>
      Math.max(1, Math.min(Math.trunc(limit ?? AI_SIDEBAR_CONVERSATIONS_MAX), AI_SIDEBAR_CONVERSATIONS_MAX + 1));
    const rows = await sql<ConversationRow[]>`
      SELECT conversation.*, ${effectiveDone()} AS is_done,
        latest.status AS latest_turn_status, ${browserWorkPending()} AS latest_browser_pending,
        latest.error AS latest_turn_error, latest.completed_at AS latest_turn_completed_at, latest.short_id AS latest_turn_short_id,
        jsonb_build_object('completed', COALESCE(progress.completed,0), 'total', COALESCE(progress.total,0),
          'step', progress.step, 'tool', ai.sidebar_tool_label(latest.live_blocks)->>'label') AS activity
      FROM ai.conversations conversation
      LEFT JOIN LATERAL (
        SELECT short_id, status, error, completed_at, live_blocks FROM ai.turns
        WHERE NOT COALESCE(run_config ? 'background', false) AND conversation_id = conversation.id ORDER BY created_at DESC, id DESC LIMIT 1
      ) latest ON TRUE
      LEFT JOIN LATERAL (
        SELECT CASE WHEN role = 'tool_result' THEN ${todoMessageJson()}->'result' ELSE ${todoMetaJson()}->'todoPlan' END AS plan
        FROM ai.messages WHERE conversation_id = conversation.id
          AND ((role = 'tool_result' AND ${todoMessageJson()}->>'name' = 'todo_write' AND COALESCE(${todoMessageJson()}->>'isError','false') = 'false') OR ${todoMetaJson()} ? 'todoPlan')
        ORDER BY seq DESC, id DESC LIMIT 1
      ) working ON TRUE
      LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE task->>'status' = 'completed')::int AS completed,
          count(*) FILTER (WHERE task->>'status' <> 'cancelled')::int AS total,
          max(task->>'content') FILTER (WHERE task->>'status' = 'in_progress') AS step
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(working.plan->'todos') = 'array' THEN working.plan->'todos' ELSE '[]'::jsonb END) task
      ) progress ON TRUE
      WHERE (${conversationPlaceFilter(input.place)})
        AND ${conversationOwnerFilter(input, "conversation")}
        AND conversation.archived_at IS NULL AND NOT ${effectiveDone()}
      ORDER BY conversation.pinned_at DESC NULLS LAST, conversation.last_used_at DESC, conversation.id
      LIMIT ${sidebarLimit(input.limit)}
    `;
    return rows.map(rowToConversation);
  },

  listConversationsPage: async (input): Promise<AiConversationPage> => {
    const pattern = searchPattern(input.search);
    const query = input.search?.trim() || null;
    const archived = Boolean(input.archived);
    const status = input.status ?? null;
    const { page, perPage, offset } = sanitizePagination(input);
    const rows = await withConversationSearchBackend(query, async (backend) => {
      const order = query
        ? sql`${conversationSearchRank(backend, query)} DESC, conversation.pinned_at DESC NULLS LAST, conversation.updated_at DESC, conversation.created_at DESC, conversation.id DESC`
        : input.done === true
          ? sql`conversation.last_used_at DESC, conversation.id DESC`
          : sql`conversation.pinned_at DESC NULLS LAST, conversation.updated_at DESC, conversation.created_at DESC, conversation.id DESC`;
      return sql<ConversationRow[]>`
      SELECT
        conversation.*,
        ${effectiveDone()} AS is_done,
        latest.status AS latest_turn_status,
        ${browserWorkPending()} AS latest_browser_pending,
        latest.error AS latest_turn_error,
        latest.completed_at AS latest_turn_completed_at, latest.short_id AS latest_turn_short_id
      FROM ai.conversations conversation
      LEFT JOIN LATERAL (
        SELECT short_id, status, error, completed_at, live_blocks
        FROM ai.turns
        WHERE NOT COALESCE(run_config ? 'background', false) AND conversation_id = conversation.id
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE (${conversationPlaceFilter(input.place)})
        AND ${conversationOwnerFilter(input, "conversation")}
        AND (${archived}::boolean = (conversation.archived_at IS NOT NULL))
        AND (${input.done ?? null}::boolean IS NULL OR ${input.done ?? null}::boolean = ${effectiveDone()})
        AND (${input.projectId ?? null}::uuid IS NULL OR conversation.project_id = ${input.projectId ?? null}::uuid)
        AND (NOT ${Boolean(input.unassigned)}::boolean OR conversation.project_id IS NULL)
        AND (${pattern}::text IS NULL
          OR LOWER(conversation.title) LIKE ${pattern}
          OR LOWER(conversation.description) LIKE ${pattern}
          OR LOWER(conversation.search_summary) LIKE ${pattern}
          OR LOWER(array_to_string(conversation.keywords, ' ')) LIKE ${pattern}
          OR conversation.search_document @@ websearch_to_tsquery('simple', ${query ?? ""})
          OR EXISTS (
            SELECT 1 FROM ai.messages message
            WHERE message.conversation_id = conversation.id
              AND (LOWER(message.search_text) LIKE ${pattern}
                OR message.search_document @@ websearch_to_tsquery('simple', ${query ?? ""}))
          ))
        AND (${status}::text IS NULL
          OR (${status} = 'running' AND (latest.status IN ('queued', 'running') OR ${browserWorkPending()}))
          OR (${status} = 'needs_attention' AND latest.status = 'waiting_for_action' AND NOT ${browserWorkPending()})
          OR (${status} = 'failed' AND latest.status = 'failed')
          OR (${status} = 'unread' AND (
            (latest.status = 'completed' AND latest.completed_at > COALESCE(conversation.last_viewed_at, '-infinity'))
            OR conversation.background_received_at > COALESCE(conversation.last_viewed_at, '-infinity'))))
      ORDER BY ${order}
      LIMIT ${perPage}
      OFFSET ${offset}
    `;
    });
    const countRows = await sql<CountRow[]>`
      SELECT COUNT(*) AS total
      FROM ai.conversations conversation
      LEFT JOIN LATERAL (
        SELECT status, completed_at, live_blocks
        FROM ai.turns
        WHERE NOT COALESCE(run_config ? 'background', false) AND conversation_id = conversation.id
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE (${conversationPlaceFilter(input.place)})
        AND ${conversationOwnerFilter(input, "conversation")}
        AND (${archived}::boolean = (conversation.archived_at IS NOT NULL))
        AND (${input.done ?? null}::boolean IS NULL OR ${input.done ?? null}::boolean = ${effectiveDone()})
        AND (${input.projectId ?? null}::uuid IS NULL OR conversation.project_id = ${input.projectId ?? null}::uuid)
        AND (NOT ${Boolean(input.unassigned)}::boolean OR conversation.project_id IS NULL)
        AND (${pattern}::text IS NULL
          OR LOWER(conversation.title) LIKE ${pattern}
          OR LOWER(conversation.description) LIKE ${pattern}
          OR LOWER(conversation.search_summary) LIKE ${pattern}
          OR LOWER(array_to_string(conversation.keywords, ' ')) LIKE ${pattern}
          OR conversation.search_document @@ websearch_to_tsquery('simple', ${query ?? ""})
          OR EXISTS (
            SELECT 1 FROM ai.messages message
            WHERE message.conversation_id = conversation.id
              AND (LOWER(message.search_text) LIKE ${pattern}
                OR message.search_document @@ websearch_to_tsquery('simple', ${query ?? ""}))
          ))
        AND (${status}::text IS NULL
          OR (${status} = 'running' AND (latest.status IN ('queued', 'running') OR ${browserWorkPending()}))
          OR (${status} = 'needs_attention' AND latest.status = 'waiting_for_action' AND NOT ${browserWorkPending()})
          OR (${status} = 'failed' AND latest.status = 'failed')
          OR (${status} = 'unread' AND (
            (latest.status = 'completed' AND latest.completed_at > COALESCE(conversation.last_viewed_at, '-infinity'))
            OR conversation.background_received_at > COALESCE(conversation.last_viewed_at, '-infinity'))))
    `;
    const total = Number(countRows[0]?.total ?? 0);
    return {
      items: rows.map(rowToConversation),
      total,
      page,
      perPage,
      hasNext: page * perPage < total,
    };
  },

  getConversationCounts: async (input) => {
    const [row] = await sql<
      { unread: number; attention: number; places: number; place_unread: number; place_attention: number; has_archived: boolean }[]
    >`
      WITH owned AS (
        SELECT conversation.place_type IS NOT NULL AS place,
          ((latest.status = 'completed' AND latest.completed_at > COALESCE(conversation.last_viewed_at, '-infinity'))
            OR conversation.background_received_at > COALESCE(conversation.last_viewed_at, '-infinity')) IS TRUE AS unread,
          (latest.status = 'waiting_for_action' AND NOT ${browserWorkPending()}) IS TRUE AS attention
        FROM ai.conversations conversation
        LEFT JOIN LATERAL (SELECT status, completed_at, live_blocks FROM ai.turns
          WHERE conversation_id = conversation.id AND NOT COALESCE(run_config ? 'background', false)
          ORDER BY created_at DESC, id DESC LIMIT 1) latest ON TRUE
        WHERE ${conversationOwnerFilter(input, "conversation")} AND conversation.archived_at IS NULL
      ) SELECT count(*) FILTER (WHERE unread)::int AS unread,
        count(*) FILTER (WHERE attention)::int AS attention,
        count(*) FILTER (WHERE place)::int AS places,
        count(*) FILTER (WHERE place AND unread)::int AS place_unread,
        count(*) FILTER (WHERE place AND attention)::int AS place_attention,
        EXISTS (SELECT 1 FROM ai.conversations archived
          WHERE ${conversationOwnerFilter(input, "archived")} AND archived.archived_at IS NOT NULL) AS has_archived
        FROM owned
    `;
    return {
      unread: row?.unread ?? 0,
      needsAttention: row?.attention ?? 0,
      places: { total: row?.places ?? 0, unread: row?.place_unread ?? 0, needsAttention: row?.place_attention ?? 0 },
      hasArchived: row?.has_archived ?? false,
    };
  },

  getConversation: async (input) => {
    return loadConversationSummary(input);
  },

  getConversationByShortId: async (input) => {
    return loadConversationSummary(input);
  },

  saveDraft: async (input) => sql.begin((tx) => saveAiDraftInTransaction(tx, input)),

  getLoadedTools: async (input) => {
    const rows = await sql<{ loaded_tools: string[] | null }[]>`
      SELECT loaded_tools
      FROM ai.conversations
      WHERE id = ${input.conversationId}::uuid
        AND archived_at IS NULL
    `;
    if (!rows[0]) throw new Error(`AI conversation ${input.conversationId} not found`);
    return rows[0].loaded_tools ?? [];
  },

  loadTools: async (input) =>
    sql.begin(async (tx) => {
      const rows = await tx<{ loaded_tools: string[] | null }[]>`
        SELECT loaded_tools
        FROM ai.conversations
        WHERE id = ${input.conversationId}::uuid
          AND archived_at IS NULL
        FOR UPDATE
      `;
      if (!rows[0]) throw new Error(`AI conversation ${input.conversationId} not found`);

      const current = rows[0].loaded_tools ?? [];
      const requested = [...new Set(input.names.map((name) => name.trim()).filter(Boolean))];
      const currentSet = new Set(current);
      const alreadyLoaded = requested.filter((name) => currentSet.has(name));
      const added = requested.filter((name) => !currentSet.has(name));
      const combined = [...current, ...added];
      const configuredLimit = Math.floor(input.maxLoadedTools ?? 0);
      const limit = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : 0;
      const evicted = limit > 0 ? combined.slice(0, Math.max(0, combined.length - limit)) : [];
      const retained = evicted.length > 0 ? combined.slice(evicted.length) : combined;
      const retainedSet = new Set(retained);
      const loaded = added.filter((name) => retainedSet.has(name));

      await tx`
        UPDATE ai.conversations
        SET loaded_tools = ${toPgTextArray(retained)}::text[]
        WHERE id = ${input.conversationId}::uuid
      `;
      return { loaded, alreadyLoaded, evicted };
    }),

  indexConversationResources: async (input) => {
    const resources = [...new Map(input.resources.map((resource) => [`${resource.ref.type}\0${resource.ref.id}`, resource])).values()];
    if (!resources.length) return;
    await sql.begin(async (tx) => {
      for (const resource of resources) {
        await tx`
          INSERT INTO ai.conversation_resource_refs (
            conversation_id, resource_type, resource_id, title, preview, icon, href, context, status, source_turn_id, source_call_id
          ) VALUES (
            ${input.conversationId}, ${resource.ref.type}, ${resource.ref.id}, ${resource.title ?? null}, ${resource.preview ?? null},
            ${resource.icon ?? null}, ${resource.href ?? null}, ${resource.context ?? null}, ${resource.status ?? null}, ${input.turnId ?? null}, ${input.callId ?? null}
          )
          ON CONFLICT (conversation_id, resource_type, resource_id)
          DO UPDATE SET
            title = COALESCE(EXCLUDED.title, ai.conversation_resource_refs.title),
            preview = COALESCE(EXCLUDED.preview, ai.conversation_resource_refs.preview),
            context = COALESCE(EXCLUDED.context, ai.conversation_resource_refs.context),
            status = COALESCE(EXCLUDED.status, ai.conversation_resource_refs.status),
            icon = COALESCE(EXCLUDED.icon, ai.conversation_resource_refs.icon),
            href = COALESCE(EXCLUDED.href, ai.conversation_resource_refs.href),
            -- Project context is indexed on every turn without a call. It must not move a resource a tool call
            -- read to the latest turn, or the chat would show it as read just now.
            source_turn_id = CASE
              WHEN EXCLUDED.source_call_id IS NULL AND ai.conversation_resource_refs.source_call_id IS NOT NULL
                THEN ai.conversation_resource_refs.source_turn_id
              ELSE COALESCE(EXCLUDED.source_turn_id, ai.conversation_resource_refs.source_turn_id)
            END,
            source_call_id = COALESCE(EXCLUDED.source_call_id, ai.conversation_resource_refs.source_call_id),
            last_seen_at = CASE
              WHEN EXCLUDED.source_call_id IS NULL AND ai.conversation_resource_refs.source_call_id IS NOT NULL
                THEN ai.conversation_resource_refs.last_seen_at
              ELSE now()
            END
        `;
      }
    });
  },

  listConversationResources: async (input) => {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 100);
    const pattern = searchPattern(input.search);
    const cursor = decodeResourceCursor(input.before);
    const rows = await sql<(ConversationResourceRefRow & { cursor_at: string })[]>`
      SELECT indexed.resource_type, indexed.resource_id, indexed.title, indexed.preview, indexed.icon, indexed.href, indexed.context, indexed.status,
             source_turn.short_id AS source_turn_id, indexed.source_call_id, indexed.first_seen_at, indexed.last_seen_at,
             to_char(indexed.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
      FROM ai.conversation_resource_refs indexed
      LEFT JOIN ai.turns source_turn ON source_turn.id = indexed.source_turn_id
      WHERE indexed.conversation_id = ${input.conversationId}::uuid
        AND (${pattern}::text IS NULL OR LOWER(COALESCE(title, '') || ' ' || resource_type || ' ' || resource_id) LIKE ${pattern})
        AND (${cursor?.at ?? null}::timestamptz IS NULL OR (last_seen_at, resource_type, resource_id) <
          (${cursor?.at ?? null}::timestamptz, ${cursor?.type ?? null}::text, ${cursor?.id ?? null}::text))
      ORDER BY last_seen_at DESC, resource_type DESC, resource_id DESC
      LIMIT ${limit + 1}
    `;
    const page = rows.slice(0, limit);
    return {
      resources: page.map(rowToConversationResourceRef),
      ...(rows.length > limit && page.at(-1) ? { nextCursor: encodeResourceCursor(page.at(-1)!) } : {}),
    };
  },

  listRecentSentResourceRefs: async (input) => {
    const rows = await recentSentResourceMarkersQuery(conversationOwner(input));
    return collectRecentSentResourceRefs(
      rows.map((row) => ({
        conversationId: row.conversation_id,
        messageId: row.short_id,
        lastSentAt: iso(row.created_at),
        markers: row.markers,
      })),
    );
  },

  listUserConversationResources: async (input) => {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 100);
    const pattern = searchPattern(input.search);
    const cursor = decodeResourceOccurrenceCursor(input.before);
    const rows = await sql<(ConversationResourceOccurrenceRow & { cursor_at: string })[]>`
      SELECT indexed.resource_type, indexed.resource_id, indexed.title, indexed.preview, indexed.icon, indexed.href, indexed.context, indexed.status,
             source_turn.short_id AS source_turn_id, indexed.source_call_id, indexed.first_seen_at, indexed.last_seen_at,
             conversation.short_id AS conversation_short_id, conversation.title AS conversation_title,
             conversation.updated_at AS conversation_updated_at,
             to_char(indexed.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
      FROM ai.conversation_resource_refs indexed
      JOIN ai.conversations conversation ON conversation.id = indexed.conversation_id
      LEFT JOIN ai.turns source_turn ON source_turn.id = indexed.source_turn_id
      WHERE ${conversationOwnerFilter(input, "conversation")}
        AND conversation.archived_at IS NULL
        AND (${conversationPlaceFilter(input.place)})
        AND (${pattern}::text IS NULL OR LOWER(COALESCE(indexed.title, '') || ' ' || indexed.resource_type || ' ' || indexed.resource_id || ' ' || conversation.title) LIKE ${pattern})
        AND (${cursor?.at ?? null}::timestamptz IS NULL OR (indexed.last_seen_at, indexed.resource_type, indexed.resource_id, conversation.short_id) <
          (${cursor?.at ?? null}::timestamptz, ${cursor?.type ?? null}::text, ${cursor?.id ?? null}::text, ${cursor?.chat ?? null}::text))
      ORDER BY indexed.last_seen_at DESC, indexed.resource_type DESC, indexed.resource_id DESC, conversation.short_id DESC
      LIMIT ${limit + 1}
    `;
    const page = rows.slice(0, limit);
    return {
      resources: page.map(rowToConversationResourceOccurrence),
      ...(rows.length > limit && page.at(-1) ? { nextCursor: encodeResourceOccurrenceCursor(page.at(-1)!) } : {}),
    };
  },

  indexConversationSource: async (input) => {
    const source = input.source;
    await sql`
      INSERT INTO ai.conversation_sources (
        conversation_id, kind, source_key, title, preview, icon, href, resource_type, resource_id, source_turn_id, source_call_id
      ) VALUES (
        ${input.conversationId}::uuid, ${source.kind}, ${source.key}, ${source.title}, ${source.preview ?? null},
        ${source.icon ?? null}, ${source.href ?? null}, ${source.ref?.type ?? null}, ${source.ref?.id ?? null},
        ${input.turnId ?? null}::uuid, ${input.callId ?? null}
      )
      ON CONFLICT (conversation_id, kind, source_key)
      DO UPDATE SET
        title = EXCLUDED.title,
        -- A new delivery describes the result anew; an old description must not outlive changed content.
        preview = CASE WHEN EXCLUDED.kind = 'result' THEN EXCLUDED.preview ELSE COALESCE(EXCLUDED.preview, ai.conversation_sources.preview) END,
        icon = COALESCE(EXCLUDED.icon, ai.conversation_sources.icon),
        href = COALESCE(EXCLUDED.href, ai.conversation_sources.href),
        resource_type = COALESCE(EXCLUDED.resource_type, ai.conversation_sources.resource_type),
        resource_id = COALESCE(EXCLUDED.resource_id, ai.conversation_sources.resource_id),
        occurrences = ai.conversation_sources.occurrences +
          CASE WHEN ai.conversation_sources.source_call_id IS DISTINCT FROM EXCLUDED.source_call_id THEN 1 ELSE 0 END,
        source_turn_id = COALESCE(EXCLUDED.source_turn_id, ai.conversation_sources.source_turn_id),
        source_call_id = COALESCE(EXCLUDED.source_call_id, ai.conversation_sources.source_call_id),
        last_seen_at = now()
    `;
  },

  listConversationSources: async (input) => {
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 100);
    const pattern = searchPattern(input.search);
    const cursor = decodeResourceCursor(input.before);
    const kinds = input.kinds?.length ? toPgTextArray([...input.kinds]) : null;
    const observed = input.observed === true;
    const rows = await sql<(ConversationSourceRow & { total: number | string; source_message_seq: number | null; cursor_at: string })[]>`
      WITH matched AS (
        SELECT *
        FROM (
          SELECT source.kind AS source_kind, source.source_key, source.title, source.preview,
                 NULL::text AS context, NULL::text AS status,
                 source.icon, source.href, file.path, file.media_type, file.size,
                 source.resource_type, source.resource_id, source.occurrences,
                 turn.short_id AS source_turn_id, source.source_turn_id AS turn_uuid, source.source_call_id,
                 source.first_seen_at, source.last_seen_at
          FROM ai.conversation_sources source
          LEFT JOIN ai.turns turn ON turn.id = source.source_turn_id
          LEFT JOIN ai.files file
            ON source.kind = 'result' AND file.conversation_id = source.conversation_id AND file.path = source.source_key
          WHERE source.conversation_id = ${input.conversationId}::uuid

          UNION ALL

          SELECT 'file' AS source_kind, file.path AS source_key,
                 regexp_replace(file.path, '^.*/', '') AS title, 'Attached to the conversation' AS preview,
                 NULL::text AS context, NULL::text AS status,
                 CASE WHEN file.media_type LIKE 'image/%' THEN 'ti ti-photo' ELSE 'ti ti-file' END AS icon,
                 NULL::text AS href, file.path, file.media_type, file.size,
                 NULL::text AS resource_type, NULL::text AS resource_id, 1 AS occurrences,
                 NULL::text AS source_turn_id, NULL::uuid AS turn_uuid, NULL::text AS source_call_id,
                 file.updated_at AS first_seen_at, file.updated_at AS last_seen_at
          FROM ai.files file
          WHERE file.conversation_id = ${input.conversationId}::uuid

          UNION ALL

          SELECT 'resource' AS source_kind, indexed.resource_type || ':' || indexed.resource_id AS source_key,
                 COALESCE(indexed.title, indexed.resource_type || ' ' || indexed.resource_id) AS title,
                 indexed.preview, indexed.context, indexed.status, indexed.icon, indexed.href, NULL::text AS path, NULL::text AS media_type, NULL::bigint AS size,
                 indexed.resource_type, indexed.resource_id, 1 AS occurrences,
                 turn.short_id AS source_turn_id, indexed.source_turn_id AS turn_uuid, indexed.source_call_id,
                 indexed.first_seen_at, indexed.last_seen_at
          FROM ai.conversation_resource_refs indexed
          LEFT JOIN ai.turns turn ON turn.id = indexed.source_turn_id
          WHERE indexed.conversation_id = ${input.conversationId}::uuid
        ) source
        WHERE (${kinds}::text[] IS NULL OR source.source_kind = ANY(${kinds}::text[]))
          AND (NOT ${observed} OR source.source_kind <> 'resource' OR source.source_call_id IS NOT NULL)
          AND (${pattern}::text IS NULL OR LOWER(source.title || ' ' || COALESCE(source.preview, '') || ' ' || source.source_key) LIKE ${pattern})
      ),
      page AS (
        SELECT *
        FROM matched source
        WHERE ${cursor?.at ?? null}::timestamptz IS NULL OR (source.last_seen_at, source.source_kind, source.source_key) <
          (${cursor?.at ?? null}::timestamptz, ${cursor?.type ?? null}::text, ${cursor?.id ?? null}::text)
        ORDER BY source.last_seen_at DESC, source.source_kind DESC, source.source_key DESC
        LIMIT ${limit + 1}
      )
      SELECT page.*, to_char(page.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at, totals.total,
             COALESCE(
               (SELECT message.seq FROM ai.messages message
                WHERE message.conversation_id = ${input.conversationId}::uuid AND message.loop_id = page.turn_uuid::text
                  AND message.role = 'assistant' AND page.source_call_id IS NOT NULL
                  AND (CASE WHEN jsonb_typeof(message.message) = 'string' THEN (message.message #>> '{}')::jsonb ELSE message.message END) -> 'content'
                      @> jsonb_build_array(jsonb_build_object('type', 'tool_call', 'id', page.source_call_id))
                ORDER BY message.seq ASC
                LIMIT 1),
               (SELECT min(message.seq) FROM ai.messages message
                WHERE message.conversation_id = ${input.conversationId}::uuid AND message.loop_id = page.turn_uuid::text)
             ) AS source_message_seq
      FROM (SELECT count(*) AS total FROM matched) totals
      LEFT JOIN page ON true
      ORDER BY page.last_seen_at DESC, page.source_kind DESC, page.source_key DESC
    `;
    // One row carries the total even when the page is empty.
    const total = Number(rows[0]?.total ?? 0);
    const page = rows.filter((row) => row.source_kind !== null).slice(0, limit);
    return {
      sources: page.map((row) => ({
        ...rowToConversationSource(row),
        sourceMessageSeq: row.source_message_seq === null ? null : Number(row.source_message_seq),
      })),
      ...(rows.length > limit && page.at(-1) ? { nextCursor: encodeSourceCursor(page.at(-1)!) } : {}),
      total,
    };
  },

  updateConversationMetadata: async (input) => {
    const title = input.title.trim() || "New chat";
    const description = input.description?.trim() ?? "";
    const pinned = input.pinned ?? null;
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.conversations
      SET title = ${title},
          title_source = CASE WHEN title IS DISTINCT FROM ${title} THEN 'user' ELSE title_source END,
          description = ${description},
          description_source = CASE WHEN description IS DISTINCT FROM ${description} THEN 'user' ELSE description_source END,
          pinned_at = CASE
            WHEN ${pinned}::boolean IS NULL THEN pinned_at
            WHEN ${pinned} THEN COALESCE(pinned_at, now())
            ELSE NULL
          END,
          updated_at = CASE
            WHEN title IS DISTINCT FROM ${title} OR description IS DISTINCT FROM ${description} THEN now()
            ELSE updated_at
          END
      WHERE id = ${input.conversationId}
        AND ${conversationOwnerFilter(input, "", true)}
        AND archived_at IS NULL
      RETURNING id
    `;
    return rows[0] ? loadConversationSummary(input) : null;
  },

  setConversationProject: async (input) => {
    return sql.begin(async (tx) => {
      const conversations = await tx<ConversationRow[]>`
        SELECT *
        FROM ai.conversations
        WHERE id = ${input.conversationId}::uuid
          AND ${conversationOwnerFilter(input, "", true)}
          AND archived_at IS NULL
        FOR UPDATE
      `;
      if (!conversations[0]) return { ok: false as const, reason: "not_found" as const };

      if (input.onlyUnassigned && conversations[0].project_id) return { ok: false as const, reason: "already_assigned" as const };

      const [activity] = await tx<{ exists: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM ai.turns
          WHERE conversation_id = ${input.conversationId}::uuid
            AND status IN ('queued', 'running', 'waiting_for_action')
        ) OR (${Boolean(input.onlyUnassigned)}::boolean AND EXISTS (
          SELECT 1 FROM ai.queued_messages WHERE conversation_id = ${input.conversationId}::uuid AND ${queuedMessageHoldsChat(tx)}
        )) AS exists
      `;
      if (activity?.exists) return { ok: false as const, reason: "active_turn" as const };

      const updated = await tx<ConversationRow[]>`
        UPDATE ai.conversations
        SET project_id = ${input.projectId}::uuid,
            updated_at = CASE WHEN project_id IS DISTINCT FROM ${input.projectId}::uuid THEN now() ELSE updated_at END
        WHERE id = ${input.conversationId}::uuid
          AND (${input.projectId}::uuid IS NULL OR EXISTS (SELECT 1 FROM ai.projects WHERE id = ${input.projectId}::uuid))
        RETURNING *
      `;
      return updated[0]
        ? { ok: true as const, conversation: rowToConversation(updated[0]) }
        : { ok: false as const, reason: "not_found" as const };
    });
  },

  setConversationPinned: async (input) => {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.conversations
      SET pinned_at = CASE WHEN ${input.pinned} THEN COALESCE(pinned_at, now()) ELSE NULL END
      WHERE id = ${input.conversationId}
        AND ${conversationOwnerFilter(input, "", true)}
        AND archived_at IS NULL
      RETURNING id
    `;
    return rows[0] ? loadConversationSummary(input) : null;
  },

  setConversationDone: async (input) => {
    const result = await sql.begin(async (tx) => {
      // Same lock as turn submission: completion cannot race a new message.
      const [conversation] = await tx<{ id: string }[]>`
        SELECT id FROM ai.conversations
        WHERE id = ${input.conversationId}::uuid AND ${conversationOwnerFilter(input, "")}
          AND archived_at IS NULL FOR UPDATE
      `;
      if (!conversation) return { ok: false as const, reason: "not_found" as const };
      if (input.done) {
        const [active] = await tx<{ id: string }[]>`
          SELECT id FROM ai.turns WHERE conversation_id = ${input.conversationId}::uuid
            AND NOT COALESCE(run_config ? 'background', false) AND status IN ('queued', 'running', 'waiting_for_action') LIMIT 1
        `;
        const [pending] =
          await tx`SELECT id FROM ai.queued_messages WHERE conversation_id = ${input.conversationId}::uuid AND ${queuedMessageHoldsChat(tx)} LIMIT 1`;
        if (active || pending) return { ok: false as const, reason: "active_turn" as const };
      }
      await tx`UPDATE ai.conversations
        SET done = ${input.done}::boolean,
            last_used_at = CASE WHEN ${input.done}::boolean IS FALSE THEN now() ELSE last_used_at END
        WHERE id = ${input.conversationId}::uuid`;
      return { ok: true as const };
    });
    if (!result.ok) return result;
    const conversation = await loadConversationSummary(input);
    return conversation ? { ok: true as const, conversation } : { ok: false as const, reason: "not_found" as const };
  },

  archiveConversation: async (input) =>
    sql.begin(async (tx) => {
      // Read the active turn in a fresh statement after acquiring the promotion lock. A single UPDATE could wait on
      // an in-flight promotion and then keep its older NOT EXISTS snapshot, archiving a chat whose turn just started.
      const [chat] = await tx`SELECT id FROM ai.conversations WHERE id=${input.conversationId}::uuid
      AND ${conversationOwnerFilter(input, "", true)}
      AND archived_at IS NULL FOR UPDATE`;
      if (!chat) return false;
      // Archiving considers pending learning work once, just like learning being
      // off at completion. Restoring cannot backfill these turns or receipts.
      const rows = await tx<{ id: string; discardedQueuedMessages: number; cancelledIds: string[] }[]>`
      WITH archived AS (
        UPDATE ai.conversations
        SET archived_at = now(), pinned_at = NULL, queue_held_at = NULL
        WHERE id = ${input.conversationId}
          AND ${conversationOwnerFilter(input, "", true)}
          AND archived_at IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM ai.turns
            WHERE conversation_id = ai.conversations.id
              AND status IN ('queued', 'running', 'waiting_for_action')
          )
        RETURNING id
      ), expired_queue AS (
        -- Archiving lets the chat's waiting messages lapse; a running or waiting turn still keeps the chat (#108).
        -- Like a cancel, a lapsed entry keeps no content or files.
        UPDATE ai.queued_messages SET status = 'cancelled', error = 'chat_archived', send_requested_at = NULL,
          submission = CASE WHEN submission->'runConfig' ? 'send' THEN jsonb_build_object('runConfig',jsonb_build_object('send',submission#>'{runConfig,send}','turnTrigger',submission#>'{runConfig,turnTrigger}')) ELSE '{}'::jsonb END, content = '[]'::jsonb
        WHERE conversation_id IN (SELECT id FROM archived) AND ${queuedMessageHoldsChat(tx)}
        RETURNING id,origin
      ), expired_files AS (
        DELETE FROM ai.queued_message_files WHERE message_id IN (SELECT id FROM expired_queue)
      ), considered_turns AS (
        UPDATE ai.turns
        SET memory_learned_at = completed_at,
            memory_learn_failed_at = NULL,
            memory_learn_fail_count = 0
        WHERE conversation_id IN (SELECT id FROM archived)
          AND status = 'completed'
          AND memory_learned_at IS NULL
      ), reviewed_evidence AS (
        UPDATE ai.memory_workflow_evidence
        SET reviewed_at = now()
        WHERE conversation_id IN (SELECT id FROM archived)
          AND reviewed_at IS NULL
      )
      SELECT id, (SELECT count(*)::int FROM expired_queue) AS "discardedQueuedMessages",
        ARRAY(SELECT id::text FROM expired_queue WHERE origin->>'kind'='chat') AS "cancelledIds" FROM archived
    `;
      for (const id of rows[0]?.cancelledIds ?? []) await appendAiQueuedChatDone(id, tx);
      return rows[0] ? { discardedQueuedMessages: rows[0].discardedQueuedMessages } : false;
    }),

  restoreConversation: async (input) => {
    // Restore never backfills: everything completed beforehand counts as considered,
    // including chats archived before archiving retired pending learning work.
    const rows = await sql<{ id: string }[]>`
      WITH restored AS (
        UPDATE ai.conversations
        SET archived_at = NULL
        WHERE id = ${input.conversationId}
          AND ${conversationOwnerFilter(input, "", true)}
          AND archived_at IS NOT NULL
        RETURNING id
      ), considered_turns AS (
        UPDATE ai.turns
        SET memory_learned_at = completed_at,
            memory_learn_failed_at = NULL,
            memory_learn_fail_count = 0
        WHERE conversation_id IN (SELECT id FROM restored)
          AND status = 'completed'
          AND memory_learned_at IS NULL
      ), reviewed_evidence AS (
        UPDATE ai.memory_workflow_evidence
        SET reviewed_at = now()
        WHERE conversation_id IN (SELECT id FROM restored)
          AND reviewed_at IS NULL
      )
      SELECT id FROM restored
    `.catch((error: unknown) => {
      if (isUniqueViolation(error, "idx_ai_conversations_active_place")) throw new AiConversationRestoreConflict();
      throw error;
    });
    return rows[0] ? loadConversationSummary(input) : null;
  },

  markConversationViewed: async (input) => {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.conversations
      SET last_viewed_at = now()
      WHERE id = ${input.conversationId}
        AND ${conversationOwnerFilter(input, "", true)}
        AND archived_at IS NULL
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  listEnrichmentCandidates: async (input) => {
    const limit = Math.min(Math.max(input.limit, 1), 100);
    const onlyId = input.conversationId ?? null;
    // dirty_as_of carries updated_at at full microsecond precision (::text
    // round-trips losslessly); the ISO field is millisecond-truncated and
    // must never be written back as enriched_at.
    // Failure backoff: 5min * 2^fail_count, capped at 2^7 (~10.7h).
    // A manual reindex (conversationId set) skips the dirty and backoff checks.
    const rows = await sql<(ConversationRow & { dirty_as_of: string })[]>`
      SELECT c.*, c.updated_at::text AS dirty_as_of
      FROM ai.conversations c
      WHERE c.archived_at IS NULL
        AND (${onlyId}::uuid IS NULL OR c.id = ${onlyId}::uuid)
        AND (
          ${onlyId}::uuid IS NOT NULL
          OR (
            (c.enriched_at IS NULL OR c.updated_at > c.enriched_at)
            AND (
              c.enrich_failed_at IS NULL
              OR c.enrich_failed_at + (interval '5 minutes' * pow(2, LEAST(c.enrich_fail_count, 7))) < now()
            )
          )
        )
        AND EXISTS (SELECT 1 FROM ai.messages m WHERE m.conversation_id = c.id)
        AND NOT EXISTS (
          SELECT 1 FROM ai.turns t
          WHERE t.conversation_id = c.id AND NOT COALESCE(t.run_config ? 'background', false) AND t.status IN ('queued', 'running', 'waiting_for_action')
        )
      ORDER BY c.updated_at ASC
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      ...rowToConversation(row),
      dirtyAsOf: row.dirty_as_of,
      enrichFailCount: row.enrich_fail_count ?? 0,
    }));
  },

  applyEnrichment: async (input) => {
    const title = input.title?.trim();
    const description = input.description?.trim();
    await sql`
      UPDATE ai.conversations
      SET keywords = ${toPgTextArray(input.keywords)}::text[],
          search_summary = ${input.searchSummary.trim()},
          title = COALESCE(${title ?? null}, title),
          title_source = CASE WHEN ${title ?? null}::text IS NOT NULL THEN 'auto' ELSE title_source END,
          description = COALESCE(${description ?? null}, description),
          description_source = CASE WHEN ${description ?? null}::text IS NOT NULL THEN 'auto' ELSE description_source END,
          enriched_at = ${input.dirtyAsOf}::timestamptz,
          enrich_failed_at = NULL,
          enrich_fail_count = 0
      WHERE id = ${input.conversationId}
    `;
  },

  markEnrichmentFailed: async (input) => {
    await sql`
      UPDATE ai.conversations
      SET enrich_failed_at = now(), enrich_fail_count = enrich_fail_count + 1
      WHERE id = ${input.conversationId}
    `;
  },

  recordEnrichmentRun: async (input) => {
    await sql`
      INSERT INTO ai.enrichment_runs (conversation_id, status, trigger, model_profile_id, mode, duration_ms, title_updated, keywords_count, error)
      VALUES (
        ${input.conversationId},
        ${input.status},
        ${input.trigger},
        ${input.modelId ?? null},
        ${input.mode ?? null},
        ${input.durationMs ?? null},
        ${input.titleUpdated ?? false},
        ${input.keywordsCount ?? 0},
        ${input.error?.slice(0, 500) ?? null}
      )
    `;
    // Retention: keep the newest 20 runs per conversation.
    await sql`
      DELETE FROM ai.enrichment_runs
      WHERE conversation_id = ${input.conversationId}
        AND id NOT IN (
          SELECT id FROM ai.enrichment_runs
          WHERE conversation_id = ${input.conversationId}
          ORDER BY created_at DESC
          LIMIT 20
        )
    `;
  },

  listEnrichmentRuns: async (input) => {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
    const rows = await sql<EnrichmentRunRow[]>`
      SELECT * FROM ai.enrichment_runs
      WHERE conversation_id = ${input.conversationId}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `;
    return rows.map(rowToEnrichmentRun);
  },

  getEnrichmentStatus: async (input) => {
    const rows = await sql<
      { enriched_at: Date | string | null; dirty: boolean; enrich_fail_count: number | null; keywords: string[] | null }[]
    >`
      SELECT enriched_at, (enriched_at IS NULL OR updated_at > enriched_at) AS dirty, enrich_fail_count, keywords
      FROM ai.conversations
      WHERE id = ${input.conversationId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      enrichedAt: row.enriched_at ? iso(row.enriched_at) : null,
      dirty: row.dirty,
      enrichFailCount: row.enrich_fail_count ?? 0,
      keywords: row.keywords ?? [],
    };
  },

  getEnrichmentOverview: async (): Promise<AiEnrichmentOverview> => {
    const [summary] = await sql<
      Array<{
        total_conversations: number | string;
        dirty_conversations: number | string;
        failed_conversations: number | string;
        oldest_dirty_at: Date | string | null;
        last_run_at: Date | string | null;
        avg_duration_ms: number | string | null;
        failed_runs_24h: number | string;
        total_runs_24h: number | string;
      }>
    >`
      WITH conversation_summary AS (
        SELECT
          count(*)::int AS total_conversations,
          count(*) FILTER (WHERE enriched_at IS NULL OR updated_at > enriched_at)::int AS dirty_conversations,
          count(*) FILTER (WHERE enrich_fail_count > 0)::int AS failed_conversations,
          min(updated_at) FILTER (WHERE enriched_at IS NULL OR updated_at > enriched_at) AS oldest_dirty_at
        FROM ai.conversations
        WHERE archived_at IS NULL
      ),
      run_summary AS (
        SELECT
          max(created_at) AS last_run_at,
          round(avg(duration_ms) FILTER (WHERE duration_ms IS NOT NULL))::int AS avg_duration_ms,
          count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS total_runs_24h,
          count(*) FILTER (WHERE status = 'failed' AND created_at >= now() - interval '24 hours')::int AS failed_runs_24h
        FROM ai.enrichment_runs
      )
      SELECT *
      FROM conversation_summary
      CROSS JOIN run_summary
    `;
    const recentRows = await sql<EnrichmentRunRow[]>`
      SELECT r.*, c.title AS conversation_title
      FROM ai.enrichment_runs r
      JOIN ai.conversations c ON c.id = r.conversation_id
      WHERE c.archived_at IS NULL
      ORDER BY r.created_at DESC
      LIMIT 8
    `;
    const totalRuns24h = intValue(summary?.total_runs_24h);
    const failedRuns24h = intValue(summary?.failed_runs_24h);
    return {
      totalConversations: intValue(summary?.total_conversations),
      dirtyConversations: intValue(summary?.dirty_conversations),
      failedConversations: intValue(summary?.failed_conversations),
      oldestDirtyAt: summary?.oldest_dirty_at ? iso(summary.oldest_dirty_at) : null,
      lastRunAt: summary?.last_run_at ? iso(summary.last_run_at) : null,
      avgDurationMs: numberOrNull(summary?.avg_duration_ms),
      failedRuns24h,
      totalRuns24h,
      errorRate24h: totalRuns24h > 0 ? (failedRuns24h / totalRuns24h) * 100 : 0,
      recentRuns: recentRows.map(rowToEnrichmentOverviewRun),
    };
  },

  listMessages: async (input) => {
    // Human view: compacted messages stay visible; superseded (compacted)
    // summaries are hidden. The active summary sorts after archived rows
    // sharing its checkpoint seq, marking where the model context begins.
    const rows = await sql<(MessageRow & CapabilityMigrationHistoryRow)[]>`
      SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
        usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
        feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
        ${compactReviewMetaSql(todoMetaJson())} AS meta,
        migrated_turn_id, migrated_last_assistant_id
      FROM ai.messages
      ${capabilityMigrationHistoryJoin(sql)}
      WHERE conversation_id = ${input.conversationId}
        AND NOT (kind = 'summary' AND compacted_at IS NOT NULL)
      ORDER BY seq ASC, (kind = 'summary')::int ASC
    `;
    return projectAiMaps(rows.map((row) => projectCapabilityMigrationError(rowToMessage(row), row)));
  },

  listMessagesPage: async (input) => {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const beforeSeq = Number.isFinite(input.beforeSeq) ? (input.beforeSeq ?? null) : null;
    // Window by DISTINCT seq: a seq group (archived rows + their compaction
    // summary share one seq) is never split, so `beforeSeq = min(seq)` is a
    // lossless cursor. Same visibility rules as listMessages.
    const rows = await sql<(MessageRow & CapabilityMigrationHistoryRow)[]>`
      WITH page_seqs AS (
        SELECT DISTINCT seq
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND (${beforeSeq}::int IS NULL OR seq < ${beforeSeq})
          AND NOT (kind = 'summary' AND compacted_at IS NOT NULL)
        ORDER BY seq DESC
        LIMIT ${limit}
      )
      SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
        usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
        feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
        ${compactReviewMetaSql(todoMetaJson())} AS meta,
        migrated_turn_id, migrated_last_assistant_id
      FROM ai.messages
      ${capabilityMigrationHistoryJoin(sql)}
      WHERE conversation_id = ${input.conversationId}
        AND seq IN (SELECT seq FROM page_seqs)
        AND NOT (kind = 'summary' AND compacted_at IS NOT NULL)
      ORDER BY seq ASC, (kind = 'summary')::int ASC
    `;
    const messages = await projectAiMaps(rows.map((row) => projectCapabilityMigrationError(rowToMessage(row), row)));
    const oldestSeq = messages[0]?.seq;
    if (oldestSeq === undefined) return { messages, hasMore: false };
    const older = await sql<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND seq < ${oldestSeq}
          AND NOT (kind = 'summary' AND compacted_at IS NOT NULL)
      ) AS exists
    `;
    return { messages, hasMore: Boolean(older[0]?.exists) };
  },

  searchConversationMessages: async (input) => {
    const query = input.query.trim();
    if (!query) return { messages: [] };
    const beforeSeq = input.beforeSeq && input.beforeSeq > 0 ? Math.floor(input.beforeSeq) : null;
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 100);
    const pattern = `%${escapeLikePattern(query.toLowerCase())}%`;
    const rows = await sql<(MessageRow & { page_rank: number | string })[]>`
      WITH matching AS (
        SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
        usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
        feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
        ${compactReviewMetaSql(todoMetaJson())} AS meta, DENSE_RANK() OVER (ORDER BY seq DESC) AS page_rank
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId}::uuid
          AND role <> 'tool_result'
          AND search_text <> ''
          AND NOT (kind = 'summary' AND compacted_at IS NOT NULL)
          AND (${beforeSeq}::int IS NULL OR seq < ${beforeSeq})
          AND (LOWER(search_text) LIKE ${pattern} OR search_document @@ websearch_to_tsquery('simple', ${query}))
      )
      SELECT *
      FROM matching
      WHERE page_rank <= ${limit + 1}
      ORDER BY seq DESC, (kind = 'summary')::int ASC, created_at DESC, id DESC
    `;
    const page = rows.filter((row) => Number(row.page_rank) <= limit);
    return {
      messages: await projectAiMaps(page.map(rowToMessage)),
      ...(rows.some((row) => Number(row.page_rank) > limit) && page.at(-1) ? { nextCursor: String(page.at(-1)!.seq) } : {}),
    };
  },

  listConversationTimeline: async (input): Promise<AiConversationTimelineEntry[]> => {
    const rows = await sql<TimelineRow[]>`
      WITH normalized AS (
        SELECT
          id,
          short_id,
          seq,
          role,
          loop_id,
          created_at,
          CASE
            WHEN jsonb_typeof(message) = 'string' THEN (message #>> '{}')::jsonb
            ELSE message
          END AS payload,
          CASE
            WHEN meta IS NULL THEN NULL
            WHEN jsonb_typeof(meta) = 'string' THEN (meta #>> '{}')::jsonb
            ELSE meta
          END AS meta_payload
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND kind = 'message'
          AND role IN ('user', 'assistant')
      ),
      message_text AS (
        SELECT
          normalized.*,
          COALESCE((
            SELECT string_agg(part ->> 'text', '' ORDER BY ordinal)
            FROM jsonb_array_elements(COALESCE(payload -> 'content', '[]'::jsonb)) WITH ORDINALITY AS content(part, ordinal)
            WHERE part ->> 'type' = 'text'
              AND NOT starts_with(COALESCE(part ->> 'text', ''), 'Attached files for this message:')
          ), '') AS visible_text,
          COALESCE((
            SELECT count(*) FILTER (WHERE part ->> 'type' = 'file')
              + sum(regexp_count(COALESCE(part ->> 'text', ''), '<attachment path='))
              + sum(regexp_count(COALESCE(part ->> 'text', ''), '--- file: '))
            FROM jsonb_array_elements(COALESCE(payload -> 'content', '[]'::jsonb)) AS content(part)
          ), 0) AS input_file_count
        FROM normalized
      ),
      user_rows AS (
        SELECT
          message_text.*,
          lead(seq) OVER (ORDER BY seq ASC) AS next_user_seq
        FROM message_text
        WHERE role = 'user'
      ),
      tool_summary AS (
        SELECT
          turn_id::text AS loop_id,
          count(*)::int AS tool_count,
          count(*) FILTER (WHERE tool_name = 'present' AND status = 'completed')::int AS output_file_count
        FROM ai.tool_calls
        WHERE conversation_id = ${input.conversationId}
        GROUP BY turn_id
      )
      SELECT
        users.short_id AS id,
        users.seq,
        users.meta_payload->'modelReplacement' AS model_replacement,
        COALESCE(timeline_turn.short_id, users.loop_id) AS loop_id,
        left(
          regexp_replace(
            regexp_replace(users.visible_text, '<attachment path="[^"]+" media-type="[^"]*" size="[0-9]+" />', '', 'g'),
            '\\s+',
            ' ',
            'g'
          ),
          240
        ) AS user_preview,
        left(COALESCE((
          SELECT string_agg(regexp_replace(assistant.visible_text, '\\s+', ' ', 'g'), ' ' ORDER BY assistant.seq)
          FROM message_text assistant
          WHERE assistant.role = 'assistant'
            AND assistant.seq > users.seq
            AND (users.next_user_seq IS NULL OR assistant.seq < users.next_user_seq)
        ), ''), 320) AS assistant_preview,
        COALESCE(users.meta_payload ? 'steerId', false) AS is_steer,
        users.input_file_count,
        COALESCE(tools.output_file_count, 0) AS output_file_count,
        COALESCE(tools.tool_count, 0) AS tool_count,
        users.created_at
      FROM user_rows users
      LEFT JOIN tool_summary tools ON tools.loop_id = users.loop_id
      LEFT JOIN ai.turns timeline_turn ON timeline_turn.id::text = users.loop_id
      ORDER BY users.seq ASC
    `;
    return rows.map((row) => ({
      id: row.id,
      seq: Number(row.seq),
      loopId: row.loop_id,
      ...(row.model_replacement ? { modelReplacement: row.model_replacement } : {}),
      userPreview: row.user_preview?.trim() || "Message",
      assistantPreview: row.assistant_preview?.trim() || "",
      isSteer: Boolean(row.is_steer),
      inputFileCount: Number(row.input_file_count ?? 0),
      outputFileCount: Number(row.output_file_count ?? 0),
      toolCount: Number(row.tool_count ?? 0),
      createdAt: iso(row.created_at),
    }));
  },

  listChoiceMessages: async ({ conversationId, fromSeq }) => (await choiceMessageRows(sql, conversationId, fromSeq)).map(rowToMessage),

  listContextMessages: async (input) => {
    const rows = await sql<MessageRow[]>`
      SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
        usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
        feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
        ${compactReviewMetaSql(todoMetaJson())} AS meta
      FROM ai.messages
      WHERE conversation_id = ${input.conversationId}
        AND compacted_at IS NULL
        AND NOT COALESCE(${todoMetaJson()} ?| ARRAY['wakeupEvent','chatDone'], false)
      ORDER BY seq ASC
    `;
    return projectAiMaps(rows.map(rowToMessage).map(aiCodeDecisionContext));
  },

  listQuoteSources: async (input) => {
    if (input.messageIds.length === 0) return [];
    const ids = toPgTextArray([...input.messageIds]);
    // One statement. Of a quoted answer only its non-empty text parts are read, and only when the whole answer, its
    // parts and the blank line between its messages, stays within the bound: the length is summed before any text
    // leaves the database, and a longer answer returns one row that says so, without text.
    // The work per quoted turn needs no bound of its own: it reads a turn of the person's own chat that the chat view
    // loads in full each time it opens, at most ten quotes per send, each turn once.
    const rows = await sql<
      {
        part: "quoted" | "answer" | "over";
        short_id: string | null;
        role: string;
        loop_id: string | null;
        seq: number;
        message: Message | null;
        quotes: AiMessageQuote[] | null;
        automation: boolean;
        text: string | null;
      }[]
    >`
      WITH quoted AS (
        SELECT short_id, role, loop_id, seq, message, meta
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId} AND kind = 'message' AND short_id = ANY(${ids}::text[])
      ),
      -- The quoted answers' messages: those of a quoted turn through the (conversation_id, loop_id, seq) index, and a
      -- quoted answer outside any turn by its own id. Nothing outside the chat or these turns is read.
      answer_messages AS (
        SELECT m.loop_id::text AS answer_key, m.seq, m.message
        FROM ai.messages m
        WHERE m.conversation_id = ${input.conversationId} AND m.loop_id IS NOT NULL
          AND m.loop_id IN (SELECT loop_id FROM quoted WHERE role = 'assistant' AND loop_id IS NOT NULL)
          AND m.kind = 'message' AND m.role = 'assistant'
        UNION ALL
        SELECT m.short_id, m.seq, m.message
        FROM ai.messages m
        WHERE m.conversation_id = ${input.conversationId} AND m.short_id = ANY(${ids}::text[])
          AND m.loop_id IS NULL AND m.kind = 'message' AND m.role = 'assistant'
      ),
      parts AS (
        SELECT a.answer_key, a.seq, c.ord, c.part->>'text' AS text
        FROM answer_messages a
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(a.message->'content') = 'array' THEN a.message->'content' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS c(part, ord)
        WHERE c.part->>'type' = 'text' AND c.part->>'text' <> ''
      ),
      answers AS (
        SELECT answer_key, SUM(length(text)) + 2 * (COUNT(DISTINCT seq) - 1) AS length
        FROM parts
        GROUP BY answer_key
      )
      SELECT 'quoted' AS part, short_id, role, loop_id, seq, 0::bigint AS ord,
        CASE WHEN role = 'user' THEN message END AS message,
        CASE WHEN role = 'user' THEN meta->'quotes' END AS quotes,
        COALESCE(role = 'user' AND meta->'codeOrigin' IS NOT NULL, false) AS automation,
        NULL AS text
      FROM quoted
      UNION ALL
      SELECT 'answer', p.answer_key, 'assistant', NULL, p.seq, p.ord, NULL, NULL, false, p.text
      FROM parts p JOIN answers a USING (answer_key)
      WHERE a.length <= ${AI_MESSAGE_SEARCH_TEXT_MAX_CHARS}
      UNION ALL
      SELECT 'over', answer_key, 'assistant', NULL, 0, 0, NULL, NULL, false, NULL
      FROM answers
      WHERE length > ${AI_MESSAGE_SEARCH_TEXT_MAX_CHARS}
      ORDER BY seq ASC, ord ASC
    `;
    return rows.map((row): AiQuoteSourceRow => {
      if (row.part === "answer") return { part: "answer", key: row.short_id ?? "", seq: row.seq, text: row.text ?? "" };
      if (row.part === "over") return { part: "over", key: row.short_id ?? "" };
      return {
        part: "quoted",
        shortId: row.short_id ?? "",
        role: row.role,
        loopId: row.loop_id,
        message: row.message,
        quotes: row.quotes ?? undefined,
        automation: row.automation,
      };
    });
  },
  listTurnMessages: async (input) => {
    const rows = await sql<MessageRow[]>`
      SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
        usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
        feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
        ${compactReviewMetaSql(todoMetaJson())} AS meta
      FROM (SELECT ${turnMessageColumns()} FROM ai.messages UNION ALL SELECT ${turnMessageColumns()} FROM ai.task_messages) messages
      WHERE conversation_id = ${input.conversationId}
        AND loop_id = ${input.loopId}
        AND (${input.includeCompacted ?? false} OR compacted_at IS NULL)
      ORDER BY seq ${input.limit === undefined ? sql`ASC` : sql`DESC`}
      ${input.limit === undefined ? sql`` : sql`LIMIT ${input.limit}`}
    `;
    return projectAiMaps((input.limit === undefined ? rows : rows.reverse()).map(rowToMessage));
  },

  setMessageFeedback: async (input) => {
    const reasons = input.feedback.rating === "down" ? input.feedback.reasons : [];
    const comment = input.feedback.comment?.trim() || null;
    const rows = await sql<MessageRow[]>`
      UPDATE ai.messages
      SET feedback_rating = ${input.feedback.rating === "up" ? 1 : -1},
          feedback_reasons = ${toPgTextArray(reasons)}::text[],
          feedback_comment = ${comment},
          feedback_updated_at = now()
      WHERE conversation_id = ${input.conversationId}::uuid
        AND short_id = ${input.messageShortId}
        AND kind = 'message'
        AND role = 'assistant'
      RETURNING *
    `;
    return rows[0] ? (rowToMessage(rows[0]).feedback ?? null) : null;
  },

  clearMessageFeedback: async (input) => {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.messages
      SET feedback_rating = NULL,
          feedback_reasons = '{}'::text[],
          feedback_comment = NULL,
          feedback_updated_at = NULL
      WHERE conversation_id = ${input.conversationId}::uuid
        AND short_id = ${input.messageShortId}
        AND kind = 'message'
        AND role = 'assistant'
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  copyMessages: async (input) => {
    const throughSeq = Math.floor(input.throughSeq);
    if (!Number.isFinite(throughSeq) || throughSeq <= 0) return;

    await sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.targetConversationId} FOR UPDATE`;
      // Copies keep their original send time because Recent orders by it.
      await tx`
        INSERT INTO ai.messages (
          short_id,
          conversation_id,
          seq,
          kind,
          role,
          message,
          search_text,
          loop_id,
          model_profile_id,
          provider_model,
          usage,
          stop_reason,
          loop_aggregate,
          loop_done_reason,
          meta,
          compacted_at,
          created_at
        )
        SELECT
          short_id,
          ${input.targetConversationId},
          seq,
          kind,
          role,
          message,
          search_text,
          loop_id,
          model_profile_id,
          provider_model,
          usage,
          stop_reason,
          loop_aggregate,
          loop_done_reason,
          ${copiedMessageMetaJson()},
          compacted_at,
          created_at
        FROM ai.messages
        WHERE conversation_id = ${input.sourceConversationId}
          AND ${copiedContext(input.sourceConversationId, throughSeq)}
          AND seq <= ${throughSeq}
        ORDER BY seq ASC
      `;
      await tx`UPDATE ai.conversations SET updated_at = now() WHERE id = ${input.targetConversationId}`;
    });
  },

  truncateMessagesFrom: async (input) => {
    const fromSeq = Math.floor(input.fromSeq);
    if (!Number.isFinite(fromSeq) || fromSeq <= 0) return;

    await sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      await tx`
        DELETE FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND compacted_at IS NULL
          AND seq >= ${fromSeq}
          AND NOT COALESCE(meta ? 'chatDone', false)
      `;
      await tx`UPDATE ai.conversations SET updated_at = now() WHERE id = ${input.conversationId}`;
    });
  },

  setLatestAssistantLoopAggregate: async (input) => {
    const loopId = input.loopId ?? null;
    await sql`
      UPDATE ai.messages
      SET loop_aggregate = ${JSON.stringify(input.aggregate)}::text::jsonb,
          loop_done_reason = ${input.doneReason}
      WHERE id = (
        SELECT id
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND compacted_at IS NULL
          AND kind = 'message'
          AND role = 'assistant'
          AND (${loopId}::text IS NULL OR loop_id = ${loopId})
        ORDER BY seq DESC
        LIMIT 1
      )
    `;
  },

  compactMessages: async (input) => {
    if (
      input.summary.role !== "assistant" ||
      input.summary.stopReason !== "stop" ||
      !input.summary.content.some((block) => block.type === "text" && block.text.trim())
    )
      throw new Error("AI compaction requires a complete, nonempty summary.");
    const checkpointSeq = Math.floor(input.checkpointSeq);
    if (!Number.isSafeInteger(input.checkpointSeq) || checkpointSeq <= 0) throw new Error("Invalid AI summary checkpoint.");
    const retained = input.retainedSeqs ?? [];
    if (retained.some((seq, i) => !Number.isSafeInteger(seq) || seq <= (retained[i - 1] ?? 0) || seq > checkpointSeq))
      throw new Error("Invalid retained AI input.");

    await sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      if (input.leaseOwner) {
        const [turn] = await tx`
          SELECT id FROM ai.turns WHERE id = ${input.turnId ?? null} AND conversation_id = ${input.conversationId}::uuid
            AND status IN ('running', 'waiting_for_action') AND lease_owner = ${input.leaseOwner}
            AND lease_expires_at > now() AND cancel_requested_at IS NULL
          FOR UPDATE
        `;
        if (!turn) throw new Error("AI turn lost its lease before the summary was saved.");
      }
      const [checkpoint] = await tx`
        SELECT id FROM ai.messages
        WHERE conversation_id = ${input.conversationId} AND compacted_at IS NULL
          AND kind = 'message' AND seq = ${checkpointSeq} AND ${visibleToTurn(input.turnId)}
        FOR UPDATE
      `;
      if (!checkpoint) throw new Error("Stale AI summary checkpoint.");
      if (retained.length) {
        const originals = await tx`
          SELECT seq FROM ai.messages
          WHERE conversation_id = ${input.conversationId}::uuid AND kind = 'message' AND role = 'user'
            AND seq = ANY(${toPgTextArray(retained.map(String))}::int[]) AND ${visibleToTurn(input.turnId)}
          FOR UPDATE
        `;
        if (originals.length !== retained.length) throw new Error("Missing retained AI input.");
      }

      const plans = await tx<{ plan: unknown }[]>`
        SELECT CASE WHEN role = 'tool_result' THEN ${todoMessageJson()}->'result' ELSE ${todoMetaJson()}->'todoPlan' END AS plan
        FROM ai.messages WHERE conversation_id = ${input.conversationId} AND seq <= ${checkpointSeq}
          AND ${visibleToTurn(input.turnId)}
          AND ((role = 'tool_result' AND ${todoMessageJson()}->>'name' = 'todo_write' AND COALESCE(${todoMessageJson()}->>'isError','false') = 'false') OR ${todoMetaJson()} ? 'todoPlan')
        ORDER BY seq DESC, id DESC LIMIT 1
      `;
      const todoPlan = parseAiTodoPlan(plans[0]?.plan);
      const archived = await tx<{ count: number }[]>`
        WITH archived AS (
          UPDATE ai.messages
          SET compacted_at = now()
          WHERE conversation_id = ${input.conversationId}
            AND compacted_at IS NULL
            AND seq <= ${checkpointSeq}
            AND ${visibleToTurn(input.turnId)}
          RETURNING id
        )
        SELECT COUNT(*)::int AS count FROM archived
      `;

      await insertMessageLocked(
        {
          conversationId: input.conversationId,
          message:
            todoPlan && input.summary.role === "assistant"
              ? {
                  ...input.summary,
                  content: [
                    ...input.summary.content,
                    { type: "text", text: `Working plan at this checkpoint:\n${JSON.stringify(todoPlan)}` },
                  ],
                }
              : input.summary,
          kind: "summary",
          seq: checkpointSeq,
          loopId: null,
          modelId: input.modelId ?? null,
          meta: {
            compactedCount: archived[0]?.count ?? 0,
            ...(retained.length ? { retainedSeqs: retained } : {}),
            ...(todoPlan ? { todoPlan } : {}),
          },
        },
        tx,
      );
    });
  },

  createCompactionTurn: async (input) =>
    sql.begin(async (tx) => {
      const [conversation] = await tx<{ id: string }[]>`
      SELECT id FROM ai.conversations WHERE id = ${input.conversationId}::uuid AND archived_at IS NULL FOR UPDATE
    `;
      if (!conversation) throw new Error("Conversation not found.");
      const rows = await withAiShortIdForDb(
        tx,
        "idx_ai_turns_conversation_short_id",
        (attempt, shortId) => attempt<TurnRow[]>`
      INSERT INTO ai.turns (short_id, conversation_id, model_profile_id, status, run_config)
      VALUES (${shortId}, ${input.conversationId}, ${input.modelId}, 'queued',
        (${input.runConfig ? JSON.stringify(input.runConfig) : null}::text)::jsonb)
      RETURNING *
    `,
      );
      await tx`UPDATE ai.conversations SET done = CASE WHEN done IS TRUE THEN NULL ELSE done END, last_used_at = now() WHERE id = ${input.conversationId}::uuid`;
      return rowToTurn(rows[0]!);
    }),

  submitChatTurn: async (input, db) => {
    assertInteractiveChatTurn(input.runConfig);
    const submit = async (tx: SQL) => {
      const [conversation] = await tx<
        {
          draft_revision: number | string;
          project_id: string | null;
          created_by_user_id: string | null;
          archived_at: unknown;
          queue_held_at: Date | string | null;
        }[]
      >`
        SELECT draft_revision, project_id, created_by_user_id, archived_at, queue_held_at FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE
      `;
      if (!conversation) throw new AiMessageQueueConflict("Conversation not found.");
      // The dispatcher's snapshot can predate archiving; an archived chat starts no queued turn.
      if (conversation.archived_at) {
        if (input.form) throw new AiFormConflict("form_closed");
        if (input.choice) throw new AiChoiceConflict("choice_closed");
        // A queued turn names the archive for the dispatcher; a person sees the chat as gone.
        throw new AiMessageQueueConflict(input.queuedMessageId ? "Conversation is archived." : "Conversation not found.");
      }
      if (input.retrySourceTurnId) {
        const [source] = await tx<{ run_config: AiTurnRunConfig | null }[]>`
          SELECT run_config FROM ai.turns WHERE id=${input.retrySourceTurnId}::uuid AND conversation_id=${input.conversationId}::uuid`;
        const config = source?.run_config ? parseJsonValue<AiTurnRunConfig>(source.run_config) : null;
        input = {
          ...input,
          runConfig: {
            ...input.runConfig,
            // An edited retry is the person's own message; a plain retry keeps who wrote it.
            writerOrigin:
              input.retryEdited && input.runConfig.actor?.kind === "user"
                ? { kind: "person" as const, id: input.runConfig.actor.user.id }
                : config?.kind !== "compact"
                  ? config?.writerOrigin
                  : undefined,
            // The current actor starts this retry on their own allowance. Retain the receipt
            // for status, but neither the original trigger nor automation budget attribution.
            turnTrigger:
              input.runConfig.actor?.kind === "user" ? { kind: "person" as const, id: input.runConfig.actor.user.id } : undefined,
            send: config?.kind !== "compact" ? config?.send : undefined,
            codeOrigin: undefined,
            wakeup: undefined,
            inferenceBudget: undefined,
            ...(config?.kind !== "compact" && config?.sourceRestricted ? { sourceRestricted: true as const } : {}),
          },
        };
      }
      let form: ReturnType<typeof resolveAiForm> | undefined;
      if (input.form) {
        if (input.choice || input.runConfig.actor?.kind !== "user" || conversation.created_by_user_id !== input.runConfig.actor.user.id)
          throw new AiFormConflict("form_closed");
        const [busy] = await tx`SELECT id FROM ai.turns WHERE conversation_id = ${input.conversationId}::uuid
          AND status IN ('queued', 'running', 'waiting_for_action') LIMIT 1`;
        const [queued] = await tx`SELECT id FROM ai.queued_messages WHERE conversation_id = ${input.conversationId}::uuid
          AND ${queuedMessageHoldsChat(tx)} LIMIT 1`;
        if (busy || queued) throw new AiFormConflict("form_busy");
        form = resolveAiForm(
          (await formMessageRows(tx, input.conversationId, input.form)).map(rowToMessage),
          input.form,
          { locale: input.runConfig.locale ?? "en", timeZone: input.runConfig.timeZone ?? "UTC" },
          new Date().toISOString(),
        );
        input = {
          ...input,
          userMessage: { role: "user", content: [{ type: "text", text: form.text }] },
          runConfig: {
            ...input.runConfig,
            input: form.text,
            formCall: {
              callId: crypto.randomUUID(),
              appId: form.provenance.appId,
              name: form.then.entry.name,
              ...(form.then.fixedInput ? { fixedInput: true as const } : {}),
            },
          },
        };
      }
      let choice: ReturnType<typeof resolveAiChoice> | undefined;
      if (input.choice) {
        if (
          conversation.archived_at ||
          input.runConfig.actor?.kind !== "user" ||
          conversation.created_by_user_id !== input.runConfig.actor.user.id
        )
          throw new AiChoiceConflict("choice_closed");
        const [busy] = await tx`SELECT id FROM ai.turns WHERE conversation_id = ${input.conversationId}::uuid
          AND status IN ('queued', 'running', 'waiting_for_action') LIMIT 1`;
        const [queued] = await tx`SELECT id FROM ai.queued_messages WHERE conversation_id = ${input.conversationId}::uuid
          AND ${queuedMessageHoldsChat(tx)} LIMIT 1`;
        if (busy || queued) throw new AiChoiceConflict("choice_busy");
        const rows = await choiceMessageRows(tx, input.conversationId);
        choice = resolveAiChoice(rows.map(rowToMessage), input.choice, input.runConfig.locale ?? "en", new Date().toISOString());
        input = {
          ...input,
          userMessage: { role: "user", content: [{ type: "text", text: choice.text }] },
          runConfig: {
            ...input.runConfig,
            input: choice.text,
            ...(choice.then
              ? { choiceCall: { callId: crypto.randomUUID(), appId: choice.provenance.appId, query: choice.then.entry.name } }
              : {}),
          },
        };
      }
      if (input.queuedMessageId) {
        const [head] = await tx<
          {
            id: string;
            status: string;
            revision: string;
            send_requested_at: Date | string | null;
            submission: Parameters<AiConversationService["submitChatTurn"]>[0];
          }[]
        >`SELECT id,status,revision::text,send_requested_at,submission FROM ai.queued_messages WHERE conversation_id=${input.conversationId}::uuid
          AND ${queuedMessageHoldsChat(tx)} ORDER BY send_requested_at NULLS LAST, position LIMIT 1 FOR UPDATE`;
        const [busy] =
          await tx`SELECT id FROM ai.turns WHERE conversation_id = ${input.conversationId}::uuid AND NOT COALESCE(run_config ? 'background', false) AND status IN ('queued','running','waiting_for_action') LIMIT 1`;
        if (
          !head ||
          head.id !== input.queuedMessageId ||
          head.status !== "pending" ||
          busy ||
          (input.queuedMessageRevision !== undefined && input.queuedMessageRevision !== head.revision) ||
          (conversation.queue_held_at && !head.send_requested_at)
        )
          throw new Error("Queued message is no longer ready.");
        // The persisted payload, including source authority, is authoritative; caller snapshots may be stale.
        input = { ...head.submission, queuedMessageId: head.id, queuedMessageRevision: head.revision };
        assertInteractiveChatTurn(input.runConfig);
      }
      const writer = input.runConfig.writerOrigin?.kind ?? (input.runConfig.actor?.kind === "service_account" ? "automation" : "person");
      const person = writer === "person";
      if (!input.queuedMessageId) {
        if (conversation.queue_held_at && !person)
          throw new AiMessageQueueConflict("A person stopped this chat; only their next message resumes it.", "queue_held");
        const [queued] = await tx`SELECT id FROM ai.queued_messages WHERE conversation_id = ${input.conversationId}::uuid
            AND ${queuedMessageHoldsChat(tx)}
            LIMIT 1`;
        if (queued) throw new AiMessageQueueConflict("Queued messages must be sent first.", "queue_waiting");
      }
      if (input.expectedDraftRevision !== undefined && Number(conversation.draft_revision) !== input.expectedDraftRevision) {
        throw new Error("Conversation draft changed before the turn was submitted.");
      }
      if (input.expectedProjectId !== undefined && conversation.project_id !== input.expectedProjectId) {
        throw new Error("Conversation Project changed before the turn was submitted.");
      }
      if (typeof input.truncateFromSeq === "number" && input.truncateFromSeq > 0) {
        if (input.newestSeenMessageId && !(await isNewestAiMessage(input.conversationId, input.newestSeenMessageId, tx)))
          throw new AiMessageQueueConflict("The chat has newer messages than the retry knew.", "chat_changed");
        await tx`
          DELETE FROM ai.messages
          WHERE conversation_id = ${input.conversationId}
            AND compacted_at IS NULL
            AND seq >= ${Math.floor(input.truncateFromSeq)}
            AND NOT COALESCE(meta ? 'chatDone', false)
        `;
      }
      const turnRows = await withAiShortIdForDb(
        tx,
        "idx_ai_turns_conversation_short_id",
        (attempt, shortId) => attempt<TurnRow[]>`
        INSERT INTO ai.turns (
          short_id,
          conversation_id,
          model_profile_id,
          status,
          run_config
        )
        VALUES (
          ${shortId},
          ${input.conversationId},
          ${input.modelId},
          'queued',
          (${JSON.stringify(input.runConfig)}::text)::jsonb
        )
        RETURNING *
      `,
      );
      // Queue acceptance already recorded the user's interaction time. A person's own message resumes a queue that their
      // Stop held; a message written for an automation or another chat leaves the hold.
      if (!input.queuedMessageId)
        await tx`UPDATE ai.conversations SET done = CASE WHEN done IS TRUE THEN NULL ELSE done END, last_used_at = now(),
          queue_held_at = CASE WHEN ${person} THEN NULL ELSE queue_held_at END WHERE id = ${input.conversationId}::uuid`;
      const turn = rowToTurn(turnRows[0]!);
      const attachedFiles = input.runConfig.files?.attached ?? [];
      for (const file of attachedFiles) {
        const copied = input.queuedMessageId
          ? await tx<
              { path: string }[]
            >`INSERT INTO ai.turn_files(turn_id,path,bytes,media_type,size,origin,dictation_recorded_at,updated_at,version)
              SELECT ${turn.id}::uuid,path,bytes,media_type,size,origin,dictation_recorded_at,updated_at,version FROM ai.queued_message_files
              WHERE message_id = ${input.queuedMessageId}::uuid AND path = ${file.path} RETURNING path`
          : input.retrySourceTurnId
            ? await tx<{ path: string }[]>`
          INSERT INTO ai.turn_files (turn_id, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version)
          SELECT ${turn.id}::uuid, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version
          FROM ai.turn_files
          WHERE turn_id = ${input.retrySourceTurnId}::uuid
            AND path = ${file.path}
            AND size = ${file.size}
            AND media_type = ${file.mediaType}
            AND version = ${file.version ?? -1}
          RETURNING path
        `
            : await tx<{ path: string }[]>`
          INSERT INTO ai.turn_files (turn_id, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version)
          SELECT ${turn.id}::uuid, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at, version
          FROM ai.files
          WHERE conversation_id = ${input.conversationId}::uuid
            AND path = ${file.path}
            AND size = ${file.size}
            AND media_type = ${file.mediaType}
            AND version = ${file.version ?? -1}
          RETURNING path
        `;
        if (!copied[0]) throw new Error(`Attached conversation file changed before the turn was submitted: ${file.path}`);
      }
      const messageRow = await insertMessageLocked(
        {
          conversationId: input.conversationId,
          message: input.userMessage,
          loopId: turn.id,
          meta: {
            ...(input.runConfig.writerOrigin ? { writerOrigin: input.runConfig.writerOrigin } : {}),
            ...(input.expectedDraftRevision === undefined ? {} : { submittedDraftRevision: input.expectedDraftRevision }),
            ...(input.runConfig.codeOrigin ? { codeOrigin: input.runConfig.codeOrigin } : {}),
            ...(input.runConfig.writerOrigin ? { writerOrigin: input.runConfig.writerOrigin } : {}),
            ...(input.runConfig.turnTrigger ? { turnTrigger: input.runConfig.turnTrigger } : {}),
            ...(input.runConfig.quotes?.length ? { quotes: input.runConfig.quotes } : {}),
            ...(choice ? { choice: choice.provenance } : {}),
            ...(form ? { form: form.provenance } : {}),
            ...(input.runConfig.codeReview ? { codeReviewStart: input.runConfig.codeReview } : {}),
            modelRequest: input.runConfig.model,
            modelResolved: input.runConfig.modelResolved,
            ...(input.runConfig.modelReplacement ? { modelReplacement: input.runConfig.modelReplacement } : {}),
          },
        },
        tx,
      );
      if (choice?.then && input.runConfig.choiceCall) {
        const entry = choice.then.entry;
        await insertMessageLocked(
          {
            conversationId: input.conversationId,
            loopId: turn.id,
            message: {
              role: "assistant",
              content: [{ type: "tool_call", id: input.runConfig.choiceCall.callId, name: entry.providerName, args: choice.then.input }],
            },
            meta: {
              toolPresentations: {
                [input.runConfig.choiceCall.callId]: {
                  kind: "capability",
                  appId: entry.appId,
                  appName: entry.display.appName,
                  title: entry.display.title,
                  appIcon: entry.app.appIcon,
                  appAccent: entry.app.appAccent,
                  capabilityKind: "query",
                },
              },
            },
          },
          tx,
        );
      }
      if (form && input.runConfig.formCall) {
        await tx`UPDATE ai.messages SET meta = COALESCE(meta, '{}'::jsonb)
            || jsonb_build_object('formAnswer', ${JSON.stringify(form.provenance)}::text::jsonb)
          WHERE id = ${form.sourceId}::uuid AND conversation_id = ${input.conversationId}::uuid`;
        const entry = form.then.entry;
        const callId = input.runConfig.formCall.callId;
        await insertMessageLocked(
          {
            conversationId: input.conversationId,
            loopId: turn.id,
            message: { role: "assistant", content: [{ type: "tool_call", id: callId, name: entry.providerName, args: form.then.input }] },
            meta: {
              toolPresentations: {
                [callId]: {
                  kind: "capability",
                  appId: entry.appId,
                  appName: entry.display.appName,
                  title: entry.display.title,
                  appIcon: entry.app.appIcon,
                  appAccent: entry.app.appAccent,
                  capabilityKind: entry.kind,
                },
              },
            },
          },
          tx,
        );
      }
      const resources = [
        ...new Map((input.resources ?? []).map((resource) => [`${resource.ref.type}\0${resource.ref.id}`, resource])).values(),
      ];
      for (const resource of resources) {
        await tx`
          INSERT INTO ai.conversation_resource_refs (
            conversation_id, resource_type, resource_id, title, preview, icon, href, context, status, source_turn_id
          ) VALUES (
            ${input.conversationId}, ${resource.ref.type}, ${resource.ref.id}, ${resource.title ?? null},
            ${resource.preview ?? null}, ${resource.icon ?? null}, ${resource.href ?? null}, ${resource.context ?? null}, ${resource.status ?? null}, ${turn.id}
          )
          ON CONFLICT (conversation_id, resource_type, resource_id)
          DO UPDATE SET
            title = COALESCE(EXCLUDED.title, ai.conversation_resource_refs.title),
            preview = COALESCE(EXCLUDED.preview, ai.conversation_resource_refs.preview),
            context = COALESCE(EXCLUDED.context, ai.conversation_resource_refs.context),
            status = COALESCE(EXCLUDED.status, ai.conversation_resource_refs.status),
            icon = COALESCE(EXCLUDED.icon, ai.conversation_resource_refs.icon),
            href = COALESCE(EXCLUDED.href, ai.conversation_resource_refs.href),
            source_turn_id = EXCLUDED.source_turn_id,
            last_seen_at = now()
        `;
      }
      if (input.expectedDraftRevision !== undefined) {
        await tx`
          UPDATE ai.conversations
          SET draft_content = '[]'::jsonb,
              draft_revision = draft_revision + 1,
              draft_updated_at = now()
          WHERE id = ${input.conversationId}::uuid
        `;
      }
      if (input.queuedMessageId) {
        await tx`UPDATE ai.queued_messages SET status = 'submitted', submitted_turn_id=${turn.id}::uuid,
          submission = CASE WHEN submission->'runConfig' ? 'send' THEN jsonb_build_object('runConfig',jsonb_build_object('send',submission#>'{runConfig,send}','turnTrigger',submission#>'{runConfig,turnTrigger}')) ELSE '{}'::jsonb END,
          content = '[]'::jsonb WHERE id = ${input.queuedMessageId}::uuid`;
        await tx`DELETE FROM ai.queued_message_files WHERE message_id = ${input.queuedMessageId}::uuid`;
      }
      return { turn, message: rowToMessage(messageRow) };
    };
    // Trusted hosts may atomically pair admission with a durable effect receipt.
    return db ? submit(db) : sql.begin(submit);
  },

  getTurnRunConfig: async (input) => {
    const rows = await sql<{ run_config: unknown }[]>`
      SELECT run_config
      FROM ai.turns
      WHERE id = ${input.turnId}::uuid
        AND conversation_id = ${input.conversationId}::uuid
      LIMIT 1
    `;
    return rows[0]?.run_config ? parseJsonValue<AiTurnRunConfig>(rows[0].run_config) : null;
  },

  getLatestTurn: async (input) => {
    const [row] = await sql<
      TurnRow[]
    >`SELECT * FROM ai.turns WHERE conversation_id = ${input.conversationId}::uuid AND NOT COALESCE(run_config ? 'background', false) AND (${input.kind ?? null}::text IS NULL OR run_config->>'kind'=${input.kind ?? null})
      ORDER BY created_at DESC, id DESC LIMIT 1`;
    return row ? rowToTurn(row) : null;
  },

  getTurn: async (input) => {
    const rows = await sql<TurnRow[]>`
      SELECT *
      FROM ai.turns
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
      LIMIT 1
    `;
    return rows[0] ? rowToTurn(rows[0]) : null;
  },

  getTurnByShortId: async (input) => {
    const rows = await sql<TurnRow[]>`
      SELECT *
      FROM ai.turns
      WHERE short_id = ${input.shortId}
        AND conversation_id = ${input.conversationId}::uuid
      LIMIT 1
    `;
    return rows[0] ? rowToTurn(rows[0]) : null;
  },

  getActiveTurn: async (input) => {
    const rows = await sql<TurnRow[]>`
      SELECT *
      FROM ai.turns
      WHERE conversation_id = ${input.conversationId}
        AND NOT COALESCE(run_config ? 'background', false)
        AND status IN ('queued', 'running', 'waiting_for_action')
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (!rows[0]) return null;
    // Routine turns are excluded above and cannot be reactivated; their archive is never live metadata.
    // The waits let a reconnecting client show work time without time spent waiting for the user.
    const [waits, metadata] = await Promise.all([
      activeTurnWaits(rows[0].id),
      sql<{ tool_reviews: Record<string, AiStoredActionReview> | null; tool_checks: Record<string, AiActionCheck> | null }[]>`
        SELECT ${compactReviewMapSql(sql`meta->'toolReviews'`)} AS tool_reviews, meta->'toolChecks' AS tool_checks
        FROM ai.messages
        WHERE conversation_id = ${input.conversationId}
          AND loop_id = ${rows[0].id}
          AND role = 'assistant'
          AND (meta ? 'toolReviews' OR meta ? 'toolChecks')
        ORDER BY seq ASC
      `,
    ]);
    // A person may re-check while the model continues. Durable checks outrank the worker's earlier live snapshot.
    const reviews = new Map(metadata.flatMap((row) => Object.entries(row.tool_reviews ?? {})));
    const checks = new Map(metadata.flatMap((row) => Object.entries(row.tool_checks ?? {})));
    return {
      turn: rowToTurn(rows[0]),
      liveBlocks: rowToLiveBlocks(rows[0]).map((block) => {
        if (block.kind !== "tool") return block;
        const snapshot = reviews.get(block.callId);
        const review = snapshot ? compactStoredReview(snapshot, { ...input, turnId: rows[0]!.id, callId: block.callId }) : undefined;
        const check = checks.get(block.callId);
        return { ...block, ...(review ? { review } : {}), ...(check ? { check } : {}) };
      }),
      liveSeq: Number(rows[0].live_seq ?? 0),
      actionWaitMs: Math.max(0, Math.round(waits.actionWaitMs)),
      waitingSince: waits.waitingSince,
    };
  },

  claimTurn: async (input) => {
    const leaseMs = boundedMs(input.leaseMs, 60_000, 5_000, 5 * 60_000);
    const runBudgetMs = Number.isFinite(input.runBudgetMs) && input.runBudgetMs >= 0 ? input.runBudgetMs : 30 * 60_000;
    const maxAttempts = Math.max(1, Math.floor(input.maxAttempts));
    const rows = await sql<TurnRow[]>`
      UPDATE ai.turns
      SET attempt = attempt + 1,
          status = 'running',
          lease_owner = ${input.leaseOwner},
          lease_expires_at = now() + (${leaseMs} * interval '1 millisecond'),
          heartbeat_at = now(),
          run_budget_ms = COALESCE(run_budget_ms, ${runBudgetMs}),
          deadline = CASE
            WHEN COALESCE(run_budget_ms, ${runBudgetMs}) = 0 THEN NULL
            WHEN ${input.from} = 'waiting' OR deadline IS NULL THEN now() + (COALESCE(run_budget_ms, ${runBudgetMs}) * interval '1 millisecond')
            ELSE deadline
          END
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND cancel_requested_at IS NULL
        AND NOT COALESCE(run_config ? 'background' OR run_config ? 'mandate', false)
        AND attempt - (
          SELECT COUNT(*)::int
          FROM ai.pending_actions
          WHERE turn_id = ${input.turnId}
            AND conversation_id = ${input.conversationId}
            AND status = 'resolved'
            AND consumed_inline = FALSE
        ) < ${maxAttempts}
        AND (
          (
            ${input.from} = 'queue'
            AND (
              status = 'queued'
              OR (status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at < now()))
            )
          )
          OR (
            ${input.from} = 'waiting'
            AND status = 'waiting_for_action'
            AND EXISTS (
              SELECT 1
              FROM ai.pending_actions action
              WHERE action.turn_id = ${input.turnId}
                AND action.conversation_id = ${input.conversationId}
                AND action.status = 'resolved'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(live_blocks) = 'array' THEN live_blocks ELSE '[]'::jsonb END
                  ) block
                  WHERE block->>'kind' = 'tool'
                    AND block->>'callId' = action.call_id
                    AND block->>'status' IN ('awaiting_approval', 'awaiting_client')
                )
            )
          )
        )
      RETURNING *
    `;
    if (!rows[0]) return null;
    const claim: AiTurnClaim = {
      turn: rowToTurn(rows[0]),
      runConfig: rows[0].run_config ? parseJsonValue<AiTurnRunConfig>(rows[0].run_config) : null,
      liveBlocks: rows[0].live_blocks ? rowToLiveBlocks(rows[0]) : null,
      liveSeq: Number(rows[0].live_seq ?? 0),
    };
    return claim;
  },

  heartbeatTurn: async (input) => {
    const leaseMs = boundedMs(input.leaseMs, 60_000, 5_000, 5 * 60_000);
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.turns
      SET heartbeat_at = now(),
          lease_expires_at = now() + (${leaseMs} * interval '1 millisecond')
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND lease_owner = ${input.leaseOwner}
        AND status = 'running'
        AND (cancel_requested_at IS NULL OR (${Boolean(input.drainingInterruption)} AND cancellation_reason = 'queue_interrupt'))
        AND (deadline IS NULL OR deadline > now())
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  suspendTurn: async (input) => {
    const waitingBudgetMs = boundedMs(input.waitingBudgetMs, 24 * 60 * 60_000, 60_000, 7 * 24 * 60 * 60_000);
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.turns
      SET status = 'waiting_for_action',
          lease_owner = NULL,
          lease_expires_at = NULL,
          heartbeat_at = now(),
          live_blocks = (${JSON.stringify(input.blocks)}::text)::jsonb,
          live_seq = ${input.seq},
          deadline = now() + (${waitingBudgetMs} * interval '1 millisecond')
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND status = 'running'
        AND lease_owner = ${input.leaseOwner}
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  saveTurnLiveState: async (input) => {
    const rows = await sql<{ id: string }[]>`
      UPDATE ai.turns
      SET live_blocks = (${JSON.stringify(input.blocks)}::text)::jsonb,
          live_seq = ${input.seq}
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND status = 'running'
        AND lease_owner = ${input.leaseOwner}
      RETURNING id
    `;
    return Boolean(rows[0]);
  },

  requestTurnAbort: async (input, options) => {
    const reason = input.reason ?? "user";
    // A person's Stop holds the foreground queue even if the target just ended. It withdraws an earlier Send now.
    // Stopping a routine's background turn does not change foreground admission or future scheduled runs.
    const rows = await (options?.db ?? sql)<TurnRow[]>`
      WITH locked_chat AS MATERIALIZED (
        -- Match completion/promotion lock order. Other cancellation reasons do not change the chat hold.
        SELECT id FROM ai.conversations WHERE id = ${input.conversationId} AND archived_at IS NULL AND ${reason} = 'user' FOR NO KEY UPDATE
      ), stopped AS (
      UPDATE ai.turns
      SET cancel_requested_at = COALESCE(cancel_requested_at, now()),
          cancellation_reason = CASE WHEN ${reason} = 'routine_deleted' THEN ${reason}
            WHEN ${reason} = 'routine_paused' AND cancellation_reason IS DISTINCT FROM 'routine_deleted' THEN ${reason}
            -- Explicit cancellation ends the turn instead of waiting on Send now's drain.
            WHEN ${reason} IN ('user', 'retry', 'service_account') AND cancellation_reason = 'queue_interrupt' THEN ${reason}
            ELSE COALESCE(cancellation_reason, ${reason}) END
      WHERE id = ${input.turnId}
        AND conversation_id = ${input.conversationId}
        AND (${reason} <> 'user' OR conversation_id = (SELECT id FROM locked_chat))
        AND status IN ('queued', 'running', 'waiting_for_action')
      RETURNING status, lease_owner, lease_expires_at, id, conversation_id, attempt, model_profile_id, created_at, completed_at, error
      ), held AS (
        UPDATE ai.conversations SET queue_held_at = now()
        WHERE id = (SELECT id FROM locked_chat) AND EXISTS (
          SELECT 1 FROM ai.turns WHERE id = ${input.turnId} AND conversation_id = ${input.conversationId}
          AND NOT COALESCE(run_config ? 'background', false)
        )
        RETURNING id
      ), withdrawn AS (
        -- Stop wins over this turn's Send now. A stale Stop must not withdraw a different turn's interrupt.
        UPDATE ai.queued_messages SET send_requested_at = NULL, interrupted_turn_id = NULL,
          interruption_deadline = NULL, interruption_client_calls = NULL, interruption_steps = NULL
        WHERE conversation_id IN (SELECT id FROM held) AND status IN ('pending','failed') AND send_requested_at IS NOT NULL
          AND (interrupted_turn_id IS NULL OR interrupted_turn_id = ${input.turnId}::uuid)
      )
      SELECT * FROM stopped
    `;
    if (!rows[0]) return { found: false };
    const row = rows[0];
    const ownerless = !row.lease_owner || !row.lease_expires_at || new Date(row.lease_expires_at).getTime() < Date.now();
    return { found: true, status: row.status, ownerless };
  },

  completeTurn: async (input) => {
    return sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id=${input.conversationId}::uuid FOR NO KEY UPDATE`;
      const turnRows = await tx<{ id: string; cancellation_reason: string | null; delegated: boolean }[]>`
        SELECT id,cancellation_reason,run_config#>>'{writerOrigin,kind}'='chat' AND run_config#>>'{send,id}' IS NOT NULL AS delegated
        FROM ai.turns
        WHERE id = ${input.turnId}
          AND conversation_id = ${input.conversationId}
          AND status IN ('queued', 'running', 'waiting_for_action')
          AND (
            (${input.leaseOwner ?? null}::text IS NOT NULL AND lease_owner = ${input.leaseOwner ?? null})
            OR (
              ${input.leaseOwner ?? null}::text IS NULL
              AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < now())
            )
          )
        FOR UPDATE
      `;
      if (!turnRows[0]) return "lost" as const;

      // A late interrupt may race the model's final answer. The same row lock
      // decides the outcome, so the interrupted turn never looks completed.
      if (turnRows[0].cancellation_reason === "queue_interrupt" && input.turnError?.code !== "time_limit") {
        const [pending] = await tx`SELECT 1 FROM ai.pending_actions WHERE turn_id=${input.turnId}::uuid
          AND kind='client_tool' AND status='pending' LIMIT 1`;
        if (pending) return "waiting_for_client" as const;
        const [interruption] = await tx<{ expired: boolean; call_ids: string[] }[]>`
          SELECT interruption_deadline < now() AS expired, interruption_client_calls AS call_ids FROM ai.queued_messages
          WHERE interrupted_turn_id=${input.turnId}::uuid AND status='pending' AND send_requested_at IS NOT NULL
            AND interruption_deadline IS NOT NULL`;
        if (interruption) {
          const actions = await tx<(PendingActionRow & { late: boolean })[]>`SELECT p.*,p.resolved_at > q.interruption_deadline AS late
            FROM ai.pending_actions p JOIN ai.queued_messages q ON q.interrupted_turn_id=p.turn_id
            WHERE q.interrupted_turn_id=${input.turnId}::uuid AND q.status='pending' AND q.send_requested_at IS NOT NULL
              AND p.call_id=ANY(q.interruption_client_calls)`;
          const state = queuedClientInterruptionState({
            expectedCount: interruption.call_ids.length,
            expired: interruption.expired,
            actions: actions.map((action) => ({ ...rowToPendingActionRecord(action), late: action.late })),
          });
          // The queue reconciler records the visible failure and withdraws the request.
          if (state !== "confirmed") return "waiting_for_client" as const;
        }
        await saveClientReceipts(tx, input);
        input = { ...input, status: "aborted", error: null, turnError: null };
      }
      // The person's reply stays in the chat when the turn ends before the loop could take it up. Read it only now: a reply
      // that held the turn's lock until a moment ago is not visible to the statement above.
      if (input.status === "failed") await saveClientReceipts(tx, input, true);

      if (input.status === "completed") {
        const pending = await tx<{ id: string }[]>`
          SELECT id
          FROM ai.turn_steers
          WHERE conversation_id = ${input.conversationId}
            AND turn_id = ${input.turnId}
            AND status = 'pending'
          LIMIT 1
        `;
        if (pending[0]) return "pending_steering" as const;
      }

      await tx`
        UPDATE ai.turns
        SET status = ${input.status},
            completed_at = now(),
            error = ${input.error ?? null},
            lease_owner = NULL,
            lease_expires_at = NULL,
            live_blocks = NULL
        WHERE id = ${input.turnId}
      `;
      if (input.status === "completed") {
        // Learning considers only turns that finish while it is on for the chat
        // owner; turning it on later does not reach back to this turn.
        await tx`
          UPDATE ai.turns turn
          SET memory_learned_at = turn.completed_at
          FROM ai.conversations conversation
          LEFT JOIN ai.user_prefs prefs ON prefs.user_id = conversation.created_by_user_id
          WHERE turn.id = ${input.turnId}
            AND conversation.id = turn.conversation_id
            AND NOT COALESCE(prefs.memory_learning_enabled, ${AI_MEMORY_LEARNING_DEFAULT_ENABLED})
        `;
      }
      await tx`
        UPDATE ai.pending_actions
        SET status = 'aborted', resolved_at = COALESCE(resolved_at, now())
        WHERE turn_id = ${input.turnId}
          AND status = 'pending'
      `;
      await cancelTurnApprovals(tx, input.turnId);
      if (input.status !== "completed") {
        await recordTurnEnd(tx, {
          conversationId: input.conversationId,
          turnId: input.turnId,
          reason: input.status === "aborted" ? "aborted" : "error",
          turnError: input.status === "failed" ? (input.turnError ?? { code: "failed" }) : null,
        });
        await tx`
          UPDATE ai.turn_steers
          SET status = 'discarded', consumed_at = COALESCE(consumed_at, now())
          WHERE turn_id = ${input.turnId}
            AND status = 'pending'
        `;
      }
      if (turnRows[0].delegated) await appendAiChatDone(input.turnId, tx);
      return turnRows[0].cancellation_reason === "queue_interrupt" && input.turnError?.code !== "time_limit"
        ? ("interrupted" as const)
        : ("completed" as const);
    });
  },

  sweepTurns: async (input) => {
    const limit = Math.min(Math.max(Math.floor(input?.limit ?? 200), 1), 1_000);
    const maxAttempts = Math.max(1, Math.floor(input?.maxAttempts ?? 5));
    const result: AiTurnSweepResult = { requeued: [], failed: [], aborted: [] };
    type SweptTurn = { id: string; conversation_id: string; attempt: number; live_seq: number | string; version: string };

    /**
     * Ends one turn in the lock order of completeTurn; without `turnError` the person stopped it. `version` is the row as
     * the sweep read it: a turn that a worker finished, took up, or suspended since then is no longer the sweep's to end.
     */
    const endTurn = async (turn: SweptTurn, status: "failed" | "aborted", turnError: AiTurnError | null): Promise<void> => {
      const target = { conversationId: turn.conversation_id, turnId: turn.id };
      // The sweep does not know a turn's language; the chat words the recorded reason in the reader's.
      const error = turnError && status === "failed" ? aiTurnErrorText({ code: turnError.code }, "en") : null;
      const end = sql.begin(async (tx) => {
        await tx`SELECT id FROM ai.conversations WHERE id = ${turn.conversation_id}::uuid FOR NO KEY UPDATE`;
        const [ended] = await tx`
          UPDATE ai.turns
          SET status = ${status},
              completed_at = now(),
              error = COALESCE(${error}, error),
              cancellation_reason = CASE WHEN ${status} = 'aborted' THEN COALESCE(cancellation_reason, 'sweep') ELSE cancellation_reason END,
              lease_owner = NULL,
              lease_expires_at = NULL,
              live_blocks = NULL
          WHERE id = ${turn.id}::uuid AND xmin::text = ${turn.version}
          RETURNING id
        `;
        if (!ended) return false;
        // As in completeTurn, a statement of its own after the lock: it also finds a reply that held the turn until now.
        if (turnError) await saveClientReceipts(tx, target, true);
        // History tells a stop from a turn that failed or whose wait expired, as it does for turns that end on their own.
        await recordTurnEnd(tx, { ...target, reason: turnError ? "error" : "aborted", turnError });
        await tx`
          UPDATE ai.pending_actions
          SET status = 'aborted', resolved_at = COALESCE(resolved_at, now())
          WHERE turn_id = ${turn.id}
            AND status = 'pending'
        `;
        await cancelTurnApprovals(tx, turn.id);
        await tx`
          UPDATE ai.turn_steers
          SET status = 'discarded', consumed_at = COALESCE(consumed_at, now())
          WHERE turn_id = ${turn.id}
            AND status = 'pending'
        `;
        return true;
      });
      const ended = await end.catch((error) => {
        // One turn that cannot be ended must not hold up the others. It stays active, so the next sweep tries again.
        logger("ai:runtime").error("AI turn could not be ended", { ...target, error });
        return false;
      });
      if (!ended) return;
      const finalized = { ...target, attempt: Number(turn.attempt), seq: Number(turn.live_seq) + 1 };
      if (error === null) result.aborted.push(finalized);
      else result.failed.push({ ...finalized, error });
    };

    // 1) Finalize turns that exhausted actual recovery attempts. Resuming a
    // resolved user/frontend action is normal progress and does not consume
    // this budget.
    const exhaustedRows = await sql<SweptTurn[]>`
        SELECT turn_row.id, turn_row.conversation_id, turn_row.attempt, turn_row.live_seq, turn_row.xmin::text AS version
        FROM ai.turns turn_row
        WHERE turn_row.cancel_requested_at IS NULL
          AND (turn_row.lease_owner IS NULL OR turn_row.lease_expires_at IS NULL OR turn_row.lease_expires_at < now())
          AND turn_row.attempt - (
            SELECT COUNT(*)::int
            FROM ai.pending_actions action
            WHERE action.turn_id = turn_row.id
              AND action.conversation_id = turn_row.conversation_id
              AND action.status = 'resolved'
              AND action.consumed_inline = FALSE
          ) >= ${maxAttempts}
          AND (
            turn_row.status = 'queued'
            OR (turn_row.status = 'running' AND (turn_row.lease_expires_at IS NULL OR turn_row.lease_expires_at < now()))
            OR (
              turn_row.status = 'waiting_for_action'
              AND EXISTS (
                SELECT 1
                FROM ai.pending_actions action
                WHERE action.turn_id = turn_row.id
                  AND action.conversation_id = turn_row.conversation_id
                  AND action.status = 'resolved'
                  AND EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements(
                      CASE
                        WHEN jsonb_typeof(turn_row.live_blocks) = 'array' THEN turn_row.live_blocks
                        ELSE '[]'::jsonb
                      END
                    ) block
                    WHERE block->>'kind' = 'tool'
                      AND block->>'callId' = action.call_id
                      AND block->>'status' IN ('awaiting_approval', 'awaiting_client')
                  )
              )
            )
          )
        LIMIT ${limit}
    `;
    for (const row of exhaustedRows) await endTurn(row, "failed", { code: "interrupted" });

    // 2) Finalize over-budget turns without a live lease.
    const budgetRows = await sql<(SweptTurn & { run_budget_ms: number | null })[]>`
        SELECT id, conversation_id, attempt, live_seq, run_budget_ms, xmin::text AS version FROM ai.turns
        WHERE status IN ('queued', 'running')
          AND (
            (deadline IS NOT NULL AND deadline < now())
            OR (status = 'queued' AND deadline IS NULL AND created_at < now() - (${AI_QUEUED_START_TIMEOUT_MS} * interval '1 millisecond'))
          )
          AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < now())
        LIMIT ${limit}
    `;
    for (const row of budgetRows) await endTurn(row, "failed", new AiRunTimeout(Number(row.run_budget_ms) || null).turnError());

    // 3) Finalize aborts: cancel-requested turns without a live lease, and expired waits.
    const abortedRows = await sql<(SweptTurn & { stopped: boolean })[]>`
        SELECT id, conversation_id, attempt, live_seq, cancel_requested_at IS NOT NULL AS stopped, xmin::text AS version FROM ai.turns
        WHERE status IN ('queued', 'running', 'waiting_for_action')
          AND (
            (cancel_requested_at IS NOT NULL AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < now())
              -- Send now's reconciler alone may end its turn: it requires a durable outcome first.
              AND NOT (cancellation_reason = 'queue_interrupt' AND EXISTS (SELECT 1 FROM ai.queued_messages q
                WHERE q.interrupted_turn_id=ai.turns.id AND q.status='pending' AND q.send_requested_at IS NOT NULL)))
            OR (status = 'waiting_for_action' AND deadline IS NOT NULL AND deadline < now())
          )
        LIMIT ${limit}
    `;
    for (const row of abortedRows) await endTurn(row, "aborted", row.stopped ? null : { code: "wait_expired" });

    // 4) Requeue crashed running turns (lease expired, still within budget).
    const requeuedRows = await sql<{ id: string; conversation_id: string }[]>`
      UPDATE ai.turns
      SET status = 'queued',
          lease_owner = NULL,
          lease_expires_at = NULL
      WHERE id IN (
        SELECT id FROM ai.turns
        WHERE status = 'running'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at < now()
          AND cancel_requested_at IS NULL
          AND (deadline IS NULL OR deadline > now())
        LIMIT ${limit}
      )
      RETURNING id, conversation_id
    `;

    // 5) Stale queued turns whose queue message may be lost — re-enqueue them too.
    const staleQueuedRows = await sql<{ id: string; conversation_id: string }[]>`
      SELECT id, conversation_id
      FROM ai.turns
      WHERE status = 'queued'
        AND cancel_requested_at IS NULL
        AND created_at < now() - (${SWEEP_STALE_QUEUED_MS} * interval '1 millisecond')
        AND (heartbeat_at IS NULL OR heartbeat_at < now() - (${SWEEP_STALE_QUEUED_MS} * interval '1 millisecond'))
      LIMIT ${limit}
    `;

    // 6) A durable action response can outlive the queue message that was meant
    // to resume it. Re-enqueue exactly the action still shown as awaiting in the
    // turn snapshot; historical responses must not unlock a later action.
    const resumableWaitingRows = await sql<{ id: string; conversation_id: string }[]>`
      SELECT turn_row.id, turn_row.conversation_id
      FROM ai.turns turn_row
      WHERE turn_row.status = 'waiting_for_action'
        AND turn_row.cancel_requested_at IS NULL
        AND (turn_row.deadline IS NULL OR turn_row.deadline > now())
        AND turn_row.attempt - (
          SELECT COUNT(*)::int
          FROM ai.pending_actions action
          WHERE action.turn_id = turn_row.id
            AND action.conversation_id = turn_row.conversation_id
            AND action.status = 'resolved'
            AND action.consumed_inline = FALSE
        ) < ${maxAttempts}
        AND EXISTS (
          SELECT 1
          FROM ai.pending_actions action
          WHERE action.turn_id = turn_row.id
            AND action.conversation_id = turn_row.conversation_id
            AND action.status = 'resolved'
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE
                  WHEN jsonb_typeof(turn_row.live_blocks) = 'array' THEN turn_row.live_blocks
                  ELSE '[]'::jsonb
                END
              ) block
              WHERE block->>'kind' = 'tool'
                AND block->>'callId' = action.call_id
                AND block->>'status' IN ('awaiting_approval', 'awaiting_client')
            )
        )
      LIMIT ${limit}
    `;

    const requeueIds = new Set<string>();
    for (const row of [...requeuedRows, ...staleQueuedRows, ...resumableWaitingRows]) {
      if (requeueIds.has(row.id)) continue;
      requeueIds.add(row.id);
      result.requeued.push({ conversationId: row.conversation_id, turnId: row.id });
    }

    return result;
  },

  savePendingTurnAction: async (input) =>
    sql.begin(async (tx) => {
      const [turn] = await tx<{ cancellation_reason: string | null }[]>`SELECT cancellation_reason FROM ai.turns
      WHERE id=${input.turnId}::uuid FOR NO KEY UPDATE`;
      if (turn?.cancellation_reason === "queue_interrupt") return false;
      await tx`
      INSERT INTO ai.pending_actions (
        approval_id,
        turn_id,
        conversation_id,
        call_id,
        kind,
        tool_name,
        args,
        message,
        review,
        approval_scope,
        allow_always,
        allow_chat,
        remember_tool_name,
        frontend_mode,
        status,
        resolved_event,
        resolved_at
      )
      VALUES (
        ${input.approvalId ?? null}::uuid,
        ${input.turnId},
        ${input.conversationId},
        ${input.callId},
        ${input.kind},
        ${input.name},
        ${JSON.stringify(input.args ?? null)}::text::jsonb,
        ${input.message ?? null},
        ${input.review ? serializeReviewSnapshot("sentence" in input.review ? storedReviewWithContent(input.review, input) : input.review) : null}::text::jsonb || COALESCE((
          SELECT jsonb_build_object('editedFields', previous.review->'editedFields')
          FROM ai.pending_actions previous
          WHERE previous.turn_id=${input.turnId} AND previous.tool_name=${input.name}
            AND regexp_replace(previous.call_id,'-approval-[0-9]+$','')=regexp_replace(${input.callId},'-approval-[0-9]+$','')
            AND previous.review ? 'editedFields'
          ORDER BY previous.created_at DESC,previous.id DESC LIMIT 1
        ), '{}'::jsonb),
        ${input.approvalScope},
        ${input.allowAlways},
        ${input.allowChat ?? input.allowAlways},
        ${input.rememberToolName ?? null},
        ${input.frontendMode ?? null},
        ${input.resolvedEvent ? "resolved" : "pending"},
        ${input.resolvedEvent ? JSON.stringify(input.resolvedEvent) : null}::text::jsonb,
        CASE WHEN ${Boolean(input.resolvedEvent)} THEN now() ELSE NULL END
      )
      ON CONFLICT (turn_id, call_id)
      DO UPDATE SET
        approval_id = EXCLUDED.approval_id,
        kind = EXCLUDED.kind,
        tool_name = EXCLUDED.tool_name,
        args = EXCLUDED.args,
        message = EXCLUDED.message,
        review = EXCLUDED.review,
        approval_scope = EXCLUDED.approval_scope,
        allow_always = EXCLUDED.allow_always,
        allow_chat = EXCLUDED.allow_chat,
        remember_tool_name = EXCLUDED.remember_tool_name,
        frontend_mode = EXCLUDED.frontend_mode
    `;
      return true;
    }),

  listPendingTurnActions: async (input) => {
    const rows = await sql<PendingActionRow[]>`
      SELECT (SELECT review_digest FROM approvals.requests WHERE id=approval_id) AS review_digest, approval_id, turn_id, conversation_id, call_id, kind, status, tool_name, args, message,
        ${compactReviewSql(sql`review`)} AS review, approval_scope, allow_always, allow_chat, remember_tool_name, frontend_mode, resolved_event
      FROM ai.pending_actions
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND status = 'pending'
      ORDER BY created_at ASC
    `;
    return rows.map(pendingActionToPublicEvent);
  },

  getPendingTurnAction: async (input) => {
    const rows = await sql<PendingActionRow[]>`
      SELECT (SELECT review_digest FROM approvals.requests WHERE id=approval_id) AS review_digest, approval_id, turn_id, conversation_id, call_id, kind, status, tool_name, args, message,
        ${compactReviewSql(sql`review`)} AS review, approval_scope, allow_always, allow_chat, remember_tool_name, frontend_mode, resolved_event
      FROM ai.pending_actions
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND call_id = ${input.callId}
      LIMIT 1
    `;
    return rows[0] ? rowToPendingActionRecord(rows[0]) : null;
  },

  findPendingTurnActionByApproval: async (input) => {
    // Keep resolved questions reachable so the same response can replay through submitAiTurnAction.
    const [row] = await sql<PendingActionRow[]>`SELECT p.*,r.review_digest FROM ai.pending_actions p
      JOIN ai.conversations c ON c.id=p.conversation_id JOIN approvals.requests r ON r.id=p.approval_id
      WHERE p.approval_id=${input.approvalId}::uuid AND c.created_by_user_id=${input.ownerUserId}::uuid
        AND r.approver_user_id=${input.ownerUserId}::uuid AND p.status IN ('pending','resolved')
        AND r.status IN ('pending','approved','rejected','consumed') AND (r.status <> 'pending' OR r.expires_at > now())
      ORDER BY p.created_at DESC,p.id DESC LIMIT 1`;
    return row ? rowToPendingActionRecord(row) : null;
  },

  listTurnToolReviews: async (input) => {
    // Only the review metadata, never the messages themselves, which can carry large tool results.
    const rows = await sql<{ tool_reviews: Record<string, AiStoredActionReview> | null }[]>`
      SELECT ${compactReviewMapSql(sql`meta->'toolReviews'`)} AS tool_reviews
      FROM (
        SELECT meta, seq, conversation_id, loop_id, role FROM ai.messages
        UNION ALL
        SELECT meta, seq, conversation_id, loop_id, role FROM ai.task_messages
      ) messages
      WHERE conversation_id = ${input.conversationId}
        AND loop_id = ${input.turnId}
        AND role = 'assistant'
        AND meta ? 'toolReviews'
      ORDER BY seq ASC
    `;
    return new Map(
      rows.flatMap((row) =>
        Object.entries(row.tool_reviews ?? {}).map(
          ([callId, review]) => [callId, compactStoredReview(review, { ...input, callId })] as const,
        ),
      ),
    );
  },

  listPendingActionRecords: async (input) => {
    const rows = await sql<PendingActionRow[]>`
      SELECT (SELECT review_digest FROM approvals.requests WHERE id=approval_id) AS review_digest, approval_id, turn_id, conversation_id, call_id, kind, status, tool_name, args, message,
        ${compactReviewSql(sql`review`)} AS review, approval_scope, allow_always, allow_chat, remember_tool_name, frontend_mode, resolved_event
      FROM ai.pending_actions
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND status = 'pending'
      ORDER BY created_at ASC
    `;
    return rows.map(rowToPendingActionRecord);
  },

  listResolvedPendingActions: async (input) => {
    const rows = await sql<PendingActionRow[]>`
      SELECT (SELECT review_digest FROM approvals.requests WHERE id=approval_id) AS review_digest, approval_id, turn_id, conversation_id, call_id, kind, status, tool_name, args, message,
        ${compactReviewSql(sql`review`)} AS review, approval_scope, allow_always, allow_chat, remember_tool_name, frontend_mode, resolved_event
      FROM ai.pending_actions
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND status = 'resolved'
      ORDER BY created_at ASC
    `;
    return rows.map(rowToPendingActionRecord);
  },

  resolvePendingTurnAction: async (input) =>
    sql.begin(async (tx) => {
      // Same order as completion: the turn first, then its pending actions. A finished turn takes no answer.
      const [turn] = await tx<{ status: AiTurnStatus }[]>`SELECT status FROM ai.turns
        WHERE id = ${input.turnId}::uuid AND conversation_id = ${input.conversationId}::uuid FOR UPDATE`;
      if (!turn || !(["queued", "running", "waiting_for_action"] as AiTurnStatus[]).includes(turn.status)) return null;
      const rows = await tx<PendingActionRow[]>`
        UPDATE ai.pending_actions
        SET status = 'resolved',
            resolved_event = ${JSON.stringify(input.event)}::text::jsonb,
            resolved_at = now()
        WHERE conversation_id = ${input.conversationId}
          AND turn_id = ${input.turnId}
          AND call_id = ${input.callId}
          AND status = 'pending'
        RETURNING *
      `;
      // A tool result is text the turn reads; from a source without a signed-in session it restricts the turn.
      if (rows[0] && input.event.type === "tool_result" && !input.signedInSession) await restrictTurnSource(tx, input);
      return rows[0] ? rowToPendingActionRecord(rows[0]) : null;
    }),

  markPendingTurnActionConsumedInline: async (input) => {
    await sql`
      UPDATE ai.pending_actions
      SET consumed_inline = TRUE
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND call_id = ${input.callId}
        AND status = 'resolved'
    `;
  },

  clearPendingTurnActions: async (input) => {
    await sql`
      WITH aborted AS (UPDATE ai.pending_actions
      SET status = 'aborted',
          resolved_at = COALESCE(resolved_at, now())
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
        AND status = 'pending'
        RETURNING approval_id)
      UPDATE approvals.requests SET status='cancelled'
      WHERE id IN (SELECT approval_id FROM aborted WHERE approval_id IS NOT NULL) AND status='pending'
    `;
  },

  enqueueTurnSteer: async (input) =>
    sql.begin(async (tx) => {
      const turnRows = await tx<TurnRow[]>`
        SELECT *
        FROM ai.turns
        WHERE id = ${input.turnId}
          AND conversation_id = ${input.conversationId}
        FOR UPDATE
      `;
      const turn = turnRows[0];
      if (!turn) return { ok: false, reason: "not_found" as const };
      const runConfig = turn.run_config ? parseJsonValue<AiTurnRunConfig>(turn.run_config) : null;
      if (runConfig?.kind === "compact") return { ok: false, reason: "not_chat" as const };
      if (!mayWriteIntoAiTurn(input.actor, runConfig?.actor)) return { ok: false, reason: "forbidden" as const };
      if (!(["queued", "running", "waiting_for_action"] as AiTurnStatus[]).includes(turn.status)) {
        return { ok: false, reason: "not_active" as const };
      }

      const existing = await tx<TurnSteerRow[]>`
        SELECT *
        FROM ai.turn_steers
        WHERE turn_id = ${input.turnId}
          AND client_request_id = ${input.clientRequestId}
        LIMIT 1
      `;
      if (existing[0]) return { ok: true, steer: rowToTurnSteer(existing[0]) };

      // Steering text from a source without a signed-in session restricts the turn it joins.
      if (!input.signedInSession) await restrictTurnSource(tx, input);
      const rows = await tx<TurnSteerRow[]>`
        INSERT INTO ai.turn_steers (conversation_id, turn_id, seq, client_request_id, text)
        VALUES (
          ${input.conversationId},
          ${input.turnId},
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM ai.turn_steers WHERE turn_id = ${input.turnId}),
          ${input.clientRequestId},
          ${input.text}
        )
        RETURNING *
      `;
      return { ok: true, steer: rowToTurnSteer(rows[0]!) };
    }),

  listTurnSteers: async (input) => {
    const rows = await sql<TurnSteerRow[]>`
      SELECT *
      FROM ai.turn_steers
      WHERE conversation_id = ${input.conversationId}
        AND turn_id = ${input.turnId}
      ORDER BY seq ASC
    `;
    return rows.map(rowToTurnSteer);
  },

  takePendingTurnSteers: async (input) =>
    sql.begin(async (tx) => {
      const ownerSql = (lock: boolean) => tx<{ id: string }[]>`
        SELECT id
        FROM ai.turns
        WHERE id = ${input.turnId}
          AND conversation_id = ${input.conversationId}
          AND status = 'running'
          AND lease_owner = ${input.leaseOwner}
          AND (cancel_requested_at IS NULL OR cancellation_reason = 'queue_interrupt')
          AND lease_expires_at > now()
        ${lock ? tx`FOR UPDATE` : tx``}
      `;
      const pendingSql = (lock: boolean) => tx<TurnSteerRow[]>`
        SELECT *
        FROM ai.turn_steers
        WHERE conversation_id = ${input.conversationId}
          AND turn_id = ${input.turnId}
          AND status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM ai.turns WHERE id = ${input.turnId} AND cancellation_reason = 'queue_interrupt')
        ORDER BY seq ASC
        ${lock ? tx`FOR UPDATE` : tx``}
      `;
      if (!(await ownerSql(false))[0]) throw new Error("AI turn lost its lease while taking steering.");
      if ((await pendingSql(false)).length === 0) return [];

      // Conversation before turn, like Send now and turn completion, so the two never deadlock.
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      if (!(await ownerSql(true))[0]) throw new Error("AI turn lost its lease while taking steering.");
      const pending = await pendingSql(true);
      const consumed: AiTurnSteer[] = [];
      for (const steer of pending) {
        const message = await insertMessageLocked(
          {
            conversationId: input.conversationId,
            message: { role: "user", content: [{ type: "text", text: steer.text }] },
            loopId: input.turnId,
            meta: { steerId: steer.id },
          },
          tx,
        );
        const rows = await tx<TurnSteerRow[]>`
          UPDATE ai.turn_steers
          SET status = 'consumed', message_id = ${message.id}, consumed_at = now()
          WHERE id = ${steer.id}
            AND status = 'pending'
          RETURNING *
        `;
        if (rows[0]) consumed.push(rowToTurnSteer(rows[0]));
      }
      return consumed;
    }),

  createSessionStore: (input): SessionStore => {
    // Nessi retains the exact user objects returned by load(). Keep the durable row identity, never
    // the provider-only turn input (which may include inline file contents).
    const userRows = new WeakMap<Message, number>();
    const messageFor = (row: AiStoredMessage): Message => {
      const message = aiCheckedQuotesOnly(
        input.turnInput !== undefined && input.turnId === row.loopId && row.message.role === "user" && !row.meta?.steerId
          ? {
              role: "user" as const,
              content:
                typeof input.turnInput === "string"
                  ? [{ type: "text" as const, text: input.turnInput }]
                  : input.turnInput.map((part) => (typeof part === "string" ? { type: "text" as const, text: part } : part)),
            }
          : row.message,
        row.meta?.quotes,
      );
      if (message.role === "user") userRows.set(message, row.seq);
      // Nessi prepares the summary transcript before the chat provider sees its request.
      return modelCapabilityMessage(message);
    };
    return {
      setResultHidden: async (ref, hidden) => {
        const changed = await sql`
        UPDATE ai.messages SET meta = COALESCE(${todoMetaJson()}, '{}'::jsonb) || jsonb_build_object('resultHidden', ${hidden}::boolean)
        WHERE id = (
          SELECT id FROM ai.messages
          WHERE conversation_id = ${input.conversationId}::uuid AND compacted_at IS NULL AND role = 'tool_result'
            AND ${todoMetaJson()}->>'resultRef' = ${ref} AND ${visibleToTurn(input.turnId ?? undefined)}
        ) AND compacted_at IS NULL AND (${input.leaseOwner ?? null}::text IS NULL OR EXISTS (
          SELECT 1 FROM ai.turns WHERE id = ${input.turnId ?? null} AND conversation_id = ${input.conversationId}::uuid
            AND status IN ('running', 'waiting_for_action') AND lease_owner = ${input.leaseOwner ?? null}
            AND lease_expires_at > now() AND cancel_requested_at IS NULL FOR UPDATE
        )) RETURNING id`;
        if (!changed.length) throw new Error("Unknown AI result in this session.");
      },
      markToolStarted: async (callId) => {
        await sql.begin(async (tx) => {
          // The conversation lock serializes sibling starts and uses the same order as message appends.
          await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId}::uuid FOR UPDATE`;
          if (input.turnId && input.leaseOwner) {
            const [owner] = await tx`SELECT id FROM ai.turns WHERE id = ${input.turnId}::uuid
            AND conversation_id = ${input.conversationId}::uuid AND status = 'running'
            AND lease_owner = ${input.leaseOwner} AND lease_expires_at > now()
            AND (cancel_requested_at IS NULL OR cancellation_reason = 'queue_interrupt') FOR UPDATE`;
            if (!owner) throw new Error("AI turn lost its lease while starting a tool.");
          }
          const [row] = await tx<{ id: string; message: Message }[]>`SELECT id, message FROM ai.messages
          WHERE conversation_id = ${input.conversationId}::uuid AND role = 'assistant' AND kind = 'message'
            AND compacted_at IS NULL AND (${input.turnId ?? null}::text IS NULL OR loop_id = ${input.turnId ?? null})
          ORDER BY seq DESC LIMIT 1 FOR UPDATE`;
          const message = row?.message;
          const call =
            message?.role === "assistant" ? message.content.find((block) => block.type === "tool_call" && block.id === callId) : undefined;
          if (!row || message?.role !== "assistant" || call?.type !== "tool_call" || call.started === true)
            throw new Error("Missing or already started AI tool call.");
          const updated = { ...message, content: message.content.map((block) => (block === call ? { ...block, started: true } : block)) };
          await tx`UPDATE ai.messages SET message = ${JSON.stringify(updated)}::text::jsonb WHERE id = ${row.id}::uuid`;
        });
      },
      load: async (): Promise<StoreEntry[]> => {
        const projectCalls = (entries: StoreEntry[]) =>
          input.turnId ? projectMigratedCapabilityCalls(sql, input.conversationId, input.turnId, entries) : Promise.resolve(entries);
        // Results delivered after this turn started belong to the next turn's context.
        // Compare durable message sequences rather than wall-clock timestamps.
        const rows = input.turnId
          ? (
              await sql<MessageRow[]>`
            SELECT id, short_id, conversation_id, seq, kind, message, loop_id, model_profile_id, provider_model,
              usage, stop_reason, loop_aggregate, loop_done_reason, compacted_at, created_at,
              feedback_rating, feedback_reasons, feedback_comment, feedback_updated_at,
              ${compactReviewMetaSql(todoMetaJson())} AS meta
            FROM ai.messages
            WHERE conversation_id = ${input.conversationId}::uuid AND compacted_at IS NULL
              AND ${visibleToTurn(input.turnId)}
            ORDER BY seq ASC
          `
            )
              .map(rowToMessage)
              .map(aiCodeDecisionContext)
          : await aiConversations.listContextMessages({ conversationId: input.conversationId });
        const summary = rows.find((row) => row.kind === "summary");
        const seqs = summary?.meta?.retainedSeqs ?? [];
        const retained: NonNullable<StoreEntry["retained"]> = [];
        if (seqs.length) {
          const originals = await sql<MessageRow[]>`
          SELECT ${turnMessageColumns()} FROM ai.messages
          WHERE conversation_id = ${input.conversationId}::uuid AND kind = 'message' AND role = 'user'
            AND seq = ANY(${toPgTextArray(seqs.map(String))}::int[]) AND compacted_at IS NOT NULL
            AND ${visibleToTurn(input.turnId ?? undefined)}
          ORDER BY seq`;
          for (const original of originals) {
            const message = messageFor(rowToMessage(original));
            if (message.role === "user") retained.push(message);
          }
          if (retained.length !== seqs.length) throw new Error("Missing retained AI input.");
        }
        // A result deliberately deferred to this turn can predate the checkpoint. Nessi projects the
        // retained request immediately after the leading summary and before those delayed results.
        const active = summary && rows[0] !== summary ? [summary, ...rows.filter((row) => row !== summary)] : rows;
        return projectCalls(
          projectSettledAiToolChecks(
            (await projectAiMaps(active, true)).map((row) => ({
              seq: row.seq,
              kind: row.kind,
              meta: row.meta,
              message: messageFor(row),
              ...(row.kind === "summary" && retained.length ? { retained } : {}),
              ...(row.message.role === "user" && row.meta?.steerId ? { steering: true as const } : {}),
              ...(row.message.role === "tool_result" && row.meta?.resultRef
                ? { ref: row.meta.resultRef, hidden: row.meta.resultHidden ?? false }
                : {}),
            })),
          ),
        );
      },
      append: async (message, opts) => {
        // Initial input and durable steering are already persisted transactionally before Nessi appends them.
        if (message.role === "user") return;
        if (opts?.kind === "summary") {
          if (!opts.seq) throw new Error("Missing AI summary checkpoint.");
          await aiConversations.compactMessages({
            conversationId: input.conversationId,
            turnId: input.turnId ?? undefined,
            leaseOwner: input.leaseOwner ?? undefined,
            modelId: input.modelId,
            checkpointSeq: opts.seq,
            summary: message,
            retainedSeqs: opts.retained?.map((user) => {
              const seq = userRows.get(user);
              if (seq === undefined) throw new Error("Cannot retain input from a different AI session.");
              return seq;
            }),
          });
          return;
        }
        const stop = message.role === "assistant" ? input.codeAuthoringStop?.() : null;
        const presentation = toolMessageMeta(message, input.toolPresentations, input.rejectedToolCallIds, input.approvedToolCallIds);
        const toolMeta =
          message.role === "tool_result" && opts?.ref
            ? { ...presentation, resultRef: opts.ref, ...(opts.hidden ? { resultHidden: true } : {}) }
            : presentation;
        const automationStop = message.role === "assistant" ? input.automationTurnStop?.() : null;
        const meta = stop
          ? { ...toolMeta, codeAuthoringStop: stop }
          : automationStop
            ? { ...toolMeta, automationTurnStop: automationStop }
            : toolMeta;

        if (input.turnId && input.leaseOwner) {
          const appended = await appendTurnOwnedMessage({
            conversationId: input.conversationId,
            turnId: input.turnId,
            leaseOwner: input.leaseOwner,
            message,
            kind: opts?.kind,
            seq: opts?.seq,
            loopId: input.turnId,
            modelId: input.modelId,
            meta,
          });
          if (!appended) {
            throw new Error("AI turn lost its lease while writing a message.");
          }
          await input.onMessage?.(appended);
          return;
        }

        await sql.begin(async (tx) => {
          await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
          await insertMessageLocked(
            {
              conversationId: input.conversationId,
              message,
              kind: opts?.kind,
              seq: opts?.seq,
              loopId: input.turnId ?? null,
              modelId: input.modelId,
              meta,
            },
            tx,
          );
        });
      },
    };
  },
};

/** Cloud-authored timeline fact, persisted without a model call. Caller holds the conversation lock. */
export async function appendAiWakeupEvent(
  input: {
    conversationId: string;
    event: import("./wakeup-contracts").AiWakeupEvent;
    locale: string;
  },
  db: SQL,
): Promise<void> {
  const de = input.locale.startsWith("de");
  const labels = de
    ? {
        created: "Wecker gestellt",
        updated: "Wecker geändert",
        deleted: "Wecker gelöscht",
        missed: "Wecker verpasst",
        expired: "Wecker abgelaufen",
        caught_up: "Wecker nachgeholt",
      }
    : {
        created: "Alarm set",
        updated: "Alarm changed",
        deleted: "Alarm deleted",
        missed: "Alarm missed",
        expired: "Alarm expired",
        caught_up: "Alarm caught up",
      };
  await insertMessageLocked(
    {
      conversationId: input.conversationId,
      message: { role: "assistant", content: [{ type: "text", text: labels[input.event.kind] }] },
      meta: { wakeupEvent: input.event },
    },
    db,
  );
}
