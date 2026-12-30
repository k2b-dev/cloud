import type { SQL } from "bun";
import type { AgentChangeoverStep } from "./agent-changeover";

/** A text that an old error stored as JSON in a string, or null when it is not a list of parts. */
const partsOf = (text: string): string | null => {
  try {
    const parts: unknown = JSON.parse(text);
    // PostgreSQL has no NUL in its texts.
    return Array.isArray(parts) && !JSON.stringify(parts).includes("\\u0000") ? JSON.stringify(parts) : null;
  } catch {
    return null;
  }
};

/**
 * The text in the input of a chat becomes the draft of the person to whom the chat belongs, with its version and its time.
 * Also an empty one that has a version, so that an open page still saves from the version it knows, and also one of an
 * archived chat. The old columns stay as they are.
 *
 * A chat of a service account and one whose person is gone have nobody who could open a draft. The step only counts them.
 * A draft that exists already is newer: an older Core wrote it after the tables were made, and its trigger carried it over.
 */
export const messageDraftsStep: AgentChangeoverStep = {
  name: "message drafts",
  run: async (tx: SQL) => {
    // An older Core that writes into one of these chats waits for the end, and its trigger then finds the draft. The order
    // keeps two of them from waiting for each other.
    await tx`SELECT 1 FROM ai.conversations WHERE draft_revision > 0 OR draft_content <> '[]'::jsonb ORDER BY id FOR SHARE`;
    const strings = await tx<{ id: string; text: string }[]>`SELECT id, draft_content #>> '{}' AS text FROM ai.conversations
      WHERE jsonb_typeof(draft_content) = 'string'`;
    const readable = strings.flatMap(({ id, text }) => {
      const parts = partsOf(text);
      return parts ? [{ id, parts }] : [];
    });
    const [numbers] = await tx<Record<string, number>[]>`
      WITH stored AS (
        SELECT chat.id, chat.created_by_user_id AS person, chat.created_by_service_account_id AS account, chat.draft_revision AS revision,
          chat.draft_updated_at AS updated_at, chat.draft_content AS raw,
          CASE WHEN jsonb_typeof(chat.draft_content) = 'array' THEN chat.draft_content ELSE COALESCE(string.parts::jsonb, '[]'::jsonb) END AS content
        FROM ai.conversations chat
        LEFT JOIN jsonb_to_recordset(${JSON.stringify(readable)}::text::jsonb) AS string(id uuid, parts text) ON string.id = chat.id
        WHERE chat.draft_revision > 0 OR chat.draft_content <> '[]'::jsonb
      ), written AS (
        INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
        SELECT stored.id, stored.person, stored.content, stored.revision, stored.updated_at
        FROM stored JOIN auth.users person ON person.id = stored.person
        ON CONFLICT DO NOTHING
        RETURNING content
      )
      SELECT (SELECT count(*)::int FROM written) AS "drafts",
        (SELECT count(*)::int FROM written WHERE content = '[]'::jsonb) AS "of them empty",
        (SELECT count(*)::int FROM stored WHERE person IS NULL AND account IS NOT NULL) AS "of service accounts, not converted",
        (SELECT count(*)::int FROM stored WHERE person IS NULL AND account IS NULL) AS "without a person, not converted",
        (SELECT count(*)::int FROM stored WHERE raw <> '[]'::jsonb AND content = '[]'::jsonb) AS "unreadable, now empty"`;
    return { ...numbers };
  },
};
