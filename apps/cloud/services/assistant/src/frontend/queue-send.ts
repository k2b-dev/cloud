import type { AiConversation } from "@k2b/cloud/ai";

/** What Cloud reports for a queued message's "Send now"; the same shape answers the later check. */
export type QueueSendResult = { state: "sending" | "submitted" | "failed"; error?: string | null };

/**
 * "Send now" for one queued entry. Cloud answers whether it stopped the running turn and sent the entry. When that
 * answer is lost, the chat asks Cloud for the entry's receipt before it says anything: only a receipt that it is being
 * or was sent counts as sent. Absence from the queue proves nothing, since another device may have removed it. An
 * entry that was not sent offers "Send again", which reuses its ID, so nothing is sent twice. The queue is read again
 * either way.
 */
export const sendQueuedEntryNow = async (input: {
  send: () => Promise<QueueSendResult>;
  /** The entry's receipt, or `null` when Cloud does not know the entry. */
  receipt: () => Promise<QueueSendResult | null>;
  reload: () => Promise<unknown>;
}): Promise<"sent" | "not-sent"> => {
  let outcome: "sent" | "not-sent";
  try {
    outcome = (await input.send()).state === "failed" ? "not-sent" : "sent";
  } catch {
    const receipt = await input.receipt().catch(() => null);
    outcome = receipt && receipt.state !== "failed" ? "sent" : "not-sent";
  }
  await input.reload().catch(() => undefined);
  return outcome;
};

/**
 * What became of an entry that should leave the queue: `removed`, `sent` because it was faster, still `queued`, or
 * `unknown` while Cloud answers nothing at all. `error` is what the removal itself said, `draft` the draft that "Edit"
 * moved the entry into.
 */
export type QueueRemoval =
  | { state: "removed"; draft?: AiConversation["draft"] | null }
  | { state: "sent" }
  | { state: "queued" | "unknown"; error: unknown };

/**
 * Takes one entry out of the queue. Cloud drops an entry's text when it removes it, so whoever holds the last copy has
 * to know the outcome. When the removal does not confirm it, the entry's receipt decides, for the same chat and entry:
 * the list on the page may be old, or already show another chat, and an entry that is missing there may have been sent.
 */
export const removeQueuedEntry = async (input: {
  remove: () => Promise<AiConversation["draft"] | null>;
  /** The entry's receipt, or `null` when Cloud does not know the entry. */
  receipt: () => Promise<QueueSendResult | null>;
}): Promise<QueueRemoval> => {
  try {
    return { state: "removed", draft: await input.remove() };
  } catch (error) {
    let receipt: QueueSendResult | null;
    try {
      receipt = await input.receipt();
    } catch {
      return { state: "unknown", error };
    }
    if (!receipt || receipt.error === "cancelled") return { state: "removed" };
    return receipt.state === "failed" ? { state: "queued", error } : { state: "sent" };
  }
};
