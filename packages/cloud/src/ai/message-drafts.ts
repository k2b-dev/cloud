import type { SQL } from "bun";
import { sql } from "../runtime/clients";
import { isInPerson } from "../server/in-person";
import type { RequestAuthority } from "../server/middleware/auth";
import { chatAccess, chatLevelReaches } from "./agents/chat-access";
import { aiDraftUploads, readAiDraftContent, type StoredAiDraftContentPart } from "./draft-content";
import { copyDraftFiles, listDraftFiles, nameDraftFiles } from "./message-draft-files";
import type { AiConversationDraft, AiDraftContentPart } from "./types";

/**
 * Why somebody gets nothing about the text in the input of a chat.
 *
 * - `only_in_person`: a program, an agent, a service account or a mandate asks, also when it acts for the person.
 * - `not_found`: the chat does not exist for them, or it is archived.
 * - `read_only`: they may read the chat, but not write in it (any more).
 * - `conflict`: the stored text is another one than the one they started from.
 */
export type MessageDraftRefusal = "only_in_person" | "not_found" | "read_only" | "conflict";

export class AiMessageDraftError extends Error {
  constructor(readonly reason: MessageDraftRefusal) {
    super(`The draft is not available: ${reason}`);
  }
}

/** A draft cannot name this file: the chat has another one at the path by now, or none. */
export class AiDraftFileChanged extends Error {
  constructor(readonly path: string) {
    super(`The file changed or is gone: ${path}`);
  }
}

type DraftRow = { content: StoredAiDraftContentPart[]; revision: number | string; updated_at: Date | string | null };

const EMPTY: AiConversationDraft = { content: [], revision: 0, updatedAt: null };
const toDraft = (row: DraftRow | undefined): AiConversationDraft =>
  row
    ? {
        content: readAiDraftContent(row.content),
        revision: Number(row.revision),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      }
    : EMPTY;

/**
 * The person whose draft this request may touch. The only way to one: only somebody who acts themselves has a draft, and
 * only while they may write in the chat. Pass the transaction that locked the chat, so that a right that was taken away
 * meanwhile counts.
 */
export const draftPerson = (authority: RequestAuthority | null, conversationId: string, db: SQL): Promise<string> =>
  askDraftPerson(authority, conversationId, { db });

const askDraftPerson = async (
  authority: RequestAuthority | null,
  conversationId: string,
  options: { db: SQL; holdPerson?: boolean },
): Promise<string> => {
  if (!authority || !isInPerson(authority) || authority.actor.kind !== "user") throw new AiMessageDraftError("only_in_person");
  const { level } = await chatAccess(authority, conversationId, options);
  if (level === "none") throw new AiMessageDraftError("not_found");
  if (!chatLevelReaches(level, "use")) throw new AiMessageDraftError("read_only");
  return authority.actor.user.id;
};

/**
 * `draftPerson()` for everybody who writes a draft or its files or sends them, and the person stays until the transaction
 * ends. Such a writer locks the chat first, then the person, and the draft and its files last. The removal of a person holds
 * the person and then takes the drafts and their files along, also in chats that stay. So nobody may wait for the person with
 * one of them in hand. Who only takes files away waits for nobody after it and needs no lock. Who is gone by then, or lost
 * the chat meanwhile, finds no chat.
 */
export const lockDraftPerson = (authority: RequestAuthority | null, conversationId: string, tx: SQL): Promise<string> =>
  askDraftPerson(authority, conversationId, { db: tx, holdPerson: true });

