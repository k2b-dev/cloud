import { getProcessNats, processSyncReaders } from "../_internal/process-sync";
import { workWakeSubject } from "../_internal/work-wake";
import { connections } from "../runtime/connections";

const subject = (runId: string) => workWakeSubject(connections().nats.namespace, `code-file:${runId}`);
type Reply = (value: unknown) => void;

/** Private Core transport on the existing process connection. File chunks are never retained in JetStream. */
export function subscribeCodeFile(runId: string, receive: (value: unknown, reply: Reply) => void, signal: AbortSignal, closed: () => void) {
  const lifetime = AbortSignal.any([signal, processSyncReaders().signal]);
  lifetime.throwIfAborted();
  const subscription = getProcessNats().subscribe(subject(runId), {
    callback(error, message) {
      if (error) return closed();
      try {
        receive(message.json<unknown>(), (value) => {
          message.respond(JSON.stringify(value));
        });
      } catch {
        message.respond(JSON.stringify({ ok: false, code: "code_invalid_file" }));
        closed();
      }
    },
  });
  lifetime.addEventListener("abort", closed, { once: true });
  if (lifetime.aborted) closed();
  return () => {
    lifetime.removeEventListener("abort", closed);
    subscription.unsubscribe();
  };
}

/** One cancellable reply subscription per outstanding request; cancellation removes it immediately. */
export function requestCodeFile(runId: string, value: unknown, signal: AbortSignal): Promise<unknown> {
  signal = AbortSignal.any([signal, processSyncReaders().signal]);
  signal.throwIfAborted();
  const connection = getProcessNats();
  const reply = `${subject(runId)}.reply.${crypto.randomUUID()}`;
  return new Promise((resolve, reject) => {
    const subscription = connection.subscribe(reply, {
      max: 1,
      callback(error, message) {
        cleanup();
        if (error || message.headers?.code === 503) return reject(new Error("code_file_transfer_failed"));
        try {
          resolve(message.json<unknown>());
        } catch (error) {
          reject(error);
        }
      },
    });
    const cleanup = () => {
      signal.removeEventListener("abort", aborted);
      subscription.unsubscribe();
    };
    const aborted = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) return aborted();
    try {
      connection.publish(subject(runId), JSON.stringify(value), { reply });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/** A close is best effort; the owner also closes on its operator deadline or process shutdown. */
export function closeCodeFileTransport(runId: string) {
  try {
    getProcessNats().publish(subject(runId), JSON.stringify({ op: "close" }));
  } catch {
    // Cleanup must still settle the durable run when its broker connection has already closed.
  }
}
