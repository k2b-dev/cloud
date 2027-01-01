import { spyOn } from "bun:test";
import type { Msg, NatsConnection } from "@nats-io/transport-node";

/**
 * Calls `then` once, in the tick in which NATS hands `connection` the first JetStream message that `matches` accepts:
 * the worker has received the message, and its handler has not begun. That is the unlucky moment for a worker to stop.
 * It sees the pulls that begin after this call, so start the worker afterwards. Returns a function that removes it.
 */
export const atDelivery = (connection: NatsConnection, matches: (message: Msg) => boolean, then: () => void): (() => void) => {
  const subscribe = connection.subscribe.bind(connection);
  let reached = false;
  const spy = spyOn(connection, "subscribe").mockImplementation((subject, options) => {
    const deliver = options?.callback;
    if (!deliver) return subscribe(subject, options);
    return subscribe(subject, {
      ...options,
      callback: (error, message) => {
        deliver(error, message);
        // Only a JetStream delivery carries its acknowledgement subject as reply.
        if (reached || !message.reply?.startsWith("$JS.ACK.") || !matches(message)) return;
        reached = true;
        then();
      },
    });
  });
  return () => spy.mockRestore();
};