/** After `lockDraftPerson()`. */
const lockDraft = async (tx: SQL, conversationId: string, userId: string): Promise<AiConversationDraft> => {
  const [row] = await tx<DraftRow[]>`SELECT content, revision, updated_at FROM ai.message_drafts
    WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  return toDraft(row);
};

/** Null when another first save, which `lockDraft` cannot see, was faster than this one. */
const storeDraft = async (
  tx: SQL,
  conversationId: string,
  userId: string,
  content: AiDraftContentPart[],
  after: number,
): Promise<AiConversationDraft | null> => {
  const [row] = await tx<DraftRow[]>`
    INSERT INTO ai.message_drafts AS draft (conversation_id, user_id, content, revision, updated_at)
    VALUES (${conversationId}::uuid, ${userId}::uuid, ${JSON.stringify(content)}::text::jsonb, 1, now())
    ON CONFLICT (conversation_id, user_id)
      DO UPDATE SET content = EXCLUDED.content, revision = draft.revision + 1, updated_at = now()
      WHERE draft.revision = ${after}
    RETURNING content, revision, updated_at`;
  return row ? toDraft(row) : null;
};

const sameContent = async (tx: SQL, left: readonly AiDraftContentPart[], right: readonly AiDraftContentPart[]): Promise<boolean> => {
  const [row] = await tx<{ same: boolean }[]>`SELECT ${JSON.stringify(left)}::text::jsonb = ${JSON.stringify(right)}::text::jsonb AS same`;
  return row!.same;
};

const fileIsCurrent = async (tx: SQL, conversationId: string, part: Extract<AiDraftContentPart, { type: "file" }>): Promise<boolean> =>
  (
    await tx`SELECT 1 FROM ai.files WHERE conversation_id = ${conversationId}::uuid AND path = ${part.path}
      AND media_type = ${part.mediaType} AND size = ${part.size} AND version = ${part.version}`
  ).length > 0;

/** The draft of the person who asks. Throws `AiMessageDraftError` for everybody else. */
export const readMessageDraft = async (
  input: { authority: RequestAuthority | null; conversationId: string },
  db: SQL = sql,
): Promise<AiConversationDraft> => {
  const userId = await draftPerson(input.authority, input.conversationId, db);
  const [row] = await db<DraftRow[]>`SELECT draft.content, draft.revision, draft.updated_at FROM ai.message_drafts draft
    JOIN ai.conversations chat ON chat.id = draft.conversation_id AND chat.archived_at IS NULL
    WHERE draft.conversation_id = ${input.conversationId}::uuid AND draft.user_id = ${userId}::uuid`;
  return toDraft(row);
};

/** `content` as the draft, if the person started from what is stored now. The same text on both sides is no conflict. */
export const saveMessageDraft = async (
  tx: SQL,
  input: { authority: RequestAuthority | null; conversationId: string; expectedRevision: number; content: AiDraftContentPart[] },
): Promise<AiConversationDraft> => {
  const [chat] = await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId}::uuid AND archived_at IS NULL FOR SHARE`;
  if (!chat) throw new AiMessageDraftError("not_found");
  const userId = await lockDraftPerson(input.authority, input.conversationId, tx);
  const stored = await lockDraft(tx, input.conversationId, userId);
  if (await sameContent(tx, stored.content, input.content)) return stored;
  if (stored.revision !== input.expectedRevision) throw new AiMessageDraftError("conflict");
  for (const part of input.content)
    if (part.type === "file" && !(await fileIsCurrent(tx, input.conversationId, part))) throw new AiDraftFileChanged(part.path);
  await nameDraftFiles(tx, { conversationId: input.conversationId, userId }, stored.content, input.content);
  return (await storeDraft(tx, input.conversationId, userId, input.content, stored.revision)) ?? saveMessageDraft(tx, input);
};

/**
 * Takes exactly the text of `revision` out of the draft. The caller has locked the chat and sends it in this transaction.
 * Returns the person, who is locked from now on, so the files of the same draft need no second question.
 */
export const takeMessageDraft = async (
  tx: SQL,
  input: { authority: RequestAuthority; conversationId: string; revision: number },
): Promise<string> => {
  const userId = await lockDraftPerson(input.authority, input.conversationId, tx);
  const stored = await lockDraft(tx, input.conversationId, userId);
  if (stored.revision !== input.revision || stored.content.length === 0) throw new AiMessageDraftError("conflict");
  await storeDraft(tx, input.conversationId, userId, [], stored.revision);
  return userId;
};

/**
 * Puts a text behind what the person has written meanwhile, as `restoreIntoDraft` does it in the field. The caller has
 * locked the chat. A file that changed or was deleted since then stays out of `returned`, and `missingFiles` names it: with
 * its folder when another file here has the same name.
 */
