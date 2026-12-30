import { type Context, Hono } from "hono";
import { z } from "zod";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, err, fail, getLocale, ok, respond, v } from "../server";
import { isInPerson } from "../server/in-person";
import { AiSaveConversationDraftInputSchema } from "./http";
import { messageDraftMessages } from "./message-draft-messages";
import { AiMessageDraftError, readMessageDraft, saveMessageDraft } from "./message-drafts";
import { AiQueuedMessageTooLarge, takeBackQueuedMessage } from "./message-queue";
import { wakeAiMessageQueue } from "./runtime";
import { AI_SHORT_ID_PATTERN } from "./short-id";

const chatParams = z.object({ conversationId: z.string().regex(AI_SHORT_ID_PATTERN) });

const refuse = (c: Context<AuthContext>, status: 400 | 403 | 404 | 409, code: string, message: string) =>
  respond(c, { ok: false, error: message, status, code });

/** The answer to everybody who gets nothing about a draft, or null when `error` is about something else. */
export const messageDraftRefusal = (c: Context<AuthContext>, error: unknown) => {
  if (!(error instanceof AiMessageDraftError)) return null;
  const status = error.reason === "conflict" ? 409 : error.reason === "not_found" ? 404 : 403;
  return refuse(c, status, `draft_${error.reason}`, messageDraftMessages(getLocale(c))[error.reason]);
};

/**
 * A client from before every person had a draft of their own. It gets an answer that it can show, and nothing of its
 * message happens: `cld` saves its text into the draft before it sends, and a page sends without a key.
 */
export const formerMessageClient = (c: Context<AuthContext>, client: "saves" | "sends") => {
  const t = messageDraftMessages(getLocale(c));
  if (!isInPerson(auth.getAuthority(c))) return refuse(c, 409, "client_outdated", t.programOutdated);
  return client === "sends" ? refuse(c, 409, "client_outdated", t.pageOutdated) : null;
};

/** The internal ID of a chat. It tells nothing: every caller asks for the right to the chat before it answers. */
const chatId = async (shortId: string): Promise<string> => {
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
    const outdated = formerMessageClient(c, "saves");
    if (outdated) return outdated;
    const conversationId = await chatId(c.req.valid("param").conversationId);
    try {
      const input = { authority: auth.getAuthority(c), conversationId, ...c.req.valid("json") };
      return respond(c, ok(await sql.begin((tx) => saveMessageDraft(tx, input))));
    } catch (error) {
      if (error instanceof AiMessageDraftError) throw error;
      return respond(c, fail(err.badInput(error instanceof Error ? error.message : "Invalid conversation draft.")));
    }
  })
  .post("/:conversationId/queue/:messageId/take-back", v("param", chatParams.extend({ messageId: z.uuid() })), async (c) => {
    const authority = auth.getAuthority(c);
    if (!isInPerson(authority)) throw new AiMessageDraftError("only_in_person");
    const params = c.req.valid("param");
    const conversationId = await chatId(params.conversationId);
    try {
      const returned = await takeBackQueuedMessage({ authority, conversationId, id: params.messageId });
      if (!returned) return respond(c, fail(err.notFound("Queued message")));
      wakeAiMessageQueue(conversationId);
      return respond(c, ok(returned));
    } catch (error) {
      if (error instanceof AiQueuedMessageTooLarge) return respond(c, fail(err.badInput(error.message)));
      throw error;
    }
  });
