import { type CapabilityCaller, callerRequest } from "../capabilities/server-invoke";
import { logger } from "../services/logging";
import type { AiConversationDraft } from "./types";

const log = logger("ai:drafts");
/** The page waits for this at most; its input reads the text by itself afterwards. */
const CORE_ANSWER_MS = 2_000;

/**
 * The person's text in the input of the chat that a page opens, so that the field is not empty for a moment. Core decides
 * who gets it, so the page asks there in the name of its visitor and needs no right on the table. Null: the page could not
 * read it, and the input loads it itself.
 */
export const readDraftOnOpen = async (
  conversationId: string,
  caller: Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">,
  answerMs = CORE_ANSWER_MS,
): Promise<AiConversationDraft | null> => {
  try {
    const path = `/api/ai/conversations/${encodeURIComponent(conversationId)}/draft`;
    const request = new Request(await callerRequest(caller, path, undefined, AbortSignal.timeout(answerMs)), { method: "GET" });
    const response = await (caller.transport ?? fetch)(request);
    if (response.ok) return (await response.json()) as AiConversationDraft;
    await response.body?.cancel();
    return null;
  } catch (error) {
    if (!caller.signal?.aborted) log.warn("A page opened without the text in its input. The input loads it by itself.", { error });
    return null;
  }
};
