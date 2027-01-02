import { type CapabilityCaller, callerRequest } from "../capabilities/server-invoke";
import { logger } from "../services/logging";
import type { AiUserPrefsView } from "./prefs";

const log = logger("ai:prefs");
/** The page waits for this at most; it reads the settings by itself afterwards. */
const CORE_ANSWER_MS = 2_000;

/**
 * The settings that the Assistant's settings page opens with. They name the person's default agent, whose name only Core
 * may read, so the page asks there in the name of its visitor. Null: the page could not read them and loads them itself.
 */
export const readPrefsOnOpen = async (
  caller: Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">,
  answerMs = CORE_ANSWER_MS,
): Promise<AiUserPrefsView | null> => {
  try {
    const request = new Request(await callerRequest(caller, "/api/ai/prefs", undefined, AbortSignal.timeout(answerMs)), { method: "GET" });
    const response = await (caller.transport ?? fetch)(request);
    if (response.ok) return (await response.json()) as AiUserPrefsView;
    await response.body?.cancel();
    return null;
  } catch (error) {
    if (!caller.signal?.aborted) log.warn("The settings page opened without the person's settings. It loads them by itself.", { error });
    return null;
  }
};
