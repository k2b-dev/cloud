import type { SQL } from "bun";
import { decodeContainer } from "../../jsonb-container";
import type { AgentChangeoverStep } from "./agent-changeover";

/**
 * The text in the input of a chat becomes the draft of the person to whom the chat belongs, with its version and its time.
 * Also an empty one that has a version, so that an open page still saves from the version it knows, and also one of an
 * archived chat. `chatsStep` drops the old columns after it has looked for every draft.
 *
 * A chat without a person has nobody who could open a draft. The step only counts its text, which goes away with the chat.
 */
export const messageDraftsStep: AgentChangeoverStep = {
  name: "message drafts",
  run: async (tx: SQL) => {
    // An old error stored some lists as JSON in a string. One that is no list, or that PostgreSQL refuses, becomes an empty
    // draft and is counted, so no row stops the conversion. What goes in is the value that was read, never the old text.
    const strings = await tx<{ id: string; text: string }[]>`SELECT id, draft_content #>> '{}' AS text FROM ai.conversations
      WHERE jsonb_typeof(draft_content) = 'string'`;
    const readable = strings.flatMap(({ id, text }) => {
      const parts = decodeContainer(text, "array");
      return parts ? [{ id, parts: JSON.stringify(parts) }] : [];
    });
    const [numbers] = await tx<Record<string, number>[]>`
      WITH stored AS (
        SELECT chat.id, chat.created_by_user_id AS person, chat.draft_revision AS revision, chat.draft_updated_at AS updated_at,
          CASE WHEN jsonb_typeof(chat.draft_content) = 'array' THEN chat.draft_content ELSE COALESCE(string.parts::jsonb, '[]'::jsonb) END AS content,
          jsonb_typeof(chat.draft_content) <> 'array' AND string.id IS NULL AS unreadable
        FROM ai.conversations chat
        LEFT JOIN jsonb_to_recordset(${JSON.stringify(readable)}::text::jsonb) AS string(id uuid, parts text) ON string.id = chat.id
        WHERE chat.draft_revision > 0 OR chat.draft_content <> '[]'::jsonb
      ), written AS (
        INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
        SELECT stored.id, stored.person, stored.content, stored.revision, stored.updated_at
        FROM stored JOIN auth.users person ON person.id = stored.person
        ON CONFLICT DO NOTHING
        RETURNING conversation_id AS id, content
      )
      SELECT (SELECT count(*)::int FROM written) AS "drafts",
        (SELECT count(*)::int FROM written WHERE content = '[]'::jsonb) AS "of them empty",
        (SELECT count(*)::int FROM stored WHERE person IS NULL) AS "without a person, not converted",
        (SELECT count(*)::int FROM written JOIN stored USING (id) WHERE stored.unreadable) AS "unreadable, now empty"`;
    return { ...numbers };
  },
};
