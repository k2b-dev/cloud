import { appEvents } from "@k2b/cloud/events";
import type { SQL } from "bun";
import { z } from "zod";
import type { mailCapabilities } from "./capabilities";

export const mailEvents = {
  "message.received": {
    version: 1,
    title: "Message received",
    description: "An incoming message reached its first eligible placement in a mailbox.",
    subject: "message",
    place: "mailbox",
    catchup: "message.event",
    schema: z.strictObject({ receiptId: z.uuid() }),
  },
} as const;

// Resolve the platform binding lazily; capability handlers import the Mail services.
const publisher = appEvents<typeof mailCapabilities>("mail");

/** The caller owns the receipt transaction; the platform reconciles its committed outbox. `message` and `mailbox` are public IDs. */
export const publishMessageReceived = async (
  tx: SQL,
  { message, mailbox, receiptId }: { message: string; mailbox: string; receiptId: string },
): Promise<void> => {
  await publisher.publish(tx, "message.received", { subject: message, place: mailbox, data: { receiptId } });
};
