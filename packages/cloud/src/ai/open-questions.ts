import type { SQLQuery } from "bun";
import { z } from "zod";
import { type CapabilityCaller, invokeCapabilityWithDataSchema } from "../capabilities/server";
import { APPROVALS_PAGE_SIZE } from "../contracts/approvals";
import { CapabilityActionReviewPresentationSchema, CapabilitySemanticLinkSchema } from "../contracts/capabilities";
import {
  type AiOpenQuestion,
  type AiOpenQuestionKind,
  type AiOpenQuestions,
  type AiOpenQuestionsCursor,
  AiOpenQuestionsCursorSchema,
  AiOpenQuestionsSchema,
  aiOpenQuestionsPage,
  compareAiOpenQuestions,
} from "../contracts/open-questions";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import { openRequests } from "../services/approvals/content";
import { logger } from "../services/logging";
import { reviewShortText, toolActionCard, toolBlockReview } from "./chat/action-card";
import { aiToolIcon } from "./chat/message-utils";
import { aiChatMessages } from "./chat/messages";
import { legacyOutcomeWords } from "./chat/tool-action-words";
import { askerIn, chatsOfAskerSql, identityOfAsker } from "./chat-asker";
import { type AiTurnBlock, toolBlockId } from "./protocol";
import type { AiChatAsker, AiChatAskerInput } from "./types";

export {
  AI_OPEN_QUESTION_CODE_REASONS,
  AI_OPEN_QUESTION_KINDS,
  type AiOpenQuestion,
  type AiOpenQuestionCodeReason,
  type AiOpenQuestionKind,
  type AiOpenQuestions,
  type AiOpenQuestionsCursor,
  AiOpenQuestionsCursorSchema,
  AiOpenQuestionsSchema,
  aiOpenQuestionsPage,
  compareAiOpenQuestions,
} from "../contracts/open-questions";

/** Sources count every matching question, but return only one page after `cursor`, with a continuation if needed. */
export type AiOpenQuestionSource = (input: {
  /** The person whose questions these are. */
  ownerUserId: string;
  locale: string;
  timeZone: string;
  kind?: AiOpenQuestionKind;
  cursor?: AiOpenQuestionsCursor;
}) => Promise<AiOpenQuestions>;

type QuestionRow = {
  id: string;
  conversationId: string;
  conversationTitle: string | null;
  displayCallId: string;
  appId: string;
  sentence: string;
  toolName: string;
  createdAt: Date;
  block: Extract<AiTurnBlock, { kind: "tool" }> | null;
};

const log = logger("ai:open-questions");
const legacyReviewSchema = z.object({
  question: z.string().min(1),
  rows: z.array(z.object({ label: z.string(), value: z.string(), format: z.enum(["date", "date-time"]).optional() })),
  markdown: z.string().optional(),
  summary: z.string().optional(),
  links: z.array(CapabilitySemanticLinkSchema).optional(),
});

/** A list shows what waits in the chat `c`. Whether somebody may answer is decided where the answer arrives. */
const readsChat = (asker: AiChatAsker) => chatsOfAskerSql(asker, { atLeast: "read", alias: "c" });
const requestsOf = (userId: string, asker: AiChatAsker) => sql`
  SELECT r.*, question.agent_id FROM (${openRequests(userId)}) r JOIN LATERAL (
    SELECT c.agent_id FROM ai.pending_actions p JOIN ai.conversations c ON c.id=p.conversation_id
    WHERE p.approval_id=r.id AND p.status='pending' AND p.kind IN ('approval','custom_approval')
      AND ${readsChat(asker)}
    ORDER BY p.created_at DESC, p.id DESC LIMIT 1
  ) question ON true`;

