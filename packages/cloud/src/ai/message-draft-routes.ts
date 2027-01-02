import { type Context, Hono } from "hono";
import { z } from "zod";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, err, fail, getLocale, ok, respond, v } from "../server";
import { isInPerson } from "../server/in-person";
import { AiFileWriteError } from "./file-content-version";
import { AiSaveConversationDraftInputSchema } from "./http";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT } from "./limits";
import { AiDraftFilesMissing } from "./message-draft-files";
import { messageDraftMessages } from "./message-draft-messages";
import { AiDraftFileChanged, AiMessageDraftError, readMessageDraft, saveMessageDraft } from "./message-drafts";
import { AiQueuedMessageTooLarge, takeBackQueuedMessage } from "./message-queue";
import { AI_SEPARATE_DRAFT_HEADERS } from "./protocol";
import { queuedMessageRefusal } from "./queued-message-rights";
import { wakeAiMessageQueue } from "./runtime";
import { AI_SHORT_ID_PATTERN } from "./short-id";

export const chatParams = z.object({ conversationId: z.string().regex(AI_SHORT_ID_PATTERN) });

export const refuse = (c: Context<AuthContext>, status: 400 | 403 | 404 | 409, code: string, message: string) =>
  respond(c, { ok: false, error: message, status, code });

/** The answer to a program that wants to write in a private chat of its person. It may read the chat, so it learns the reason. */
export const refuseProgram = (c: Context<AuthContext>) =>
  refuse(c, 403, "chat_only_in_person", messageDraftMessages(getLocale(c)).chatOnlyInPerson);

/** The one answer for a waiting message of somebody else, whatever the asker wanted to do with it and whoever wrote it. */
export const refuseQueuedMessage = (c: Context<AuthContext>) =>
  refuse(c, 403, "queued_message_of_others", messageDraftMessages(getLocale(c)).queuedMessageOfOthers);

/**
 * The answer to everybody who gets nothing about a draft, and to files that are gone, are others by now or do not fit into
 * the chat, or null when `error` is about something else.
 */
export const messageDraftRefusal = (c: Context<AuthContext>, error: unknown) => {
  if (error instanceof AiDraftFilesMissing) {
    const names = error.names.map((name) => `“${name}”`).join(", ");
    return refuse(c, 400, "draft_file_missing", messageDraftMessages(getLocale(c)).filesMissing({ names }));
  }
  if (error instanceof AiDraftFileChanged)
    return refuse(c, 400, "draft_file_changed", messageDraftMessages(getLocale(c)).fileChanged({ path: error.path }));
  if (error instanceof AiFileWriteError && error.code === "STORAGE_FULL") {
    const megabytes = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT / (1024 * 1024);
    return respond(c, fail(err.badInput(messageDraftMessages(getLocale(c)).storageFull({ megabytes }))));
  }
  if (!(error instanceof AiMessageDraftError)) return null;
  const status = error.reason === "conflict" ? 409 : error.reason === "not_found" ? 404 : 403;
  return refuse(c, status, `draft_${error.reason}`, messageDraftMessages(getLocale(c))[error.reason]);
};

/**
 * A `cld` from before every person had a draft of their own saves its text into the draft before it sends. It gets an
 * answer that it can show, and nothing of its message happens. Null for a person who acts themselves.
 */
export const formerMessageClient = (c: Context<AuthContext>) =>
  isInPerson(auth.getAuthority(c)) ? null : refuse(c, 409, "client_outdated", messageDraftMessages(getLocale(c)).programOutdated);

/** False for a page that is open since before every person had a draft of their own: it still follows the chat for news. */
export const readsDraftSeparately = (c: Context<AuthContext>) =>
  c.req.header("x-cloud-ai-draft") === AI_SEPARATE_DRAFT_HEADERS["x-cloud-ai-draft"];

/** The internal ID of a chat. It tells nothing: every caller asks for the right to the chat before it answers. */
export const chatId = async (shortId: string): Promise<string> => {
  const [chat] = await sql<{ id: string }[]>`SELECT id FROM ai.conversations WHERE short_id = ${shortId} AND archived_at IS NULL`;
  if (!chat) throw new AiMessageDraftError("not_found");
  return chat.id;
};

/**
 * The text in the input of a chat, for the person who writes it and acts themselves. Mounted under the authenticated
 * `/api/ai/conversations`. `./message-drafts` decides who gets it.
 */
export const aiMessageDraftRoutes = new Hono<AuthContext>()
  .onError((error, c) => {
    const refused = messageDraftRefusal(c, error);
    if (refused) return refused;
    throw error;
  })
  .get("/:conversationId/draft", v("param", chatParams), async (c) => {
    c.header("Cache-Control", "private, no-store");
    const authority = auth.getAuthority(c);
    if (!isInPerson(authority)) throw new AiMessageDraftError("only_in_person");
    return respond(c, ok(await readMessageDraft({ authority, conversationId: await chatId(c.req.valid("param").conversationId) })));
  })
  .put("/:conversationId/draft", v("param", chatParams), v("json", AiSaveConversationDraftInputSchema), async (c) => {
    const outdated = formerMessageClient(c);
    if (outdated) return outdated;
    const conversationId = await chatId(c.req.valid("param").conversationId);
    try {
      const input = { authority: auth.getAuthority(c), conversationId, ...c.req.valid("json") };
      return respond(c, ok(await sql.begin((tx) => saveMessageDraft(tx, input))));
    } catch (error) {
      const refused = messageDraftRefusal(c, error);
      if (refused) return refused;
      return respond(c, fail(err.badInput(error instanceof Error ? error.message : "Invalid conversation draft.")));
    }
  })
  .post("/:conversationId/queue/:messageId/take-back", v("param", chatParams.extend({ messageId: z.uuid() })), async (c) => {
    const authority = auth.getAuthority(c);
    if (!isInPerson(authority)) throw new AiMessageDraftError("only_in_person");
    const params = c.req.valid("param");
    const conversationId = await chatId(params.conversationId);
    try {
      if (await queuedMessageRefusal({ asker: authority, conversationId, id: params.messageId }, "mayEdit")) return refuseQueuedMessage(c);
      const returned = await takeBackQueuedMessage({ authority, conversationId, id: params.messageId });
      if (!returned) return respond(c, fail(err.notFound("Queued message")));
      wakeAiMessageQueue(conversationId);
      return respond(c, ok(returned));
    } catch (error) {
      if (error instanceof AiQueuedMessageTooLarge) return respond(c, fail(err.badInput(error.message)));
      throw error;
    }
  });
