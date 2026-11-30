import { createHmac, randomBytes } from "node:crypto";

/**
 * Signatures of alert deliveries per Standard Webhooks (https://www.standardwebhooks.com/), symmetric scheme `v1`:
 * HMAC-SHA256 over `<webhook-id>.<webhook-timestamp>.<body>` with the base64 key after the `whsec_` prefix.
 */
export const WEBHOOK_SECRET_PREFIX = "whsec_";

/** A new signing secret: 32 random bytes, within the 24 to 64 bytes the specification asks for. */
export const generateWebhookSecret = (): string => `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString("base64")}`;

const signingKey = (secret: string): Buffer =>
  Buffer.from(secret.startsWith(WEBHOOK_SECRET_PREFIX) ? secret.slice(WEBHOOK_SECRET_PREFIX.length) : secret, "base64");

/** One `v1,<base64>` signature of a delivery. */
export const signWebhook = (secret: string, id: string, timestamp: number, body: string): string =>
  `v1,${createHmac("sha256", signingKey(secret)).update(`${id}.${timestamp}.${body}`).digest("base64")}`;

/**
 * The three Standard Webhooks headers of one delivery attempt. Every secret signs: the current one first, during a
 * rotation the previous one after it, space-delimited, so a receiver accepts the delivery with either key.
 */
export const webhookSignatureHeaders = (input: {
  id: string;
  /** Unix seconds of this attempt. */
  timestamp: number;
  body: string;
  secrets: readonly string[];
}): Record<"webhook-id" | "webhook-timestamp" | "webhook-signature", string> => ({
  "webhook-id": input.id,
  "webhook-timestamp": String(input.timestamp),
  "webhook-signature": input.secrets.map((secret) => signWebhook(secret, input.id, input.timestamp, input.body)).join(" "),
});