const secretQuestionsOf = (asker: AiChatAsker) => sql`
  SELECT p.id, p.created_at, p.call_id, p.args->>'name' AS name, c.short_id, c.title, c.agent_id
  FROM ai.pending_actions p JOIN ai.conversations c ON c.id=p.conversation_id
    JOIN ai.turns t ON t.id=p.turn_id
  WHERE ${readsChat(asker)} AND c.archived_at IS NULL
    AND p.kind='client_tool' AND p.tool_name='code_secret' AND p.status='pending'
    AND t.status='waiting_for_action'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.live_blocks)='array' THEN t.live_blocks ELSE '[]'::jsonb END) b
      WHERE b->>'kind'='tool' AND b->>'name'='code_secret' AND b->>'callId'=p.call_id AND b->>'status'='awaiting_client')`;
const byAgent = (questions: SQLQuery) => sql<{ agent: string | null; count: number }[]>`
  SELECT agent.short_id AS agent, count(*)::int AS count
  FROM (${questions}) q LEFT JOIN ai.agents agent ON agent.id=q.agent_id GROUP BY agent.short_id`;
/**
 * The questions of the person who asks, counted for each agent in whose chats they wait, and once for the chats without an agent.
 * One query for each kind, however many agents there are.
 */
export const openQuestionsByAgentSql = {
  approval: (userId: string, asker: AiChatAsker) => byAgent(requestsOf(userId, asker)),
  secret: (asker: AiChatAsker) => byAgent(secretQuestionsOf(asker)),
};
const countOf = async (questions: ReturnType<typeof byAgent>): Promise<Required<Pick<AiOpenQuestions, "count" | "agents">>> => {
  const rows = await questions;
  return {
    count: rows.reduce((sum, row) => sum + row.count, 0),
    agents: Object.fromEntries(rows.flatMap(({ agent, count }) => (agent ? [[agent, count]] : []))),
  };
};
const countSecretQuestions = async (asker: AiChatAsker): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM (${secretQuestionsOf(asker)}) q`;
  return row?.count ?? 0;
};
/** Metadata-only projection: never copy tool args/results into the waiting list. */
export const secretOpenQuestion = (
  row: {
    id: string;
    created_at: Date;
    call_id: string;
    name: string;
    short_id: string;
    title: string | null;
  },
  locale = "en",
): AiOpenQuestion => ({
  id: row.id,
  kind: "secret",
  conversationId: row.short_id,
  conversationTitle: row.title === null ? null : boundedText(row.title, 200),
  anchor: toolBlockId(row.call_id),
  short: aiChatMessages(locale)
    .secretWaiting({ name: /^[A-Za-z_][A-Za-z0-9_-]{0,79}$/.test(row.name) ? row.name : "" })
    .trim(),
  app: { name: "Gustav", icon: "ti ti-key" },
  createdAt: row.created_at.toISOString(),
});
const listSecretQuestions = async (input: {
  asker: AiChatAsker;
  locale: string;
  cursor?: AiOpenQuestionsCursor;
}): Promise<AiOpenQuestions> => {
  const { count, agents } = await countOf(openQuestionsByAgentSql.secret(input.asker));
  const rows = await sql<Parameters<typeof secretOpenQuestion>[0][]>`
    SELECT * FROM (${secretQuestionsOf(input.asker)}) q
    WHERE ${input.cursor ? sql`(date_trunc('milliseconds',q.created_at),q.id::text COLLATE "C") > (${input.cursor.createdAt}::timestamptz,${input.cursor.id}::text COLLATE "C")` : sql`TRUE`}
    ORDER BY date_trunc('milliseconds',q.created_at),q.id LIMIT ${APPROVALS_PAGE_SIZE + 1}`;
  return aiOpenQuestionsPage(
    rows.map((row) => secretOpenQuestion(row, input.locale)),
    count,
    false,
    [agents],
  );
};

/** How many questions wait for the person's answer, such as a badge on the Assistant; the same rows as the list. */
const countApprovalQuestions = async (userId: string, asker: AiChatAsker): Promise<number> => {
  const [counts] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM (${requestsOf(userId, asker)}) r`;
  return counts?.count ?? 0;
};

