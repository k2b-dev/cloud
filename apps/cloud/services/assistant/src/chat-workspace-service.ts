import { sql } from "@k2b/cloud";
import type { RequestAuthority } from "@k2b/cloud/server";
import { ok, type Result } from "@k2b/stdlib";
import { type ChatOfRequest, chatOfRequest, chatToUse } from "./asked-chat";
import {
  type ChatWorkspaceSnapshot,
  ChatWorkspaceStateSchema,
  type SaveChatWorkspaceInput,
  type SaveChatWorkspaceResult,
  SaveChatWorkspaceSchema,
} from "./chat-workspace";

const emptyWorkspace = (): ChatWorkspaceSnapshot => ({ state: { tabs: [], layout: null, front: null }, revision: 0 });

/** Everybody has their own tabs beside a chat. */
const personOf = (asker: RequestAuthority): string => {
  if (asker.accessSubject.type !== "user") throw new Error("A user-backed identity is required.");
  return asker.accessSubject.userId;
};

const readWorkspace = async (conversationId: string, userId: string): Promise<ChatWorkspaceSnapshot> => {
  const [row] = await sql<{ state: unknown; revision: number }[]>`SELECT state, revision::float8 AS revision
    FROM assistant.chat_workspaces WHERE conversation_id=${conversationId}::uuid AND user_id=${userId}::uuid`;
  if (!row) return emptyWorkspace();
  // A state an older or newer version stored that this one cannot read starts empty; the next save replaces it.
  const parsed = ChatWorkspaceStateSchema.safeParse(row.state);
  return { state: parsed.success ? parsed.data : emptyWorkspace().state, revision: row.revision };
};

export const loadAssistantChatWorkspace = async (
  asker: RequestAuthority,
  chatShortId: string,
  /** The chat, when the same request has just read it for the first view of the page. */
  handed?: ChatOfRequest,
): Promise<ChatWorkspaceSnapshot | null> => {
  const userId = personOf(asker);
  const chat = await chatOfRequest(chatShortId, asker, handed);
  return chat ? readWorkspace(chat.id, userId) : null;
};

export const saveAssistantChatWorkspace = async (
  asker: RequestAuthority,
  chatShortId: string,
  input: SaveChatWorkspaceInput,
  locale: string,
): Promise<Result<SaveChatWorkspaceResult>> => {
  const userId = personOf(asker);
  const found = await chatToUse(chatShortId, asker, locale);
  if (!found.ok) return found;
  const chat = found.data;
  const { state, revision } = SaveChatWorkspaceSchema.parse(input);
  // An empty state stays a row, so its revision keeps counting and an older device cannot bring closed tabs back.
  const [saved] = await sql<{ revision: number }[]>`INSERT INTO assistant.chat_workspaces(conversation_id,user_id,state)
    VALUES(${chat.id}::uuid,${userId}::uuid,(${JSON.stringify(state)}::text)::jsonb)
    ON CONFLICT(conversation_id,user_id) DO UPDATE SET state=EXCLUDED.state,
      revision=chat_workspaces.revision+1,updated_at=now()
    WHERE chat_workspaces.revision=${revision} RETURNING revision::float8 AS revision`;
  if (saved) return ok({ conflict: false, revision: saved.revision });
  return ok({ conflict: true, ...(await readWorkspace(chat.id, userId)) });
};
