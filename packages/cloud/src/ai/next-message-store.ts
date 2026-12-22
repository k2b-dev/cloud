import { sql } from "../runtime/clients";
import { aiNextMessageText } from "./next-message-text";
import type { AiStoredMessage } from "./types";

/** Separate answer metadata: model history, exports, indexing and notifications never load these columns. */
export const migrateAiNextMessages = async () => {
  await sql`ALTER TABLE ai.messages
    ADD COLUMN IF NOT EXISTS suggested_next_message JSONB`.simple();
  // Context history unions the interactive and background tables with SELECT *.
  // Keep their shapes equal; background runs never write these fields.
  await sql`ALTER TABLE ai.task_messages
    ADD COLUMN IF NOT EXISTS suggested_next_message JSONB`.simple();
  await sql`ALTER TABLE ai.user_prefs ADD COLUMN IF NOT EXISTS suggest_next_message BOOLEAN NOT NULL DEFAULT true`.simple();
};

type SuggestionTarget = { conversationId: string; turnId: string; userId: string };

// The chat can move on while the small model runs. Use the same guards before sending and before saving.
const eligibleAnswer = (input: SuggestionTarget) => sql`
      FROM ai.messages m JOIN ai.turns t ON t.id::text = m.loop_id
      WHERE m.conversation_id = ${input.conversationId}::uuid AND m.loop_id = ${input.turnId}
        AND m.role = 'assistant' AND m.kind = 'message' AND m.compacted_at IS NULL
        AND t.status = 'completed' AND t.cancel_requested_at IS NULL
        AND t.run_config->'actor'->>'kind' = 'user' AND t.run_config->'actor'->'user'->>'id' = ${input.userId}
        AND NOT EXISTS (SELECT 1 FROM ai.turn_steers WHERE turn_id = t.id AND status <> 'discarded')
        AND NOT EXISTS (SELECT 1 FROM ai.pending_actions WHERE turn_id = t.id AND status = 'pending')
        AND NOT EXISTS (SELECT 1 FROM ai.queued_messages WHERE conversation_id = m.conversation_id AND (status='pending' OR (status='failed' AND automation_source IS NULL)))
        AND m.suggested_next_message IS NULL
        AND m.seq = (SELECT max(seq) FROM ai.messages WHERE conversation_id = m.conversation_id AND kind='message')
        AND t.id = (SELECT id FROM ai.turns WHERE conversation_id=m.conversation_id ORDER BY created_at DESC, id DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM ai.user_prefs WHERE user_id=${input.userId} AND NOT suggest_next_message)
        AND NOT EXISTS (SELECT 1 FROM ai.messages failure WHERE failure.conversation_id=m.conversation_id
          AND failure.loop_id=m.loop_id AND failure.role='tool_result' AND failure.message->>'isError'='true')
`;

export const readNextMessagePair = async (input: SuggestionTarget) => {
  const [row] = await sql<{ message: AiStoredMessage["message"]; meta: AiStoredMessage["meta"]; answer: AiStoredMessage["message"] }[]>`
    SELECT question.message, question.meta, answer.message AS answer
    FROM (SELECT m.message ${eligibleAnswer(input)}) answer
    CROSS JOIN LATERAL (
      SELECT message,meta FROM ai.messages WHERE conversation_id=${input.conversationId}::uuid
      AND loop_id=${input.turnId} AND role='user' AND kind='message' ORDER BY seq DESC LIMIT 1
    ) question`;
  return row;
};

export const saveAiNextMessage = async (input: SuggestionTarget & { text: string }) => {
  const saved = await sql`
    UPDATE ai.messages SET suggested_next_message = ${JSON.stringify({ text: input.text, dismissedAt: null })}::text::jsonb
    WHERE id = (SELECT m.id ${eligibleAnswer(input)}) AND suggested_next_message IS NULL RETURNING id
  `;
  return saved.length > 0;
};

/** There can only be one visible suggestion, for the last message of the last turn. */
export const latestAiNextMessage = async (conversationId: string, viewerUserId: string) => {
  const [row] = await sql<{ short_id: string; suggested_next_message: NonNullable<AiStoredMessage["suggestedNextMessage"]> }[]>`
    SELECT m.short_id, m.suggested_next_message FROM ai.messages m JOIN ai.turns t ON t.id::text = m.loop_id
    WHERE m.conversation_id = ${conversationId}::uuid AND m.kind='message' AND m.role='assistant'
      AND t.run_config->'actor'->'user'->>'id' = ${viewerUserId} AND m.suggested_next_message IS NOT NULL
      AND t.status = 'completed' AND t.cancel_requested_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM ai.user_prefs WHERE user_id=${viewerUserId} AND NOT suggest_next_message)
      AND t.id = (SELECT id FROM ai.turns WHERE conversation_id = m.conversation_id ORDER BY created_at DESC, id DESC LIMIT 1)
      AND m.seq = (SELECT max(seq) FROM ai.messages WHERE conversation_id = m.conversation_id AND kind = 'message')
      AND NOT EXISTS (SELECT 1 FROM ai.turn_steers WHERE turn_id = t.id AND status <> 'discarded')
      AND NOT EXISTS (SELECT 1 FROM ai.pending_actions WHERE turn_id = t.id AND status = 'pending')
      AND NOT EXISTS (SELECT 1 FROM ai.queued_messages WHERE conversation_id = m.conversation_id AND (status='pending' OR (status='failed' AND automation_source IS NULL)))
  `;

  const text = aiNextMessageText(row?.suggested_next_message.text);
  if (!row || !text) return null;
  return { messageId: row.short_id, suggestion: { text, dismissedAt: row.suggested_next_message.dismissedAt } };
};

/** Viewer identity comes from the authorized request, never from the conversation owner. */
export const projectAiNextMessages = async (
  messages: AiStoredMessage[],
  conversationId: string,
  viewerUserId?: string | null,
): Promise<AiStoredMessage[]> => {
  if (!viewerUserId || messages.length === 0) return messages.map(({ suggestedNextMessage: _, ...message }) => message);
  const latest = await latestAiNextMessage(conversationId, viewerUserId);
  return messages.map(({ suggestedNextMessage: _, ...message }) =>
    latest?.messageId === message.shortId ? { ...message, suggestedNextMessage: latest.suggestion } : message,
  );
};

export const dismissAiNextMessage = async (input: { conversationId: string; messageShortId: string; userId: string }) => {
  const rows = await sql`
    UPDATE ai.messages m SET suggested_next_message = jsonb_set(m.suggested_next_message, '{dismissedAt}',
      COALESCE(NULLIF(m.suggested_next_message->'dismissedAt', 'null'::jsonb), to_jsonb(now())))
    FROM ai.turns t
    WHERE t.id::text = m.loop_id AND m.conversation_id = ${input.conversationId}::uuid AND m.short_id = ${input.messageShortId}
      AND t.run_config->'actor'->'user'->>'id' = ${input.userId} AND m.suggested_next_message IS NOT NULL
    RETURNING m.id
  `;
  return rows.length > 0;
};