/** `read`. The number of `listAiOpenQuestions()`. A plain ID is the former way to name a stored person. */
export const countAiOpenQuestions = async (
  who: AiChatAsker | string,
  options?: { authority?: RequestAuthority; caller?: CapabilityCaller },
): Promise<number> => {
  const asker = typeof who === "string" ? { storedPersonId: who } : who;
  if (options?.authority || options?.caller) return (await listAiOpenQuestions({ asker, locale: "en", timeZone: "UTC", ...options })).count;
  const { userId } = identityOfAsker(asker);
  return userId ? (await countApprovalQuestions(userId, asker)) + (await countSecretQuestions(asker)) : 0;
};

/**
 * `read`. One bounded snapshot of what waits for the person who asks, using exactly the chat's stored question card. Nothing
 * waits for a service account.
 */
export const listAiOpenQuestions = async (
  request: AiChatAskerInput & {
    locale: string;
    timeZone: string;
    authority?: RequestAuthority;
    /** An app outside Core forwards the person's own credentials; `authority` dispatches in the Core process only. */
    caller?: CapabilityCaller;
    sources?: readonly AiOpenQuestionSource[];
    /** Only this kind, in the same page size: a page section that lists one kind never loses it behind older questions. */
    kind?: AiOpenQuestionKind;
    cursor?: AiOpenQuestionsCursor;
  },
): Promise<AiOpenQuestions> => {
  const asker = askerIn(request);
  const { userId } = identityOfAsker(asker);
  if (!userId) return aiOpenQuestionsPage([], 0);
  const input = { ...request, asker, ownerUserId: userId };
  if (input.cursor) AiOpenQuestionsCursorSchema.parse(input.cursor);
  const caller = input.caller ?? (input.authority ? { authority: input.authority, locale: input.locale } : undefined);
  if (caller) {
    const authority = caller.authority;
    if (authority && (authority.accessSubject.type !== "user" || authority.accessSubject.userId !== userId))
      throw new Error("Question owner and authority disagree");
    const result = await invokeCapabilityWithDataSchema(
      {
        appId: "core",
        capabilityId: "ai.open_questions",
        kind: "query",
        input: { timeZone: input.timeZone, ...(input.kind ? { kind: input.kind } : {}), ...(input.cursor ? { cursor: input.cursor } : {}) },
      },
      AiOpenQuestionsSchema,
      caller,
    );
    if (!result.ok) throw new Error(`Open questions unavailable: ${result.error.code}`);
    return result.data.data;
  }
  const approvals = !input.kind || input.kind === "approval";
  const { count, agents } = approvals ? await countOf(openQuestionsByAgentSql.approval(userId, asker)) : { count: 0, agents: {} };
  const rows = !approvals
    ? []
    : await sql<QuestionRow[]>`
    WITH page AS (
      SELECT * FROM (${requestsOf(userId, asker)}) r
      WHERE ${input.cursor ? sql`(date_trunc('milliseconds', r.created_at), r.id::text COLLATE "C") > (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::text COLLATE "C")` : sql`TRUE`}
      ORDER BY date_trunc('milliseconds', r.created_at) ASC, r.id ASC LIMIT ${APPROVALS_PAGE_SIZE + 1}
    )
    SELECT r.id, r.app_id AS "appId", r.sentence, r.created_at AS "createdAt",
      question.short_id AS "conversationId", question.title AS "conversationTitle",
      question.display_call_id AS "displayCallId", question.tool_name AS "toolName", question.block
    FROM page r JOIN LATERAL (
      SELECT c.short_id, c.title, p.tool_name,
        CASE WHEN p.kind='custom_approval'
          THEN COALESCE(substring(p.call_id FROM '^(.*)-approval-[0-9]+$'), p.call_id)
          ELSE p.call_id END AS display_call_id,
        (SELECT block FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(t.live_blocks)='array' THEN t.live_blocks ELSE '[]'::jsonb END
        ) AS blocks(block)
          WHERE block->>'kind'='tool' AND block->>'callId'=p.call_id LIMIT 1) AS block
      FROM ai.pending_actions p JOIN ai.conversations c ON c.id=p.conversation_id
        JOIN ai.turns t ON t.id=p.turn_id
      WHERE p.approval_id=r.id AND p.status='pending' AND p.kind IN ('approval','custom_approval')
        AND ${readsChat(asker)}
      ORDER BY p.created_at DESC, p.id DESC LIMIT 1
    ) question ON true
    ORDER BY date_trunc('milliseconds', r.created_at) ASC, r.id ASC`;

  const sources = await Promise.all([
    ...(input.sources ?? []).map((source) => source(input)),
    ...(!input.kind || input.kind === "secret" ? [listSecretQuestions(input)] : []),
  ]);
  return aiOpenQuestionsPage(
    [...rows.map((row) => openQuestionFromRow(row, input)), ...sources.flatMap((source) => source.items)].filter(
      (item) => (!input.kind || item.kind === input.kind) && (!input.cursor || compareAiOpenQuestions(item, input.cursor) > 0),
    ),
    count + sources.reduce((sum, source) => sum + source.count, 0),
    sources.some((source) => source.nextCursor !== undefined),
    [agents, ...sources.map((source) => source.agents)],
  );
};

