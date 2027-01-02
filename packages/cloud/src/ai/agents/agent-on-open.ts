import { type CapabilityCaller, callerRequest } from "../../capabilities/server-invoke";
import { logger } from "../../services/logging";
import { agentsAreReady } from "./agent-mandates";

const log = logger("ai:agents");
/** A person waits for this only the first time and after a lock, and the page does not need the answer. */
const CORE_ANSWER_MS = 2_000;
/** One line in the log until it works again, however many people open the page meanwhile. */
let reported = false;

/**
 * A person opens the Assistant. Somebody who has no agent yet gets one from Core, because only Core creates accounts. The
 * agents of somebody who was locked or had expired go on, and only Core can do that, too. Everybody else costs two reads by
 * index. The page opens either way: when Core refuses, is older or does not answer in time, the next opening tries again.
 */
export const giveAgentOnOpen = async (
  userId: string,
  caller: Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">,
  answerMs = CORE_ANSWER_MS,
): Promise<void> => {
  try {
    if (await agentsAreReady(userId)) return;
    const request = await callerRequest(caller, "/api/ai/agents/default", undefined, AbortSignal.timeout(answerMs));
    const response = await (caller.transport ?? fetch)(request);
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Core answered ${response.status}`);
    reported = false;
  } catch (error) {
    // Somebody who closes the page has not met a failure.
    if (reported || caller.signal?.aborted) return;
    reported = true;
    log.warn("The Assistant could not find or create the agent of a person, or let it go on. The next opening tries again.", { error });
  }
};
