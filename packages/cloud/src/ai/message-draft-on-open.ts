import { type CapabilityCaller, callerRequest } from "../capabilities/server-invoke";
import { logger } from "../services/logging";
import type { AiRecording } from "./dictations";
import type { AiConversationDraft } from "./types";

const log = logger("ai:drafts");
/** The page waits for this at most; its input reads the text by itself afterwards. */
const CORE_ANSWER_MS = 2_000;

type PageCaller = Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">;
const askCore = async (conversationId: string, what: string, caller: PageCaller, answerMs: number): Promise<Response> => {
  const path = `/api/ai/conversations/${encodeURIComponent(conversationId)}/${what}`;
  const request = new Request(await callerRequest(caller, path, undefined, AbortSignal.timeout(answerMs)), { method: "GET" });
  return (caller.transport ?? fetch)(request);
};

/**
 * The person's text in the input of the chat that a page opens, so that the field is not empty for a moment. Core decides
 * who gets it, so the page asks there in the name of its visitor and needs no right on the table. Null: the page could not
 * read it, and the input loads it itself.
 */
export const readDraftOnOpen = async (
  conversationId: string,
  caller: PageCaller,
  answerMs = CORE_ANSWER_MS,
): Promise<AiConversationDraft | null> => {
  try {
    const response = await askCore(conversationId, "draft", caller, answerMs);
    if (response.ok) return (await response.json()) as AiConversationDraft;
    await response.body?.cancel();
    return null;
  } catch (error) {
    if (!caller.signal?.aborted) log.warn("A page opened without the text in its input. The input loads it by itself.", { error });
    return null;
  }
};

/**
 * What this person recorded in a chat, for the files of the chat that an application shows them. Core decides who gets it,
 * as for the draft: whoever does not act themselves has no recordings. Null: Core did not answer in time.
 */
export const readRecordings = async (
  conversationId: string,
  caller: PageCaller,
  answerMs = CORE_ANSWER_MS,
): Promise<AiRecording[] | null> => {
  try {
    const response = await askCore(conversationId, "recordings", caller, answerMs);
    if (response.ok) return ((await response.json()) as { recordings: AiRecording[] }).recordings;
    await response.body?.cancel();
    if (response.status === 403 || response.status === 404) return [];
    log.warn("The recordings of a chat could not be read.", { status: response.status });
  } catch (error) {
    if (!caller.signal?.aborted) log.warn("The recordings of a chat could not be read.", { error });
  }
  return null;
};
