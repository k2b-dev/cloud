import { describe, expect, test } from "bun:test";
import { generateWebhookSecret, signWebhook, WEBHOOK_SECRET_PREFIX, webhookSignatureHeaders } from "./webhook-signing";

// The symmetric test vector of the Standard Webhooks reference libraries
// (standard-webhooks/standard-webhooks, libraries/go/webhook_test.go, and the other language libraries).
const vector = {
  secret: `${WEBHOOK_SECRET_PREFIX}MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw`,
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

describe("Standard Webhooks signing", () => {
  test("signs the published test vector", () => {
    expect(signWebhook(vector.secret, vector.id, vector.timestamp, vector.body)).toBe(vector.signature);
  });

  test("sends the three headers, newest secret first, space-delimited during a renewal", () => {
    const next = generateWebhookSecret();
    const headers = webhookSignatureHeaders({ ...vector, secrets: [next, vector.secret] });
    expect(headers["webhook-id"]).toBe(vector.id);
    expect(headers["webhook-timestamp"]).toBe("1614265330");
    expect(headers["webhook-signature"]).toBe(`${signWebhook(next, vector.id, vector.timestamp, vector.body)} ${vector.signature}`);
    expect(webhookSignatureHeaders({ ...vector, secrets: [vector.secret] })["webhook-signature"]).toBe(vector.signature);
  });

  test("a new secret carries the prefix and 32 random bytes", () => {
    const secret = generateWebhookSecret();
    expect(secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);
    expect(Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), "base64")).toHaveLength(32);
    expect(generateWebhookSecret()).not.toBe(secret);
  });
});
