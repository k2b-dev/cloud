import { type CapabilityCaller, callerRequest } from "../../capabilities/server-invoke";
import { logger } from "../../services/logging";
import { hasDefaultAgent } from "./personal-agents";

const log = logger("ai:agents");
/** A person waits for this at most once in their life, and the page does not need the answer. */
const CORE_ANSWER_MS = 2_000;
/** One line in the log until it works again, however many people open the page meanwhile. */
let reported = false;

/**
 * A person opens the Assistant. Somebody who has no agent yet gets one from Core, because only Core creates accounts;
 * everybody else costs one read of an index. The page opens either way: when Core refuses, is older or does not answer in
 * time, the next opening tries again.
 */
export const giveAgentOnOpen = async (
  userId: string,
  caller: Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "signal" | "requestId" | "transport">,
  answerMs = CORE_ANSWER_MS,
): Promise<void> => {
  try {
    if (await hasDefaultAgent({ userId })) return;
    const request = await callerRequest(caller, "/api/ai/agents/default", undefined, AbortSignal.timeout(answerMs));
    const response = await (caller.transport ?? fetch)(request);
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Core answered ${response.status}`);
    reported = false;
  } catch (error) {
    // Somebody who closes the page has not met a failure.
    if (reported || caller.signal?.aborted) return;
    reported = true;
    log.warn("A person has no agent yet, and Core did not create one. The next opening of the Assistant tries again.", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
