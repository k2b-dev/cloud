---
title: Alert webhooks
navTitle: Alert webhooks
section: Operations
order: 1161
description: Receive Cloud's health alerts and verify that a delivery comes from Cloud.
tags: [observability, health, webhooks, alerts, signatures]
updated: 2026-11-30
---

# Alert webhooks

Cloud reports the health of its applications to an address you choose.
Configure each alert under **Observability → Alerts & webhooks**: the target
address, a `GET` ping or a `POST` with a JSON body, the applications it
watches, the lowest status it reports, and when it repeats.

A target on an internal network needs an entry in
`gateway.webhook_allowed_targets`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

## Signed deliveries

Cloud signs every delivery as the
[Standard Webhooks](https://www.standardwebhooks.com/) specification
describes, with the symmetric `v1` scheme. Each delivery carries three
headers:

| Header | Value |
| --- | --- |
| `webhook-id` | The message ID, such as `msg_…`. Every attempt of one message keeps it, so a receiver can drop a repeat. |
| `webhook-timestamp` | The time of this attempt in Unix seconds. |
| `webhook-signature` | One or more `v1,<base64>` signatures, separated by spaces. |

Each signature is an HMAC-SHA256 over `<webhook-id>.<webhook-timestamp>.<body>`.
The key is the base64 part of the alert's secret after the `whsec_` prefix. A
`GET` ping has no body, so its signature covers an empty body.

Every alert has its own secret. Cloud shows it once, when the alert is
created; copy it then and store it with the receiver. Cloud keeps the secret
encrypted with `APP_SECRET` and never returns it again, in the API or in logs.

A receiver that does not check signatures keeps working: the headers are
additions, and the body is unchanged.

## Renew a secret

Open the alert and choose **Renew secret**. Cloud shows the new secret once.
For 24 hours, each delivery carries two signatures, one with the new secret
and one with the previous one, so the receiver can switch without missing a
delivery. The alert shows until when the previous secret still signs. Renewing
again during that time ends the oldest secret at once.

If `APP_SECRET` changed and Cloud can no longer read an alert's secret, its
deliveries fail with a message that asks for a renewal. Renew the secret and
store the new one with the receiver.

## Verify a delivery

Verify the raw request body, before you parse it. Reject a delivery whose
timestamp is too far from your clock; the reference libraries allow five
minutes. Accept the delivery when any of the `v1` signatures matches.

The Standard Webhooks project publishes
[verification libraries](https://github.com/standard-webhooks/standard-webhooks#reference-implementations)
for JavaScript and TypeScript (`standardwebhooks` on npm), Python, Go, Java and
Kotlin, Rust, Ruby, PHP, C#, and Elixir. With the JavaScript library:

```ts
import { Webhook } from "standardwebhooks";

// The secret Cloud showed when the alert was created: whsec_…
const webhook = new Webhook(process.env.CLOUD_ALERT_SECRET!);

export async function receive(request: Request): Promise<Response> {
  const body = await request.text();
  try {
    // Throws when no signature matches or the timestamp is out of tolerance.
    // A GET ping has an empty body: pass { jsonParse: false } as the third argument.
    const alert = webhook.verify(body, Object.fromEntries(request.headers));
    // Use the webhook-id header to ignore a message you already handled.
    console.log("verified alert", alert);
    return new Response(null, { status: 204 });
  } catch {
    return new Response("invalid signature", { status: 401 });
  }
}
```

Without a library, the same check in Node.js or Bun:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyCloudAlert(secret: string, headers: Headers, body: string): boolean {
  const id = headers.get("webhook-id") ?? "";
  const timestamp = headers.get("webhook-timestamp") ?? "";
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 5 * 60) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = Buffer.from(createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64"));
  return (headers.get("webhook-signature") ?? "")
    .split(" ")
    .filter((entry) => entry.startsWith("v1,"))
    .some((entry) => {
      const given = Buffer.from(entry.slice(3));
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}
```

## Retries and repeats

A delivery attempt that fails inside Cloud, for example because the database
was briefly unavailable, is retried with the same `webhook-id` and the same
body: the health report from when the message was created. Only the timestamp
and the signatures are new. A target that rejects or does not answer is
recorded on the alert; the next health check that meets the alert's rules
sends a new message with a new `webhook-id`.

## After this update

Alerts created before signing have no secret yet. Cloud creates one at the
alert's next delivery, and from then on signs every delivery. Nobody has seen
that secret, so receivers that ignore the headers notice no change. To start
verifying such an alert, choose **Renew secret** and store the secret Cloud
shows with the receiver. Signatures of the unseen secret stop after the 24-hour
overlap.

The migration adds three columns to `gateway.health_webhooks`. It needs no
manual step and no downtime.
