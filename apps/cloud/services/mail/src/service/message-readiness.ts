import { setTimeout as delay } from "node:timers/promises";
import { fail, type Result } from "@k2b/stdlib";
import { type HydrationFailure, mailErrorMessages } from "../mail-error-messages";
import type { MessageAttachmentsState } from "./message-text-state";

/** Leaves 15 seconds of the query budget for transport and the final authorized read. */
const WAIT_MS = 30_000;
type ReadableMessage = { hydrationStatus: string; attachmentsState: MessageAttachmentsState };

const hydrationFailure = ({ hydrationStatus, attachmentsState }: ReadableMessage): HydrationFailure => {
  const tooLarge = attachmentsState === "too_large";
  if (hydrationStatus === "body") return tooLarge ? "attachments_too_large" : "attachments_failed";
  return tooLarge ? "message_too_large" : "message_failed";
};

export async function waitForMessageHydration<T extends ReadableMessage>(options: {
  read: (afterWait: boolean) => Promise<Result<T>>;
  /** Whether the message has what the caller waits for. */
  ready: (message: T) => boolean;
  terminal: () => Promise<boolean>;
  signal: AbortSignal;
  now?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}): Promise<Result<T>> {
  const now = options.now ?? Date.now;
  const end = now() + WAIT_MS;
  const wait = options.wait ?? ((ms, signal) => delay(ms, undefined, { signal }));
  let afterWait = false;
  while (true) {
    options.signal.throwIfAborted();
    const result = await options.read(afterWait);
    options.signal.throwIfAborted();
    if (!result.ok || options.ready(result.data)) return result;
    if (await options.terminal()) {
      const reason = hydrationFailure(result.data);
      return fail({
        code: "MAIL_MESSAGE_HYDRATION_FAILED",
        message: mailErrorMessages.resolve(["en"]).t.messageNotLoaded({ reason }),
        status: 409,
        reason,
      });
    }
    const remaining = end - now();
    if (remaining <= 0) return result;
    afterWait = true;
    await wait(Math.min(1_000, remaining), options.signal);
  }
}