export const returnIntoMessageDraft = async (
  tx: SQL,
  input: {
    authority: RequestAuthority;
    conversationId: string;
    content: readonly AiDraftContentPart[];
    /** Paths of files in the chat that are others than the ones the text was written with, as only their content shows. */
    changedFiles: ReadonlySet<string>;
    /** Why the joined text would break the bounds of one message, or null. */
    problem: (content: readonly AiDraftContentPart[]) => string | null;
  },
): Promise<{ draft: AiConversationDraft; returned: AiDraftContentPart[]; missingFiles: string[] } | { problem: string }> => {
  const userId = await lockDraftPerson(input.authority, input.conversationId, tx);
  const stored = await lockDraft(tx, input.conversationId, userId);
  const returned: AiDraftContentPart[] = [];
  const missingFiles: string[] = [];
  const nameOf = (path: string) => path.split("/").at(-1) || path;
  const paths = new Set([...stored.content, ...input.content].flatMap((part) => (part.type === "file" ? [part.path] : [])));
  const isAlone = (path: string) => [...paths].filter((other) => nameOf(other) === nameOf(path)).length === 1;
  // A copy of a waiting file can lie with the draft already, when the message went out beside a draft that names it too.
  const named = new Set(aiDraftUploads(stored.content).map((file) => file.id));
  const owner = { conversationId: input.conversationId, userId };
  const uploaded = new Set((await listDraftFiles(owner, tx, aiDraftUploads(input.content))).map((file) => file.id));
  for (const part of input.content) {
    if (part.type === "upload") {
      if (!uploaded.has(part.id)) missingFiles.push(part.name);
      else if (!named.has(part.id)) returned.push(part);
    } else if (part.type !== "file" || (!input.changedFiles.has(part.path) && (await fileIsCurrent(tx, input.conversationId, part))))
      returned.push(part);
    else missingFiles.push(isAlone(part.path) ? nameOf(part.path) : part.path);
  }
  const written = (parts: readonly AiDraftContentPart[]) => parts.some((part) => part.type === "text" && part.text);
  const gap = written(stored.content) && written(returned) ? [{ type: "text" as const, text: "\n\n" }] : [];
  const content = [...stored.content, ...gap, ...returned];
  const problem = input.problem(content);
  if (problem) return { problem };
  const draft = await storeDraft(tx, input.conversationId, userId, content, stored.revision);
  if (!draft) throw new Error("The chat was not locked while a text returned into its draft");
  return { draft, returned, missingFiles };
};

/** The first text of a chat that the person creates in this transaction. */
export const createMessageDraft = async (
  tx: SQL,
  input: { authority: RequestAuthority | null; conversationId: string; content: AiDraftContentPart[] },
): Promise<void> => {
  const userId = await draftPerson(input.authority, input.conversationId, tx);
  if (input.content.length) await storeDraft(tx, input.conversationId, userId, input.content, 0);
};

/**
 * Takes the draft of the person who copies a chat along with its files, and nobody else's. A quote whose message did not go
 * along stays behind; the source keeps its draft as it is.
 */
export const copyMessageDraft = async (
  tx: SQL,
  input: { authority: RequestAuthority; sourceConversationId: string; conversationId: string },
): Promise<void> => {
  const { content } = await readMessageDraft({ authority: input.authority, conversationId: input.sourceConversationId }, tx);
  const quoted = content.flatMap((part) => (part.type === "quote" ? [part.messageId] : []));
  const copied = quoted.length
    ? await tx<{ short_id: string }[]>`SELECT short_id FROM ai.messages
        WHERE conversation_id = ${input.conversationId}::uuid AND short_id IN ${sql(quoted)}`
    : [];
  const known = new Set(copied.map((row) => row.short_id));
  const userId = await draftPerson(input.authority, input.sourceConversationId, tx);
  await copyDraftFiles(tx, { conversationId: input.sourceConversationId, userId }, input.conversationId, content);
  await createMessageDraft(tx, {
    authority: input.authority,
    conversationId: input.conversationId,
    content: content.filter((part) => part.type !== "quote" || known.has(part.messageId)),
  });
};
