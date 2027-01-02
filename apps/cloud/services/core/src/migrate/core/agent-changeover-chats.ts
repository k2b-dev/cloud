import { switchOnChatRules } from "@k2b/cloud/ai";
import { toPgTextArray } from "@k2b/cloud/services/postgres";
import type { SQL } from "bun";
import type { AgentChangeoverStep } from "./agent-changeover";

/** An installation older than 0.88 knows no chats of service accounts. */
const ACCOUNT = "created_by_service_account_id";
/** Who owned a chat before agents, and the one text in its input, which `messageDraftsStep` has copied. */
const FORMER_COLUMNS = ["created_by_user_id", ACCOUNT, "draft_content", "draft_revision", "draft_updated_at"];

const countOf = async (rows: Promise<{ count: number }[]>) => (await rows)[0]?.count ?? 0;

const formerColumns = async (tx: SQL) =>
  (
    await tx<{ name: string }[]>`SELECT attname AS name FROM pg_catalog.pg_attribute
      WHERE attrelid = 'ai.conversations'::regclass AND attname = ANY(${toPgTextArray(FORMER_COLUMNS)}::text[]) AND NOT attisdropped`
  ).map(({ name }) => name);

const refuseChatsOfServiceAccounts = async (tx: SQL) => {
  if (!(await formerColumns(tx)).includes(ACCOUNT)) return;
  const count = await countOf(tx`SELECT count(*)::int AS count FROM ai.conversations WHERE created_by_service_account_id IS NOT NULL`);
  if (count)
    throw new Error(
      `chats of service accounts: ${count}. A service account has no chats any more. "Find the chats of service accounts" in the guide for upgrades says how to delete them. Then start Core again`,
    );
};

/** The columns with the old texts go at the end, so every text must have its draft by now. */
const refuseTextsWithoutDraft = async (tx: SQL) => {
  const count = await countOf(tx`SELECT count(*)::int AS count FROM ai.conversations chat
    WHERE chat.created_by_user_id IS NOT NULL AND (chat.draft_revision > 0 OR chat.draft_content <> '[]'::jsonb)
      AND NOT EXISTS (SELECT 1 FROM ai.message_drafts draft
        WHERE draft.conversation_id = chat.id AND draft.user_id = chat.created_by_user_id)`);
  if (count) throw new Error(`texts in the input of a chat that have not become a draft: ${count}`);
};

/**
 * Every chat that a person had before becomes a thread of their default agent. Only its agent is written, so the title, the
 * messages, the files, the place and every time stay as they are, and an archived chat stays archived. The main chat of the
 * agent is a new, empty one, which `defaultAgentsStep` added together with the agent.
 *
 * A chat whose person was removed goes away: nobody could open it any more. Its messages, files and recordings are rows that
 * hang on the chat, so PostgreSQL deletes them in this transaction, and a conversion that fails brings them back.
 *
 * Runs last. It deletes chats, which changes the entries and learning runs that came from them, and those need their agent
 * before. It drops the columns that the other steps read.
 */
export const chatsStep: AgentChangeoverStep = {
  name: "chats",
  run: async (tx) => {
    await refuseChatsOfServiceAccounts(tx);
    await refuseTextsWithoutDraft(tx);
    await tx`CREATE TEMP TABLE chats_before ON COMMIT DROP AS
      SELECT id, created_by_user_id AS person FROM ai.conversations WHERE agent_id IS NULL`.simple();

    const removed = await tx`DELETE FROM ai.conversations WHERE agent_id IS NULL AND created_by_user_id IS NULL`;
    const threads = await tx`UPDATE ai.conversations chat SET agent_id = agent.id FROM ai.agents agent
      WHERE chat.agent_id IS NULL AND agent.owner_user_id = chat.created_by_user_id AND agent.is_default`;
    // Who has no agent has no chat either. Such a row, and one of a service account, only remembers a request from before.
    await tx`UPDATE ai.conversation_creations creation SET agent_id = agent.id FROM ai.agents agent
      WHERE creation.agent_id IS NULL AND agent.owner_user_id = creation.owner_user_id AND agent.is_default`;
    await tx`DELETE FROM ai.conversation_creations WHERE agent_id IS NULL`;

    // PostgreSQL changes no table while one of its constraints still waits for the end of the transaction.
    await tx`SET CONSTRAINTS ALL IMMEDIATE`.simple();
    await switchOnChatRules(tx);
    const former = await formerColumns(tx);
    await tx.unsafe(`ALTER TABLE ai.conversations ${former.map((column) => `DROP COLUMN ${column}`).join(", ")}`).simple();

    const wrong = await countOf(tx`SELECT count(*)::int AS count FROM pg_temp.chats_before chat_before
      LEFT JOIN ai.conversations chat ON chat.id = chat_before.id
      LEFT JOIN ai.agents agent ON agent.id = chat.agent_id
      WHERE agent.owner_user_id IS DISTINCT FROM chat_before.person`);
    if (wrong) throw new Error(`chats that would not belong to the same person any more: ${wrong}`);
    return { threads: threads.count, "removed with their person": removed.count };
  },
};