/** Stop at the payload bound without splitting a Unicode code point or copying the rest of a legacy message. */
const boundedText = (text: string, max: number): string => {
  const points: string[] = [];
  for (const point of text) {
    if (points.length === max) return `${points.slice(0, max - 1).join("")}…`;
    points.push(point);
  }
  return text;
};

/** Present one stored question without database access. */
export const openQuestionFromRow = (row: QuestionRow, input: { locale: string; timeZone: string }): AiOpenQuestion => {
  const block = row.block;
  const presentation = block?.presentation;
  const question: AiOpenQuestion = {
    id: row.id,
    kind: "approval",
    conversationId: row.conversationId,
    conversationTitle: row.conversationTitle === null ? null : boundedText(row.conversationTitle, 200),
    // The id the chat renders the card under: a custom approval's card carries its parent call, also when a stored
    // block still has the approval's own id (see normalizeCustomApprovalBlocks in client/projection.ts).
    anchor: toolBlockId(row.displayCallId),
    short: boundedText(row.sentence.split(/\r?\n/, 1)[0] ?? "", 160),
    app: {
      name: typeof presentation?.appName === "string" ? presentation.appName : block ? "Cloud" : row.appId,
      icon: aiToolIcon(
        typeof block?.name === "string" ? block.name : row.toolName,
        typeof presentation?.appIcon === "string" ? presentation.appIcon : undefined,
      ),
      ...(typeof presentation?.appAccent === "string" ? { accent: presentation.appAccent } : {}),
    },
    createdAt: row.createdAt.toISOString(),
  };
  if (!block) return question;
  try {
    if (
      typeof block.id !== "string" ||
      !block.id ||
      typeof block.name !== "string" ||
      !block.name ||
      typeof block.callId !== "string" ||
      !["running", "awaiting_approval", "awaiting_client", "completed", "failed", "rejected"].includes(block.status)
    )
      throw new Error("Malformed tool block");
    if (block.review == null && block.approval?.review != null) CapabilityActionReviewPresentationSchema.parse(block.approval.review);
    const review = toolBlockReview(block);
    if (review !== null) {
      if ("legacy" in review) legacyReviewSchema.parse(review.legacy);
      else CapabilityActionReviewPresentationSchema.parse(review);
    }
    const card = toolActionCard(block, {
      locale: input.locale,
      timeZone: input.timeZone,
      outcome: legacyOutcomeWords(block, input.locale, input.timeZone),
    });
    const short =
      review && !("legacy" in review)
        ? reviewShortText(review, { locale: input.locale, timeZone: input.timeZone, app: card.app })
        : card.questionText;
    if (
      typeof short !== "string" ||
      typeof card.app.name !== "string" ||
      typeof card.app.icon !== "string" ||
      (card.app.accent !== undefined && typeof card.app.accent !== "string")
    )
      throw new Error("Malformed question card");
    return { ...question, short: boundedText(short, 160), app: card.app };
  } catch {
    log.warn("Failed to present open question", { approvalId: row.id, conversationId: row.conversationId });
    return question;
  }
};
