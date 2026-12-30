---
title: Outgoing mail
navTitle: Outgoing mail
section: Platform services
order: 535
description: Send application mail through operator-managed profiles and read its delivery status.
tags: [mail, smtp, permissions, services]
updated: 2026-12-26
---

# Outgoing mail

SMTP and bounce IMAP targets must be public unless the operator allows them with
`outgoing_mail.allowed_targets` in Core; see [Outgoing mail operations](/en/docs/operations/outgoing-mail#configure-a-sender).

Declare `platformPermissions: ["mail:send"]`, then use `mail` from
`@k2b/cloud/services` after `app.start()` completes. Cloud owns sender profiles,
SMTP configuration, delivery, and the send log. Applications never configure
SMTP themselves.

```ts
import { defineApp } from "@k2b/cloud";
import { mail } from "@k2b/cloud/services";

export const app = defineApp({
  id: "inventory",
  name: "Inventory",
  icon: "ti ti-box",
  description: "Stock management",
  baseUrl: "http://inventory:3000",
  routes: ["/api/inventory"],
  platformPermissions: ["mail:send"],
});

// Call after app.start() completes.
const result = await mail.send({
  to: ["customer@example.org"],
  subject: "Your order",
  text: "Your order is ready.",
  ref: { scope: "order", id: "42" },
  key: "order-42-ready",
});
if (result.ok) console.log(result.data.id, result.data.status);
else console.error(result.error.code, result.error.message);
```

Identity is the application started in this process; no method accepts an
application ID. All methods return `{ ok: true, data }` or
`{ ok: false, error }`. Application grants are platform policy, not isolation
for untrusted code: applications share the database and `APP_SECRET`.

## Choose a sender

`mail.profiles()` returns the allowed profiles. Default access follows the
installation's current default. Selected access can allow several profiles;
an empty selection blocks sending. With no configured profiles, discovery
returns an empty list.

| Profile field | Meaning |
| --- | --- |
| `key`, `name`, `from` | Profile key, display name, and sender address |
| `default` | Whether this is the installation's default sender |
| `maxAttachmentBytes` | Total attachment byte limit per message |
| `quota.dailyRecipients` | Per-application rolling 24-hour recipient limit; `null` means unlimited |
| `quota.usedLast24h` | Recipients recorded for this application and profile in the last 24 hours, excluding cancelled records |

Pass `profile: "alerts"` to choose an allowed sender. Omit it to use the default;
if your application cannot use that default, pass an explicit allowed profile.
The quota check and acceptance are atomic, including concurrent sends. Failed
and queued records count toward quota; cancelled records do not. Pacing applies
to `mail.enqueue`; immediate `mail.send` delivery does not use it.

## Send a message

`mail.send(message, { signal?, acceptWithinMs? })` accepts these fields:

| Field | Contract |
| --- | --- |
| `to` | 1–50 addresses using HTML email syntax; write internationalized domains in ASCII/punycode form |
| `subject` | At most 998 characters, without CR or LF |
| `text` | Required plain text, at most 512 KiB in UTF-8, without NUL |
| `html` | Optional HTML, at most 512 KiB in UTF-8; sanitized with Cloud's email sanitizer and sent without a frame. Quotes (`blockquote`), preformatted blocks (`pre`), horizontal lines (`hr`), strikethrough (`del`), and table-cell alignment (`align`) are kept. Links keep `http:`, `https:`, `mailto:`, and `tel:` addresses; a `tel:` address must hold a phone number such as `tel:+49-731-000000` |
| `fromName` | Optional sender display name, at most 998 characters without CR, LF, or NUL; the sender address always comes from the profile |
| `replyTo` | Optional address using HTML email syntax; write internationalized domains in ASCII/punycode form |
| `profile` | Optional profile key |
| `attachments` | Optional streamed attachments, at most 20 per message, within the profile's total byte limit |
| `headers` | Optional custom headers from the allow-list below |
| `ref` | Optional `{ scope, id }` for domain lookup; scope and id at most 200 characters each; not unique |
| `actor` | Optional `RequestActor`; the log keeps its type and ID, and Cloud looks up the name when somebody reads the log |
| `key` | Optional per-application idempotency key, at most 200 characters |

The sender name uses `fromName`, then the profile's sender name, then the
registered application name (or application ID if offline). Mail sent as app
`core` and profile test sends use the installation's `app.name` as the fallback.
The envelope sender is the profile address. Acceptance fixes `Message-ID` to
`<record-id@sender-domain>`; retries retain that ID.

A failed result says in `error.acceptance` whether a message may have been
recorded; see [Limit a call and settle its outcome](#limit-a-call-and-settle-its-outcome).
Once accepted, the result
is successful even when delivery fails: inspect `data.status` and `data.error`.
`send` waits up to 30 seconds for an attempt to settle, following wakeups and
reading the durable log every two seconds. A timeout can return `queued` or
`sending`. Aborting `signal` stops only the wait; accepted mail remains queued
for delivery. Read its status with `list`.

Core retries temporary SMTP errors, connection failures, and timeouts after
one minute, doubling to at most one hour, until the 24-hour delivery deadline.
Permanent SMTP errors fail the record. When every recipient is rejected, the
record retries if any rejection was temporary (4xx); otherwise it fails.
If some recipients are accepted and others rejected, status is `sent`, with
the rejected recipients in `failures`.
Delivery is **at least once**: a crash after SMTP acceptance but before the log
update can send the same message again. `sent` means SMTP accepted it, not that
it reached the recipient's inbox.

### Stream attachments

Each `MailAttachment` has `filename`, `contentType`, and `content` as a
`Uint8Array`, `Blob`, or `ReadableStream<Uint8Array>`. A stream is consumed once.
Attachment filenames and content types must be non-empty, at most 998
characters each, without CR, LF, or NUL. Access and the recipient quota are
checked before attachments are uploaded. Cloud counts bytes and computes
SHA-256 while uploading; oversized input stops the upload. All attachments of
one send or enqueue call share one 60-second upload budget. Batch uploads are
sequential; the budget covers the entire batch, rather than restarting for
each message. `acceptWithinMs` can end the upload earlier. An attachment is stored outside
Postgres, and the record keeps only filename, content type, byte size,
and SHA-256. Core verifies size and checksum before delivery. Missing or
changed attachments fail the record with `attachment_lost`. Terminal records
release stored attachment objects.

### Supply custom headers

Header names are case-insensitive. Allowed headers are `X-*` except
`X-Cloud-*`, `List-Id`, `List-Unsubscribe`, `List-Unsubscribe-Post`,
`In-Reply-To`, `References`, `Auto-Submitted`, and `Precedence`.
Names use printable ASCII except colon; values cannot contain CR, LF, or NUL. The complete custom header block is limited to
8 KiB in UTF-8, including names and separators. Duplicate names with different
casing are rejected. Cloud owns addressing, Message-ID, and MIME headers.

### Retry a call with an idempotency key

A known `key` returns the existing record for this application without another
send. Newly supplied stream attachments are cancelled without being read. A
concurrent loser removes its already uploaded objects and returns the winning
record. Keys live as long as their log rows: after record retention deletes a
row, the key can accept another message. Idempotency does not remove the
at-least-once SMTP caveat.

## Enqueue a batch

Use `mail.enqueue(messages, { acceptWithinMs? })` for bulk delivery. It accepts **1–1000 messages**
and returns `{ batchId, ids }` immediately after acceptance, without waiting
for delivery. Each message uses the same fields, profile access rules, headers,
sanitization, and attachment limits as `send`. Duplicate keys within one call
are `bad_input`.

```ts
const batch = await mail.enqueue([
  { to: ["first@example.org"], subject: "Stock update", text: "New stock arrived.", key: "stock-42-first" },
  { to: ["second@example.org"], subject: "Stock update", text: "New stock arrived.", key: "stock-42-second" },
]);
if (batch.ok) {
  const status = await mail.list({ batchId: batch.data.batchId }, { perPage: 100 });
  console.log(status);
}
```

Acceptance is **all or nothing**. Invalid input, denied access, attachment
failures, exhausted quota, or a full backlog reject the whole call and cancel
all supplied streams.
Quota counts the batch's new recipients together for each profile, per
application, over the rolling 24 hours. The check runs before uploads and again
atomically with acceptance. `quota_exceeded.requested` is the recipient sum for
the affected profile, excluding known keys.

Known per-application keys map to their first accepted records, and their new
streams are cancelled without being read. `ids` preserves input order, including
pre-existing IDs. If every message already belongs to one earlier batch, that
batch ID is reused. Otherwise a new batch ID contains only new records;
pre-existing records keep their original batch membership. When every input
is known but spans batches or immediate sends, the new batch ID has no rows.
Follow those existing records by their returned IDs in groups of at most 100.
Concurrent losers delete their uploaded objects and return the winning records.

A failed call says in `error.acceptance` whether the batch may have been
recorded. Repeating the call with the same keys is safe and returns the accepted
records.

Core paces the bulk lane per profile across applications and Core replicas.
Each attempt consumes one slot at `60,000 / pacePerMinute` milliseconds;
immediate sends use their separate lane. `backlog_full` (status 409) rejects a
call when queued bulk messages plus its new messages would exceed
`pacePerMinute × 1440` for any profile: 24 hours of nominal delivery capacity.
Actual throughput can be lower because each profile's sender is sequential
and opens a new SMTP connection per message.
Reduce the batch, wait for capacity, or ask the operator to adjust the pace.

Due retries and fresh mail go out in due-time order. Temporary SMTP errors,
connection failures, and timeouts use the same retry schedule as `send`: one
minute, doubling up to one hour. Every new record has a 24-hour delivery deadline.
The 30-second recovery scan fails expired queued bulk mail with its last answer
without using a pacing slot. Permanent SMTP failures fail immediately.
Revoked access cancels delivery before the next attempt. Dropping the
`mail:send` declaration cancels accepted mail of a registered app before its
next attempt with `profile_not_allowed`, in both lanes. Temporary absence from
the registry does not cancel mail. Queued mail of a deleted profile is cancelled
with `profile_removed`: bulk rows by the next recovery scan, immediate rows
before their next attempt. Delivery remains at least once: a crash after SMTP
acceptance and before the log update can repeat a message.

## Limit a call and settle its outcome

Without a limit, a call takes as long as its steps need. The upload alone may
take 60 seconds, and a wait for a database lock has no limit. Pass
`acceptWithinMs` to limit the whole call until the mail is accepted:

```ts
const result = await mail.send(message, { acceptWithinMs: 5_000 });
const batch = await mail.enqueue(messages, { acceptWithinMs: 20_000 });
```

The limit covers the access and quota checks, the check that mail storage is
ready, attachment uploads, and every wait for a database connection or lock.
When it passes, the call cancels its uploads and returns `mail_unavailable`. It
never starts to commit the mail after that, and the database refuses a commit
that arrives late. Use whole milliseconds from 1 to 2,147,483,647; any other
value is `bad_input`.

`signal` has a different job. It ends the wait for delivery after `send` has
accepted the message:

| Option | Ends | The message afterwards |
| --- | --- | --- |
| `acceptWithinMs` | The call before acceptance | Not accepted, or open as described below |
| `signal` | The wait after acceptance | Accepted; Core delivers it |

`acceptWithinMs` does not shorten the wait of up to 30 seconds after acceptance.
Pass `signal: AbortSignal.abort()` as well to return as soon as the message is
accepted.

### Read the outcome of a failed call

Every error of `send` and `enqueue` has the field `error.acceptance`:

| `error.acceptance` | Meaning | What to do |
| --- | --- | --- |
| `not_accepted` | The call recorded nothing and will not record anything later. This also holds for earlier calls with the same `key` that have returned. | Show the error, correct the message, or send again. A new `key` is safe. |
| `unknown` | A message may be recorded. The commit had started but its reply is missing, or Cloud could not look up the `key` yet. | Repeat the call with the same message and `key` until it returns a record or `not_accepted`. |

Only `mail_unavailable` can be `unknown`. Every other code is a definite
refusal. `bad_input` and `mail_not_declared` refuse this call only, because Cloud
returns them before it looks up the `key`.

A repeated call first waits until earlier calls with the same `key` have
committed or rolled back. Its answer therefore settles them too. Do not send
with a new `key` while an outcome is `unknown`, because the recipient can then
get the mail twice. Without a `key`, a repeated call cannot settle the outcome;
look for the record with `mail.list` and its `ref` instead.

For `enqueue`, `not_accepted` means that the call recorded none of its messages.
Messages that earlier calls recorded under their keys stay recorded.

### Save the intent and send after the commit

Do not call `mail.send` or `mail.enqueue` inside your own database transaction.
Your transaction would hold its locks while Cloud uploads attachments and waits
for its own locks. A rollback also cannot take back a mail that Cloud has
already accepted.

Save the intent to send in the same transaction as the change it reports. Send
it after the commit with a `key` that stays the same on every attempt, such as
the ID of the saved row. [`createPgOutbox()`](/en/docs/data/migrations-and-transactions#deliver-an-outbox)
repeats a row until `publish` succeeds, also after a crash. The table
`inventory.order_mails` has the [outbox columns](/en/docs/data/migrations-and-transactions#create-the-table),
`order_id`, and `recipient`.

```ts
import { sql } from "@k2b/cloud";
import { mail } from "@k2b/cloud/services";
import { createPgOutbox } from "@k2b/cloud/services/outbox";

type OrderMail = { id: string; attempts: number; order_id: string; recipient: string };

export const orderMails = createPgOutbox<OrderMail>({
  table: "inventory.order_mails",
  name: "inventory:order-mails",
  orderBy: "order_id",
  sequence: "seq",
  reconcileIntervalMs: 10_000,
  publish: async (row) => {
    const result = await mail.send(
      {
        to: [row.recipient],
        subject: "Your order is ready",
        text: "You can pick up your order.",
        ref: { scope: "order", id: row.order_id },
        key: `order-mail-${row.id}`,
      },
      // Return once the mail is accepted; the send log shows its delivery.
      { acceptWithinMs: 10_000, signal: AbortSignal.abort() },
    );
    if (result.ok) return;
    const { code, message } = result.error;
    if (code === "bad_input") {
      // This message can never be accepted. Show that on the order instead of repeating it.
      await sql`UPDATE inventory.orders SET mail_error = ${message} WHERE id = ${row.order_id}::uuid`;
      return;
    }
    // Keep the row. The next attempt uses the same key, so it also settles an unknown outcome.
    throw new Error(`${code}: ${message}`);
  },
});

export const completeOrder = async (orderId: string): Promise<boolean> => {
  const completed = await sql.begin(async (tx) => {
    const [order] = await tx`UPDATE inventory.orders SET status = 'ready' WHERE id = ${orderId}::uuid AND status = 'open' RETURNING email`;
    if (!order) return false;
    await tx`INSERT INTO inventory.order_mails (order_id, recipient) VALUES (${orderId}::uuid, ${order.email})`;
    return true;
  });
  if (completed) void orderMails.notify();
  return completed;
};
```

Start and stop the outbox with the application, as described in
[Define the dispatcher](/en/docs/data/migrations-and-transactions#define-the-dispatcher).
Keep `acceptWithinMs` well below the outbox's `claimMs`, which is 30 seconds by
default. After that time another replica may repeat the row. The shared `key`
still prevents a second mail.

## Read application delivery status

`mail.list(filter?, page?)` returns the calling application's records unless
`apps` names others; see [Read other apps' mail](#read-other-apps-mail). It works
for applications that declare `mail:send` or `mail:read`. All filters combine:

| Filter | Matches |
| --- | --- |
| `ref: { scope, id? }` | The record's domain reference; `id` optional |
| `ids` | At most 100 record UUIDs |
| `batchId` | Records of one `mail.enqueue` batch |
| `status` | Any of `queued`, `sending`, `sent`, `failed`, `bounced`, `cancelled` |
| `since`, `until` | ISO timestamps; `createdAt` from `since` (inclusive) to `until` (exclusive) |
| `q` | Up to 200 characters with at least three letters or digits in a row, case-insensitive, found anywhere in a recipient address or the subject; no control characters |
| `recipient` | One address, matched exactly but case-insensitively |
| `apps` | Application IDs to read, at most your own and the 100 an operator can grant; omitted means only your own |

`q` and `recipient` are trimmed. `%` and `_` in `q` match literally. Search
covers subjects and recipients, not message bodies. Indexes keep both searches
fast on large logs; they need three letters or digits in a row, so a `q` such
as `ab` or `...` is `bad_input`. A search may take five seconds. One that
matches a large share of a big log, or that runs while Core still builds the
search indexes after an upgrade, returns `bad_input` with a message that it took
too long. Narrow it with a longer term, fewer `apps`, or `since` and `until`.

`bounced` means a standard delivery status notification (RFC 3464) reported
failed recipients after SMTP acceptance (`sent`). Core collects these reports
asynchronously from the sender profile's optional IMAP mailbox and adds
`{ recipient, reason, at }` entries to `failures`. Reports must match the stored
Message-ID and a message recipient (Final-Recipient or Original-Recipient,
case-insensitive); failures retain the stored recipient spelling. Later
sender-domain changes do not affect matching. Delayed reports and
non-standard bounces are ignored. The absence of a bounce does not prove inbox
delivery. Administrators configure collection in
[Outgoing mail operations](/en/docs/operations/outgoing-mail).

```ts
const first = await mail.list({ ref: { scope: "order", id: "42" } }, { perPage: 20 });
if (first.ok && first.data.nextCursor) {
  const next = await mail.list(
    { ref: { scope: "order", id: "42" } },
    { perPage: 20, cursor: first.data.nextCursor },
  );
  console.log(next);
}
```

Pages follow `createdAt` descending, then ID ascending, with a maximum of 100
records. Use `nextCursor` with the same filter and page size for stable
navigation even when newer rows arrive or the cursor row is deleted. The page
also retains Cloud's `items`, `page`, `perPage`, `total`, and `hasNext` fields;
`page` without a cursor uses offset paging, and `total` reflects current rows.

A `MailRecord` includes `id`, `appId` (the sending application), `profile`,
optional `batchId` and `ref`, `to`, `subject`, optional `text`, attachment
metadata, `status`, optional `error`, `failures: [{ recipient, reason, at }]`,
`attempts`, optional `actor: { id, name }` with the current name, `createdAt`, optional `sentAt`, and
optional `contentPurgedAt`. Text disappears after content retention; subject,
recipients, actor, and attachment metadata remain until record retention, and
stay searchable until then. SMTP credentials are never returned.

### Read other apps' mail

A business system often spans several applications on one installation, for
example invoices, customers, and HR. One of them can offer an "Emails" page
across all of their mail:

1. Declare `platformPermissions: ["mail:read"]`, next to `mail:send` if the
   application also sends.
2. Ask the operator to choose which applications' mail it may read, in
   **Administration → Outgoing mail → Apps** or with
   [`cld admin outgoing-mail apps set-log-access`](/en/docs/operations/outgoing-mail#let-an-app-read-other-apps-mail).
   Without a choice, an application reads only its own mail.
3. Call `mail.readableApps()` for the application IDs you may read: your own
   first, then the granted ones. Pass them, or a subset, as `filter.apps`.

Cloud checks the declaration and the grants on every call, so a revoked grant
applies to the next call. Naming an application without `mail:read` returns
`mail_not_declared`; naming one without a grant returns `app_not_allowed`
(both status 403). Core's own mail (notifications, sign-in links, password
resets) is never readable by applications.

In `mail.list`, other applications' records carry metadata only, even with
content access: `text` is returned for your own records, never for theirs.
Read access does not let an application send,
cancel, or change mail.

Cloud only decides which applications' mail your application may read.
**Your application decides which of its users may see it**: put the page and
its API behind your own permission check, as in
[the Emails page example](#emails-page-across-apps).

### Read one approved mail text

Use `mail.content(id, { actor, requestId })` from `@k2b/cloud/services` after
your service has authorized the actual mail record. The operator must explicitly
choose **Content** for the source application; **Metadata** remains the default
and includes recipients, subject and attachment names. Content includes metadata
and permits individual reads of existing and future mail within retention.
Own mail needs `mail:send` or `mail:read`, without a self-grant; foreign mail
needs `mail:read` and the current content grant. An administrator actor does
not bypass application grants. Core mail remains unavailable to other apps.

The result is `Result<MailContent, MailServiceError>`:

- `{ purged: false, text: string | null, attachmentNames: string[] }`;
- `{ purged: true, contentPurgedAt: string }` after content retention.

An empty or null text is not a purge marker. This method returns no HTML,
headers, attachment bytes or download links. It writes one
`outgoing_mail.message.read` audit event, including the source app, reading app,
acting user or service account and invocation provenance, before returning
either successful result. An audit or storage failure returns `mail_unavailable`
without content. The audit contains no mail text or attachment names.

Pass the current authenticated `RequestActor` from trusted server code.
`requestId` joins the application's request trail; without it an invocation's
request ID is used when present. Actor validation checks structure, not
credential authenticity. Never accept an actor from browser JSON, a saved job
snapshot or a workload credential alone. Background work uses the existing
[mandate and invocation flow](/en/docs/identity/background-mandates), which
resolves current authority; this method adds no mandate evaluator or scopes.

An invalid UUID or actor context returns `bad_input` (400). An unknown/deleted
ID and mail outside the app's metadata grants return the same `message_unknown`
(404), including Core mail. A metadata-visible record without a content grant
returns `app_not_allowed` (403), without text or purge time. Revocation and
content-to-metadata changes block subsequent reads. A read already admitted
commits its audit before the policy change; delivered text cannot be recalled.
Retention is serialized with the read: it returns the body or the committed
purge marker, never a mixture. It does not cache or copy bodies.

Authorize the actual `(appId, ref.scope, ref.id)` against current domain data,
credential scope caps and resource binding. `ref` is optional and not unique;
a subject or recipient is no substitute for that check. Without a recognized
reference, deny access unless your domain explicitly grants application-wide
visibility. Missing and domain-invisible records must have the same public
response. The following Backoffice service accepts only invoice mail and uses
its current domain service to check the access subject. It asks the platform what
the credential allows, because an API key without scopes has no limit of its own.

```ts
import type { AccessSubject } from "@k2b/cloud/contracts";
import { hasCredentialScope, type RequestAuthority } from "@k2b/cloud/server";
import { isCodeAccount, mail } from "@k2b/cloud/services";
import { fail } from "@k2b/stdlib";

export const createInvoiceMailReader =
  (mayReadInvoice: (subject: AccessSubject, invoiceId: string) => Promise<boolean>) =>
  async (id: string, authority: RequestAuthority, requestId: string) => {
    const hidden = () => fail({ code: "message_unknown" as const, message: "Mail unavailable.", status: 404 as const });
    if (!hasCredentialScope(authority, "backoffice", "read", "write", "admin")) return hidden();
    const { actor, accessSubject } = authority;
    const apps = await mail.readableApps();
    if (!apps.ok) return apps;
    const page = await mail.list({ ids: [id], apps: apps.data }, { perPage: 1 });
    if (!page.ok) return page;
    const record = page.data.items[0];
    if (!record || record.appId !== "invoices" || record.ref?.scope !== "invoice") return hidden();
    // The account of an object stays at its object. A person has no service account, and Code reaches what was shared with it.
    if ("serviceAccount" in actor && !isCodeAccount(actor.serviceAccount)) {
      const { owner } = actor.serviceAccount;
      if (!owner) return hidden();
      if (owner.kind === "resource" && (owner.ref.type !== "backoffice.invoice" || owner.ref.id !== record.ref.id)) return hidden();
    }
    if (!(await mayReadInvoice(accessSubject, record.ref.id))) return hidden();
    return mail.content(record.id, { actor, requestId });
  };
```

Mount the consumer route behind its application route policy. Pass
`auth.getAuthority(c)` and the current request ID to the service, return
`Cache-Control: no-store`, and localize public messages in your application.
Render returned text and filenames as escaped text, with no `innerHTML` or
remote image loading. Recheck on reload and show failures with a retry action.
Do not preload foreign bodies or embed them in SSR before authorization.

## Handle errors

| Acceptance error | Meaning |
| --- | --- |
| `bad_input` | Invalid addresses, message, headers, filter, or page |
| `mail_not_declared` | The application did not declare `mail:send`, or `mail:read` for reading other apps' mail |
| `app_not_allowed` | `filter.apps` names an application whose mail the operator did not let you read; status 403 |
| `profile_unknown` | The requested profile does not exist |
| `profile_not_allowed` | The application cannot use the requested profile |
| `profile_required` | No usable default; choose an allowed profile explicitly |
| `quota_exceeded` | Rolling recipient quota exhausted; error includes `limit`, `used`, `requested` |
| `backlog_full` | Bulk profile queue exceeds 24 hours at its configured pace; status 409 |
| `attachments_too_large` | Total attachment bytes exceed the profile's limit |
| `attachment_storage_full` | Attachment storage has no capacity |
| `mail_unavailable` | Application not started, no profile configured, required storage unavailable, or `acceptWithinMs` passed; read [`error.acceptance`](#read-the-outcome-of-a-failed-call) |

Recorded delivery errors include `smtp_failed`, `attachment_lost`,
`profile_removed`, `profile_not_allowed`, and `cancelled_by_admin`.
Profile administration also uses `profile_exists`, `profile_is_default`,
`revision_conflict`, and `invalid_profile`. Admin log reads use
`message_unknown` and `batch_unknown`; cancelling a non-queued row returns `message_not_queued`.

Notification email also uses outgoing mail as app `core`: individual deliveries
use the immediate lane; notification batches use the default profile's paced
bulk lane. The notification service supplies its sanitized HTML frame.

## Examples

These functions run after `app.start()`. Database callbacks belong to your
application; they commit before resolving. Use compact domain IDs so generated
keys stay within the [idempotency key limit](#send-a-message).

### Invoice with a PDF attachment

Commit the issued invoice in your own database before calling this function;
retry sending the same invoice version without issuing it again. Store the
returned record ID with the invoice to [read delivery status](#read-application-delivery-status) later.
[PDF rendering](/en/docs/platform/pdf-and-templates) requires configured Gotenberg.

```ts
import type { RequestActor } from "@k2b/cloud/contracts";
import { mail, renderHtmlToPdf } from "@k2b/cloud/services";

export const sendInvoiceMail = async (
  invoice: { id: string; version: number; to: string; html: string },
  saveMailId: (invoiceId: string, recordId: string) => Promise<void>,
  actor?: RequestActor,
) => {
  const pdf = await renderHtmlToPdf({ html: invoice.html, title: `Invoice ${invoice.id}` });
  const result = await mail.send({
    to: [invoice.to],
    subject: `Invoice ${invoice.id}`,
    text: "Your issued invoice is attached.",
    attachments: [{ filename: `invoice-${invoice.id}.pdf`, contentType: pdf.contentType, content: pdf.pdf }],
    ref: { scope: "invoice", id: invoice.id },
    key: `invoice-${invoice.id}-v${invoice.version}`,
    actor,
  });
  if (!result.ok) {
    switch (result.error.code) {
      case "quota_exceeded": return { accepted: false, action: "retry_later" };
      case "attachments_too_large": return { accepted: false, action: "reduce_attachment" };
      case "profile_required": return { accepted: false, action: "choose_profile" };
      default: throw new Error(`${result.error.code}: ${result.error.message}`);
    }
  }
  await saveMailId(invoice.id, result.data.id);
  const status = result.data.status;
  const delivery = status === "queued" || status === "sending" ? "pending" : status;
  return { accepted: true, record: result.data, delivery };
};
```

An acceptance error needs the indicated action. Once accepted, `failed` is a
recorded delivery failure: show `record.error` instead of treating it as an
acceptance error. `queued` and `sending` remain pending; check the stored ID
later. See [Handle errors](#handle-errors) for other codes and
[Choose a sender](#choose-a-sender) when `profile_required` needs an explicit profile.
The stable invoice/version key prevents another acceptance on a retried request;
it does not remove [at-least-once delivery](#send-a-message). A deliberate
resend, for example to a corrected address after `failed`, needs a new key,
such as one with a stored resend counter (`invoice-<id>-v<version>-r<n>`). The
old key keeps returning the earlier record, including a failed one, until
[record retention](/en/docs/operations/outgoing-mail#set-retention) deletes it.

### One-time download link

Create a cryptographically random token and a separate, non-secret token ID in
your application. Set a short expiry, for example 15 minutes. This function
stores only the token hash and expiry in your database before using the
immediate `send` lane. The download handler must check expiry and atomically
mark the token as used when redeeming it. Keep the same token and ID when
retrying this send; `storeToken` must preserve an existing token's used state.

Message text and HTML stay in the send log until content retention removes
them (default 90 days). Administrators can read that content through an audited
operation, so these links must be single-use and short-lived. Cloud removes the
content early only for its own
[mail that gives access to an account](/en/docs/operations/outgoing-mail#mail-that-gives-access-to-an-account).
Applications cannot request this for their mail. Keep the link and
token value out of `ref`, `key`, headers, and the subject. See
[Retention](/en/docs/operations/outgoing-mail#set-retention) and
[Send log access](/en/docs/operations/outgoing-mail#inspect-the-send-log).

```ts
import { mail } from "@k2b/cloud/services";

type DownloadToken = { id: string; value: string; expiresAt: string };
type StoredDownloadToken = { id: string; downloadId: string; tokenHash: string; expiresAt: string };

export const sendDownloadLink = async (
  downloadId: string,
  to: string,
  origin: string,
  token: DownloadToken,
  storeToken: (token: StoredDownloadToken) => Promise<void>,
) => {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token.value)));
  const tokenHash = [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await storeToken({ id: token.id, downloadId, tokenHash, expiresAt: token.expiresAt });
  const link = new URL("/downloads/confirm", origin);
  link.searchParams.set("token", token.value);
  return mail.send({
    to: [to],
    subject: "Your download link",
    text: `Download your file: ${link.href}`,
    ref: { scope: "download", id: downloadId },
    key: `download-link-${token.id}`,
  });
};
```

Handle this `send` result like the invoice result above. A pending send can
outlive the token: do not extend its expiry to accommodate delivery retries.

### Resumable bulk stock update

Before starting, persist the run and a finite customer snapshot in your
application. Generate the run ID with `crypto.randomUUID()`; its fixed length
keeps every run/customer key distinct. Each customer appears once in the
snapshot. Validate addresses while building it, using the syntax from
[Send a message](#send-a-message): one invalid address rejects its whole chunk
with `bad_input` on every resume. Resume from the run's stored
`nextOffset`; commit accepted batch IDs and record IDs with the checkpoint in
`saveBatch`. If acceptance succeeded but checkpoint storage failed, reuse the
same run ID and customer keys: known keys return existing records.

```ts
import type { MailFilter, MailRecord } from "@k2b/cloud/contracts";
import { mail } from "@k2b/cloud/services";

export const enqueueStockRun = async (
  runId: string,
  customers: { id: string; email: string }[],
  startOffset: number,
  saveBatch: (batch: { batchId: string; ids: string[]; nextOffset: number }) => Promise<void>,
) => {
  let size = 1000;
  for (let offset = startOffset; offset < customers.length; ) {
    const messages = customers.slice(offset, offset + size).map((customer) => ({
      to: [customer.email],
      subject: "Stock update",
      text: "New stock arrived. Visit our catalogue to see it.",
      key: `stock-${runId}-${customer.id}`,
    }));
    const batch = await mail.enqueue(messages);
    if (!batch.ok) {
      const { code, limit, used } = batch.error;
      if (code === "quota_exceeded" && limit !== undefined && used !== undefined && limit > used) {
        // Each rejected chunk shrinks, so retries terminate.
        size = limit - used;
        continue;
      }
      if (code === "backlog_full" || code === "quota_exceeded") return { nextOffset: offset, reason: code };
      throw new Error(`${code}: ${batch.error.message}`);
    }
    await saveBatch({ ...batch.data, nextOffset: offset + messages.length });
    offset += messages.length;
  }
  return { nextOffset: customers.length };
};

export const readStockBatch = async (batchId: string, cursor?: string) => {
  const filter: MailFilter = { batchId };
  const items: MailRecord[] = [];
  // At most 1000 messages per batch, with 100 records per page.
  for (let page = 0; page < 10; page++) {
    const result = await mail.list(filter, { perPage: 100, cursor });
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    items.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: cursor };
};
```

When `reason` is `backlog_full`, save the rejected offset and schedule a later
attempt after capacity has freed; do not retry in a hot loop. The function
shrinks a chunk to the recipient quota that is still free, so `quota_exceeded`
means none is left. Schedule a later attempt after accepted recipients age out
of the rolling 24 hours, or ask the operator to raise the limit. A run larger
than the daily limit therefore spans several days. See
[Enqueue a batch](#enqueue-a-batch) for limits and acceptance rules.

Call `readStockBatch` when showing progress, and use its `nextCursor` for a
further bounded traversal if needed. A record can move from `sent` to
`bounced` when a standard DSN collected from the profile's optional IMAP mailbox
reports failed recipients. On a resumed run, known records retain their
original batch membership; use the saved `ids` to read them in groups of at
most 100, as described in [Enqueue a batch](#enqueue-a-batch).

### Emails page across apps

A back-office application shows the mail of the invoice, customer, and HR
applications in one place. It declares `platformPermissions: ["mail:read"]`
and the operator granted it those applications. The route answers "Did customer
X get the invoice in March?" with `q`, `recipient`, `since`, and `until`.
`mayReadSentMail` is your own authorization rule, for example an application
permission for the management team; Cloud does not decide it.

```ts
import type { MailFilter } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { mail } from "@k2b/cloud/services";
import { Hono } from "hono";

export const createEmailRoutes = (mayReadSentMail: (userId: string) => Promise<boolean>) =>
  new Hono<AuthContext>()
    .use("*", auth.requireRole("authenticated"))
    .use("*", auth.requireUser())
    .get("/emails", async (c) => {
      // Cloud decides whose mail this app may read; this app decides who sees it.
      const { person } = auth.getCaller(c);
      if (!person || !(await mayReadSentMail(person.id))) return c.json({ code: "forbidden" }, 403);
      const apps = await mail.readableApps();
      if (!apps.ok) return c.json({ code: apps.error.code }, apps.error.status);
      const { q, recipient, since, until, cursor } = c.req.query();
      const filter: MailFilter = {
        apps: apps.data,
        ...(q ? { q } : {}),
        ...(recipient ? { recipient } : {}),
        ...(since ? { since } : {}),
        ...(until ? { until } : {}),
      };
      const page = await mail.list(filter, { perPage: 50, cursor });
      if (!page.ok) return c.json({ code: page.error.code, message: page.error.message }, page.error.status);
      return c.json({
        items: page.data.items.map(({ id, appId, to, subject, status, failures, createdAt }) => ({
          id,
          appId,
          to,
          subject,
          status,
          failures,
          createdAt,
        })),
        nextCursor: page.data.nextCursor,
      });
    });
```

`?recipient=customer@example.org&since=2026-03-01T00:00:00Z&until=2026-04-01T00:00:00Z`
lists that customer's March mail across the granted applications; a `bounced`
status with its `failures` answers "Which mails to this address bounced?". Pass
`nextCursor` back with the same search for the next page. A `bad_input`
answer means the person needs to change the search: it is invalid, such as a
`q` without three letters or digits in a row, or it took too long and needs to
be narrower. Show its `message`. If the operator revokes a grant between
`readableApps()` and `list`, the call returns `app_not_allowed`; reload to use
the current grants.

## Move from an application-owned SMTP account

1. Replace the application's nodemailer transport with `mail` from
   `@k2b/cloud/services`. Remove its SMTP settings and environment variables,
   and declare `platformPermissions: ["mail:send"]` as shown above.
2. Ask the operator to create and assign a sender profile. They can reuse the
   application's former SMTP account as a dedicated profile. See the
   [operator migration steps](/en/docs/operations/outgoing-mail#move-an-applications-smtp-account).
3. Map message fields using [Send a message](#send-a-message): `to`, `subject`,
   and plain `text` are required; `replyTo` is optional. The sender address
   comes from the profile; use optional `fromName` for a display name. Optional
   `html` is sanitized and sent without a frame. Move attachments to the
   [attachment contract](#stream-attachments) and custom headers to the
   [allow-list](#supply-custom-headers).

There is no cc/bcc support. Cloud owns Message-ID, addressing, and MIME
headers; do not pass them as custom headers. Delivery is at least once, and
`sent` records SMTP acceptance rather than inbox delivery. Quota applies to
both APIs; pacing applies to `enqueue`. Use `send` for immediate messages and
`enqueue` for bulk runs. Give retryable calls stable keys and inspect the
accepted record's delivery status.

See [Outgoing mail operations](/en/docs/operations/outgoing-mail) for sender
configuration, retention, and admin log access, and
[Notifications](/en/docs/platform/notifications) for typed notifications.
