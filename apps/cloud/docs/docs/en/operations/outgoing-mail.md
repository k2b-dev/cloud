---
title: Outgoing mail operations
navTitle: Outgoing mail
section: Operations
order: 945
description: Configure senders, inspect the send log, and control outgoing mail retention.
tags: [mail, smtp, administration, upgrades]
updated: 2027-01-01
---

# Outgoing mail operations

Configure sender profiles in **Administration → Outgoing mail**, or use
`cld admin outgoing-mail` with an administrator account. This platform feature
is independent of the Mail application and its `cld mail` commands.

## Mail application formatting after an upgrade

The Mail application's Markdown output keeps horizontal rules, strikethrough,
and table-column alignment. Formulas that previously appeared as calculated
values now appear as their source, such as `=SUM(Amount)`, in previews and
sent messages. This also applies to signatures and provider draft copies.
Existing drafts need no migration. Already frozen send snapshots retain their
stored HTML and text. Notebooks keeps formula calculation.
See [Format outgoing messages](/en/apps/mail/guide#format-outgoing-messages).

## Shared drafts per mailbox

Starting with Cloud 0.77, shared editing is the default for new mailboxes, and
existing mailboxes switch once after log preparation. Its durability, send boundary,
deployment requirements and measured capacity are described in
[Mail collaborative drafts](mail-collaborative-drafts.md).

Browser updates now reconnect after 30 seconds without an acknowledgement,
using the same pending input and original synchronization base. A send waiting
for synchronization stops after that interval and keeps the text available
for retry or copying. No server configuration or data migration is required.

Mail's local plaintext recovery journals expire 24 hours after their last
write, matching the existing local draft-seed window. Mail removes expired
journals when it next opens or reads them. Journals from older releases receive
one recovery window when first opened. An authorized Mail session under a
different account clears the former account's Mail journals and prevents its
older tabs from writing them again. Short offline periods and signing in again
as the same account retain recovery input. Shared Yjs offline storage keeps
its existing separate lifecycle.

Each mailbox has a draft editing mode, `lock` or `shared`. The default is
`shared`: everyone with write access edits the same draft at once. With
`lock`, one person edits and others can take over.
A mailbox administrator sets the mode with
`cld mail configure --mailbox <id> --drafts shared|lock` or the mailbox API
(`PATCH /api/mail/mailboxes/:mailboxId` with `draftEditMode`); the change is
audited like other mailbox settings.

- The mode applies to drafts created after the change. Existing drafts keep
  the mode they were created with.
- **Rollback:** setting the mailbox back to `lock` stops new shared drafts.
  Drafts that are already shared keep shared editing, sending, Undo, and
  recovery until they are sent or discarded. Mail never converts them, so no
  typing is lost. After the one-time migration completes, an explicit lock
  setting survives restarts and later upgrades.
- Mail refuses `shared` with `409 SHARED_DRAFTS_UNSUPPORTED` until startup
  migration succeeds and the live log matches its declaration. Do not switch
  draft modes in the database to bypass this gate.
- When the document log is full, new writes return
  `409 DRAFT_DOCUMENT_STREAM_FULL` over HTTP, or `STORAGE_EXHAUSTED` on the
  room socket (which closes with code 1012).
  Accepted edits remain in the log. The editor retains unsent input and
  offers **Retry saving**. A send whose freeze marker cannot fit queues
  nothing; table actions and recovery restores leave the draft unchanged.
- Sending always compares the content the sender saw with the stored draft.
  If someone changed the draft in the same moment, Mail sends nothing and asks
  to check the text again.

### Cloud 0.77 upgrade note

Mail switches existing mailbox settings to shared in batches of 100, after
log readiness. `mail.shared_drafts_default_migration` records the durable cursor
and completion without changing the schema compatibility ledger. A deferred
start leaves the marker unset and retries on a later start. Drafts keep their
own edit mode and generation. The automatic switch writes no audit entries or live invalidations.
Administrators can use `cld mail configure --mailbox <id> --drafts lock` or
PATCH `draftEditMode` to return a mailbox to lock permanently, including before
migration completion.
Explicit choices through 0.77 are flagged and skipped. During a mixed rollout,
0.76 cannot record that flag; route changes to 0.77 or reapply them after completion.
There is currently no draft-mode selector in mailbox settings. See the [upgrade and rollback instructions](mail-collaborative-drafts.md#upgrade-and-switch-back-to-lock).

Two-node testing passed for 200 drafts with two and three editors each and
zero SQL per edit. At 500 drafts with two editors, RSS exceeded the 1 GiB
budget; that concurrency is outside the measured capacity. The new default
does not raise that limit.

Deploy the matching release to every Mail instance. Already scheduled
messages keep their immutable send snapshots.

### Durability and projection delay

Shared-room input travels from a Mail instance through the retained JetStream
log to editors on either instance. A retained echo acknowledges durability
after the JetStream publish acknowledgement. Admission and delivery perform
no SQL per edit. Access is checked at join and rechecked after committed
access or lifecycle events, which close affected sockets across instances.
Reconnects always check access again.

SQL snapshots use the platform's ordered writer and a per-draft distributed
lease. Mail schedules them after three seconds without input and at most
thirty seconds after the first input in a continuous burst. Leaving flushes
accepted input immediately. Shutdown drains connections and snapshot work;
startup and hourly reconciliation recover outstanding log work after a crash.

The snapshot updates the body, subject, recipients, sender and compose
settings together. It also records the first human edit as adoption and
queues the provider draft export. List previews and search use this SQL
projection, so they can lag live editors by the debounce interval plus worker
time. Provider copies also wait for the export queue. Thirty seconds bounds
the scheduling delay, not a failed or overloaded writer: inspect
`mail:draft-snapshots` failures and the shared-text snapshot backlog report.
Accepted input remains retained while persistence is unavailable.

### Capacity and measured limits

Each Mail process admits at most 512 sockets and eight editors per draft.
Ingress, queued delivery and native socket output each have a 64 MiB budget.
The room also bounds each connection to 200 queued input frames and closes
overloaded connections with 1013; pending input remains available for retry.
These are admission budgets, not a total memory guarantee. Reserve capacity
for Mail's other workloads before enabling shared editing.

Measured two-node results and their limits are recorded in
[Mail collaborative drafts](mail-collaborative-drafts.md#capacity-and-deployment).

Shared drafts require Sync 7.1 or later. The application-wide document log
reserves 1 GiB, rejects new events when full, and has no age expiry. Mail
prunes only the prefix covered by committed SQL snapshots. Frozen and
scheduled drafts still count; sent and discarded drafts do not. An idle
proof advances coverage without changing the draft cursor or revision.

An older log discards its oldest events and expires them after seven days. On
its first use after the upgrade, Cloud changes it to reject-full without an
age limit **in place**, keeping its name, byte limit and sequences. It never
recreates the stream: SQL cursors refer to those sequences. Right after Mail
has started, it runs one explicit step before it prunes anything: a draft
whose snapshot is older than the retained window may have lost expired
events, even when none of its events is left, so Mail marks it for recovery.
A checkpoint in `mail.draft_document_log_policy` records that this step
finished; a process that stops earlier repeats it on the next start. Until
some Mail instance has finished it, shared drafts can't be opened, saved or
sent, and the step retries while a draft it must mark is being edited. The separate dead-letter
stream keeps its seven-day age and 16 MiB budget. If the log cannot be
prepared, Mail logs the reason and refuses shared mode; its other features
remain available. Mail instances of an older release report drift for this
log once it is changed; deploy the release to every Mail instance first. See
[Topics that keep events until the application prunes them](/en/docs/operations/nats-operations#topics-that-keep-events-until-the-application-prunes-them).

To free a full log, restore SQL snapshot persistence, retry saving pending
shared drafts, and retry the rejected input after the covering snapshots
commit. Mail coalesces prune requests after commits and full-log rejections;
it also prunes on startup to finish work interrupted after a snapshot commit.
A stalled draft with uncovered events can hold back pruning for every mailbox.
Inspect `mail:draft-document-log` and `mail:draft-document-log-policy` errors
and repair that draft's persistence or recovery before retrying. Never purge
or delete the log manually to free space. Reconnecting editors with older
cursors receive the covering SQL snapshot before newer events.

Pruning also removes historical operation and structural Undo receipts.
An unavailable receipt requires recovery or a fresh action; Mail never
recompiles an old revision request over missing history.

Shared revision saves use their authenticated original document state. A retry
of the same actor's content against that same base reuses the retained log
receipt, including after a database rollback. Missing operation history or an
evicted base preserves the submission for recovery instead of guessing a merge.
Historical revision bases are bounded to 12,000,000 raw state bytes per draft,
plus its current and current frozen bases. This uses the same two-envelope
budget as pending browser input; immutable send boundaries remain separate.
Prepared provider exports superseded before any possible remote effect are
coalesced. Exports that may already have reached the provider remain available
for reconciliation.

A recovery request identifies an immutable whole device state. Repeating it
returns the same result; a different state may create a separate recovery
draft without overwriting an already edited copy. If the visible content is
unchanged, Mail stores an exact source receipt before acknowledging local
cleanup. Discarded shared drafts also allow authorized recovery of their
current generation without a send marker.

## Configure a sender

A profile has an immutable lowercase key, a display name, a sender address,
and SMTP connection settings. Keys may contain lowercase letters, digits,
and hyphens; they begin with a letter or digit and contain at most 63 characters.
A null sender name uses the registered application name. Mail sent as app `core`
(notifications, magic links, password resets, and notification batches) and
profile test sends use the installation's `app.name`.
Profile and sender names are limited to 120 characters, sender addresses and
SMTP usernames to 320, SMTP hosts to 253, and SMTP passwords to 16384.

SMTP and bounce IMAP allow only public targets by default; the operator can
allow internal hosts with the `outgoing_mail.allowed_targets` admin setting
(exact host names, IPs or CIDRs; an explicit value replaces the empty default).
Invalid entries including `/0` are rejected on write; changes apply to new SMTP/IMAP connections. A blocked SMTP attempt
records `smtp_failed` and retries until its deadline; test sends report the same
operator-facing reason. Bounce collection records `target_blocked`.

Save a configuration file such as `sender.json`:

```json
{
  "name": "Notifications",
  "fromAddress": "noreply@example.org",
  "fromName": null,
  "smtpHost": "smtp.example.org",
  "smtpPort": 587,
  "smtpSecure": false,
  "smtpUser": "smtp-user",
  "smtpPassword": "replace-with-your-password",
  "pacePerMinute": 60,
  "dailyRecipientLimit": null,
  "maxAttachmentBytes": 15728640
}
```

Protect files containing credentials and keep them out of Git. Submit them
through `--config-file` or `--stdin`. Inline `--config` rejects any
`smtpPassword` or `imap.password` property, including `null`, to keep secrets out of command
arguments and shell history.

```bash
cld admin outgoing-mail profiles put noreply --config-file sender.json
cld admin outgoing-mail profiles put noreply --stdin < sender.json
cld admin outgoing-mail profiles list --json
cld admin outgoing-mail profiles get noreply --json
cld admin outgoing-mail profiles test noreply --to operator@example.org
```

A successful test returns `{ "ok": true }`. SMTP rejection returns
`smtp_failed` and the SMTP message with credentials redacted. It proves SMTP
acceptance; check the recipient inbox to verify final delivery.

For a replacement, include the current `revision` from `profiles get` and all
configuration fields. A stale revision returns `revision_conflict`; creating
an existing key without a revision returns `profile_exists`. Password omission
keeps the stored password, `null` clears it, and a string replaces it.
If a password is stored and you change the SMTP host, supply the password again
or clear it with `null`; surrounding spaces and changes in letter case do not
count as a host change.
The API and CLI return only `hasPassword`, never the password.

`--config` can submit a replacement that contains no password:

```bash
cld admin outgoing-mail profiles put noreply --config '{"name":"Notifications","fromAddress":"noreply@example.org","fromName":null,"smtpHost":"smtp.example.org","smtpPort":587,"smtpSecure":false,"smtpUser":"smtp-user","pacePerMinute":60,"dailyRecipientLimit":null,"maxAttachmentBytes":15728640,"revision":1}'
```

`smtpSecure: true` means implicit TLS, commonly on port 465. With `false`,
STARTTLS is used when the server offers it. The setting is explicit and is not
inferred from the port for profiles you create. Authentication is omitted when
`smtpUser` is null or empty.

Pacing must be 1–6000 per minute. The rolling daily recipient limit
must be at least 1 or null for unlimited. Attachment limits must be 1–26214400
bytes; the default is 15728640 bytes (15 MiB). Both mail APIs enforce recipient quota and the total attachment byte limit.
Immediate sending does not use the bulk pacing setting.

## Collect delivery reports

In **Administration → Outgoing mail**, edit a profile and fill in the
**Bounces** section with the IMAP mailbox that receives its delivery reports.
Leave the host empty to turn collection off. With **Implicit TLS** off, Cloud
requires STARTTLS. The profile list shows when the mailbox was last checked or
why the latest check failed, on phones as well as on wide screens.

From the CLI, add an optional `imap` object to the profile configuration
through `profiles put`. For example, include this block in `sender.json`:

```json
{
  "imap": {
    "host": "imap.example.org",
    "port": 993,
    "secure": true,
    "user": "noreply@example.org",
    "password": "replace-with-your-password",
    "folder": "INBOX"
  }
}
```

Supply every connection field, including `folder`; use `"INBOX"` for the inbox.
Hosts follow the SMTP hostname constraints, ports must be 1–65535, usernames
1–320 characters, and folders 1–200 characters without control characters.
User and folder values are trimmed; whitespace-only values are rejected.
`secure: true` uses implicit TLS; `false` requires STARTTLS before authentication.
Hosts may be DNS names or IP addresses; the server certificate must cover the
configured host.
The IMAP password follows the SMTP rules: omission keeps it, `null` clears it,
and changing the host requires entering it again or clearing it. Submit
passwords only through `--config-file` or `--stdin`. Responses expose
`imap.hasPassword`, never the password.

Prefer a dedicated bounce mailbox. SMTP uses the profile's `fromAddress` as
the envelope sender, so delivery reports return to that address; route them
into the configured folder. Core needs outbound access to this IMAP server;
other applications need no IMAP egress for platform bounce collection.

Core polls enabled profiles every five minutes, one after another, within a
four-minute processing budget, with at most another 30 seconds to record an
interrupted check. Profiles left over wait for the next tick. Each profile
processes at most 200 messages, oldest UID first. The first run and a change of
mailbox UIDVALIDITY restart from the last seven days; subsequent runs read UIDs
strictly above the stored cursor. Changing the IMAP host, port, user, or folder
resets that cursor and the check status. Servers without ESEARCH are searched
in bounded UID windows; empty windows advance the cursor so later polls continue.
An interrupted or failed run keeps progress through the last fully processed UID.
Setting `imap` to `null` or omitting it on replacement turns collection off and clears its cursor and check status.

Polling opens the folder read-only and fetches parts without marking mail as
read. It never moves, deletes, or expunges messages. Only standard RFC 3464
`multipart/report; report-type=delivery-status` messages with the
stored Cloud Message-ID are processed. Matching is case-insensitive and uses
the Message-ID fixed at acceptance, so later sender-domain changes do not matter.
Core fetches only the delivery status and original headers, each limited to 64 KiB; oversized parts
are skipped, and returned original bodies and attachments are never downloaded.
`Action: failed` adds recipients and reasons to the send log and changes `sent`
to `bounced` only when Final-Recipient, or otherwise Original-Recipient, matches
one of the message's recipients case-insensitively. Failures keep the stored
recipient spelling; unrelated recipients are ignored. Repeated reports do not
duplicate the same recipient and reason; a record holds at most 100 failures. Delayed and non-standard bounces are
ignored. No bounce does not prove delivery.

If reading a message fails, Core retries it once on a new connection. A second
read failure skips that UID, logs a warning with the profile key and UID, and
continues on another connection. Reconnection failures or a changed UIDVALIDITY
stop the check; database failures are never skipped.

`profiles list` and `profiles get` show the IMAP host and folder plus the latest
check time, error, or `off`. JSON exposes `imap` and `bounces: { checkedAt,
error }`; both are null when disabled. A new mailbox is `pending` until its
first check. Errors are stable codes, cleared by a successful check:

| Code | What to check |
| --- | --- |
| `open_failed` | Credentials, folder, TLS certificate, required STARTTLS, Core's IMAP egress, or a UIDVALIDITY change during reconnection |
| `target_blocked` | The IMAP host resolves to an internal network address that `outgoing_mail.allowed_targets` does not allow; add the host, address or range, then open a new connection |
| `search_failed` | IMAP server availability and UID search support |
| `apply_failed` | Database availability while recording a report |
| `save_failed` | Database availability while saving progress and check status |
| `interrupted` | Core shutdown or the four-minute budget; collection resumes from saved progress on the next tick |

After resolving an error, wait for the next poll. If the database cannot save
check status, inspect Core's logs; the displayed status may still be older.

## Choose the default profile

The first profile becomes default automatically. There is exactly one default
while profiles exist. Notifications, sign-in emails, and password-reset emails
use the default profile. Changing it affects subsequent sends.

```bash
cld admin outgoing-mail profiles set-default noreply --yes
cld admin outgoing-mail profiles delete old-sender --yes
```

Deleting the default returns `profile_is_default`. Choose another default
first. Deleting another profile also removes its selected application grants.
Queued mail of a deleted profile is cancelled with `profile_removed`: bulk
rows by the next 30-second recovery scan, immediate rows before their next attempt.

## Control application access

The application list shows whether each registered application declares
`mail:send`, along with stored policies for applications that are offline. In
**Administration → Outgoing mail → Apps**, open an application and answer
**Which senders may this app use?** with **Default profile**, **Selected
profiles** or **No sending**. The answer also applies to mail that still waits:
Cloud checks it again before each attempt.

```bash
cld admin outgoing-mail apps list --json
cld admin outgoing-mail apps set inventory --default --yes
cld admin outgoing-mail apps set inventory --profiles noreply,alerts --yes
cld admin outgoing-mail apps set inventory --none --yes
```

- `--default` removes the stored policy and follows the current default sender.
- `--profiles` selects explicit sender keys. Unknown keys are rejected.
- `--none` stores an empty selected set, blocking the application from sending.

Choose exactly one of these modes. Applications still need to declare
`platformPermissions: ["mail:send"]`; a stored grant does not replace that
declaration. Core's notification, sign-in, and password-reset emails always use
the default profile, and Core's access cannot be changed.

### Let an app read other apps' mail

Every application can read the send log of its own mail. An application that
declares `platformPermissions: ["mail:read"]` can also read the mail of the
applications you choose, for example a back-office application with an
"Emails" page across the invoice, customer, and HR applications. Nothing is
shared until you choose.

In **Administration → Outgoing mail → Apps**, the **Send log** column shows
whose mail each application reads and whether it requests `mail:read`; on
narrow screens the same line appears under the application name when it
reads more than its own mail. Open the application's **⋯** menu and choose
**Change send log access** to choose **No access**, **Metadata** or **Content**
for each source application. Content includes metadata. The CLI shows and
changes the same setting:

```bash
cld admin outgoing-mail apps list --json
cld admin outgoing-mail apps set-log-access backoffice --apps invoices,customers,hr --content-apps invoices --yes
cld admin outgoing-mail apps set-log-access backoffice --own-only --yes
```

`apps list` shows `reads` (whether the application declares `mail:read`) and
`logApps` (the applications it may read besides its own), with the content
subset in `logContentApps`. The text table labels each source with its level.
Choose exactly one of
`--apps` with comma-separated application IDs or `--own-only`, which removes
every grant. The selection replaces the previous one, takes effect on the
application's next call, and writes `outgoing_mail.app_log_access.update` to
the audit log. The administrator API is
`PUT /api/admin/core/outgoing-mail/apps/:appId/log-access` with
`{ "apps": ["invoices", "customers"], "contentApps": ["invoices"] }`.
`contentApps` is optional, unique and a subset of `apps` (at most 100 sources
in total). In the CLI, `--content-apps` requires `--apps` and cannot be used
with `--own-only`. Omitting it replaces every selected source with metadata
access, including sources previously granted content. Old clients therefore
can downgrade content grants but never elevate them. `--own-only` removes both
levels. A rejected replacement leaves the previous policy intact.

Grants are kept when the application stops declaring `mail:read`, but they
have no effect until it declares it again. Core's mail cannot be granted, and
Core cannot be a reader. With metadata access, an application sees recipients,
subject,
status, delivery errors and failed recipients, the person or service account
that sent the mail, the sender profile, the record reference and batch, and
attachment names and sizes. Content access additionally allows individual
plain-text reads and attachment names through `mail.content`, for all existing
and future mail within retention. It grants no HTML, headers, attachment files,
or bulk body export. Each successful body or purge-marker read commits an
`outgoing_mail.message.read` event with the source, reading app and current
acting user or service account; it contains no body or attachment names.
The read fails without content if its audit cannot commit. Revocation or
downgrade blocks subsequent reads; an already admitted read commits before the
policy change. Delivered text cannot be recalled. The service's shared five-second
budget for database work covers policy and message locks, body lookup and audit; pool
acquisition, transaction start and commit are outside that budget. A timeout
rolls back before returning `mail_unavailable`. Retention may skip a row while
its read is locked and process it in a later batch.

In these read events, `metadata.appId` identifies the source and `readingAppId`
the reader. Their `appIdSha256` and `readingAppIdSha256` values fingerprint the
complete, exact IDs when audit strings are truncated; compare them with a known
ID's SHA-256, since a hash cannot recover a deleted ID. Grant updates record the
before and after levels for all 100 supported sources. Technical actors use
`metadata.serviceAccountId` and the existing service-account audit filter;
a delegated user is recorded separately.

The reading application cannot cancel or change another application's mail.
Its author decides which users see that information: ask how the page is
protected before you grant access.

Grants follow application IDs, like sender access. When you remove an
application for good, clear its own selection (`--own-only`) and remove it
from the other applications' selections. Otherwise an application registered
later under the same ID inherits both. The dialog marks applications that are
no longer registered.

### Move an application's SMTP account

Coordinate this switch with the application author. They replace their SMTP
transport with the [application mail API](/en/docs/platform/outgoing-mail#move-from-an-application-owned-smtp-account)
and declare `platformPermissions: ["mail:send"]`.

1. Create a dedicated sender profile using the app's former SMTP credentials.
   Follow [Configure a sender](#configure-a-sender) for the complete JSON shape
   and protect the configuration file containing the password.
2. Test the profile and check the recipient inbox. Assign it to the application.

   ```bash
   cld admin outgoing-mail profiles put inventory --config-file inventory-sender.json
   cld admin outgoing-mail profiles test inventory --to operator@example.org
   cld admin outgoing-mail apps set inventory --profiles inventory --yes
   ```

3. Have the updated app pass `profile: "inventory"` explicitly unless that
   profile is also the installation default. Verify an application send in
   **Administration → Outgoing mail**, under **Send log**. Then remove the old
   SMTP secret and settings from the application's deployment.

## Inspect the send log

The **Send log** section in **Administration → Outgoing mail** lists app mail
newest first. Filter it by app, status, or recipient; the filters stay in the
page URL. Select an entry to see its recipients, status, attempts, SMTP answer,
rejected recipients, and attachment metadata. **Show content** loads the text
and HTML and writes an audit entry. It is missing for
[mail that gives access to an account](#mail-that-gives-access-to-an-account).
**Cancel mail** stops a queued entry. An
entry sent with `mail.enqueue` also shows its batch ID and **Cancel batch**.
The action stops the batch's still-queued mail whatever the state of the opened
entry. The CLI and admin API offer the same reads:

```bash
cld admin outgoing-mail log list --app inventory --status queued,failed --limit 20 --json
cld admin outgoing-mail log list --profile alerts --since 2026-10-01T00:00:00Z --ref order:42 --recipient @example.org --json
cld admin outgoing-mail log show <id> --json
cld admin outgoing-mail log show <id> --content --json
cld admin outgoing-mail log cancel <id> --yes
cld admin outgoing-mail log cancel --batch <batchId> --yes
```

`list` accepts `--app`, `--profile`, comma-separated `--status`, ISO `--since`,
`--ref scope[:id]`, recipient substring `--recipient`, `--cursor`, and `--limit`
(1–100). Continue with the returned `nextCursor`. Metadata includes recipient
addresses, subject, who sent the message, attachment names, sizes and checksums,
attempt count, delivery errors, and the SMTP response line. Metadata reads
never return text, HTML, or custom headers. Treat send-log access as sensitive.

`show --content` calls a separate audited endpoint and returns text, HTML, and
headers, or a marker that content was purged. For mail that gives access to an
account, the answer has `carriesAccess: true` and no content. Every such read writes
`outgoing_mail.message.read`. `cancel --yes` changes only `queued` mail to
`cancelled`, with `cancelled_by_admin`, deletes attachment objects, and writes
`outgoing_mail.message.cancel`. Other states return HTTP 409,
`message_not_queued`; unknown IDs return `message_unknown` (404).

`log cancel` takes exactly one message ID or `--batch <batchId>`, with `--yes`. A batch cancellation changes all
still-queued members to `cancelled`, deletes their stored attachments, publishes
their settled status, and writes one `outgoing_mail.batch.cancel` audit entry
with application IDs and the cancelled count. Sent rows stay sent; rows already
`sending` finish normally. The response is `{ batchId, cancelled }`, including
zero when no queued rows remain. Unknown batches return `batch_unknown` (404).

The administrator-only routes use `Cache-Control: no-store`:

| Route under `/api/admin/core/outgoing-mail` | Result |
| --- | --- |
| `GET /messages` | Filtered metadata page; query parameters mirror the CLI flags |
| `GET /messages/:id` | One metadata record |
| `GET /messages/:id/content` | Audited content read or purge marker |
| `POST /messages/:id/cancel` | Cancel queued mail and audit the cancellation |
| `POST /batches/:batchId/cancel` | Cancel queued batch members and audit once |

### Mail that gives access to an account

Some of Cloud's own mail lets its reader into an account:

- email sign-in links and codes, also those an administrator sends;
- password resets;
- the welcome mail with the temporary password of a new FreeIPA account.

Cloud keeps the content of this mail only to send it. No page, API route, or
command shows it, whatever the role or scope, also while the mail is queued or
after an attempt failed. Cloud removes text, HTML, and custom headers as soon as
the mail is sent, fails for good, or is cancelled. A later bounce report changes
only the status. The send log then says that the content was removed because the
mail gave access to an account.

The entry stays until record retention: recipient, subject, times, status, and
attempts. Of the mail server's answers and of bounce reasons, the entry keeps
only the status codes, such as `554 5.7.1`, because a server can repeat a link
from the mail. To see a server's full answer, use **Send test email** on the
sender profile. To find a mail on the mail server, search for the record ID: it
is the part of the `Message-ID` before the `@`.

If somebody did not receive such a mail, let them request a new one. An
administrator cannot look up the code or the link.

Mail from applications is not part of this. Its text follows content retention.

## Change the text of an email

**Administration → Outgoing mail → Email templates** holds the text of the
sign-in, welcome, password, expiry, and account request emails. Each template
knows a few variables, such as `{{ TOKEN }}`. The editor suggests them.

Cloud saves a template only when it can fill it. If you write a variable that
the email does not know, the field names it and lists the allowed ones. What you
typed stays in the form. The API and `cld admin settings set` refuse the same
templates with the same message.

A template stored by an earlier version can still contain such a mistake. Cloud
then sends the text it ships with, so the email still goes out, and writes a
warning with the name of the setting to the log. The page shows at this template
what is wrong. Cloud does not change the stored template: correct it, or reset it
to the default.

The links and the sentence at the end of an email are in the language of its
subject.

## Set retention

Open **Administration → Outgoing mail**, then choose **Retention** in the
**Send log** section to read and change both retention periods.

| Setting | Default | Constraint |
| --- | --- | --- |
| `outgoing_mail.content_retention_days` | 90 days | Whole days from 1 to 36500 |
| `outgoing_mail.record_retention_days` | 365 days | Whole days from 1 to 36500, at least content retention |

The CLI offers the same settings:

```sh
cld admin outgoing-mail retention show --json
cld admin outgoing-mail retention set --content-days 90 --record-days 365 --yes
```

Both day flags are required for `set`. Administrators can also use
`GET /api/admin/core/outgoing-mail/retention` and
`PUT /api/admin/core/outgoing-mail/retention` with JSON
`{ "contentDays": 90, "recordDays": 365 }`. Updates through this API require
whole days from 1 to 36500 and record retention at least as long as content
retention; they save supplied values together and audit the old and new values as
`outgoing_mail.retention.update`. API updates may omit an unchanged period.
Reads include `unreadable` by setting name. An unreadable period stays untouched
until you select its **Replace stored value** checkbox in the dialog. Failed
saves keep your draft open. API replacement requires that setting's name in
`replaceUnreadable`; CLI replacement uses `--replace-unreadable-content` or
`--replace-unreadable-records` with the day flags. Ordinary writes over an
unreadable period return HTTP 409 `setting_unreadable`. The dialog refreshes
unreadable metadata after that response while keeping entered periods and
replacement selections. The API serializes retention updates and reads,
validates, and writes the effective pair in one transaction; concurrent partial
updates cannot commit a pair where records expire before content.

Core runs daily retention in batches of at most 1000 rows,
stopping after five minutes. Content retention removes text, HTML, and custom
headers and records the purge time. Mail that gives access to an account loses
its content earlier, when it is sent or given up. Record retention deletes the entire row;
subject, recipients, actor, and attachment metadata remain until then. An
idempotency key is reusable after its row is deleted. If values set through
generic settings make record retention shorter than content retention, the row
is deleted at record age, including any content that has not yet been purged.

## Plan delivery capacity and recovery

Application mail is committed to Postgres before a Sync job wakes Core. Core
runs up to eight immediate SMTP attempts concurrently per worker. SMTP egress
for application mail and notification email comes from Core only. Notifications
and notification batches appear in the send log as app `core`; the direct-SMTP
notification path has been removed.

Notification batches use the default profile's bulk lane and pace. They respect
that profile's daily recipient limit for app `core` and continue as the rolling
24-hour window frees capacity. Core's magic links, password resets, and other
notification email share that limit: leave headroom or keep the default profile
unlimited. Tune that profile's `pacePerMinute` to the provider's limit.
Individual notifications use the immediate lane, retain their HTML frame, and
stay pending during temporary SMTP failures without spending notification attempts.

`mail.enqueue` uses the bulk lane. `pacePerMinute` (`pace_per_minute` in
Postgres) spaces bulk attempts for one profile across all applications and Core
replicas. The atomic profile slot gate prevents two drainers from reserving the
same slot; message claims also lock and skip rows already claimed elsewhere.
Core runs four profile drainers per worker. Sync coalesces queued or running
jobs by `profile:<id>`; PostgreSQL still protects slots and rows if a stale run
is redelivered. A run stops claiming new rows after 60 seconds and lets its
current SMTP attempt finish within its own 60-second timeout; shutdown can
abort that attempt. Core heartbeats the Sync job after each attempt. A closed
gate returns a continuation delayed until the next slot or due retry, capped
at the 30-second recovery interval so fresh mail does not join a long backoff.
Due retries and fresh mail go out in due-time order.
Reserving an idle slot consumes that slot; the next attempt may wait one
pacing interval.

The queue limit for a profile is `pacePerMinute × 1440` queued bulk messages.
An enqueue that would exceed it is rejected whole with `backlog_full` (409).
This is nominal admission capacity, not a delivery promise. One drainer sends
a profile's bulk mail one message at a time and opens a new SMTP connection
per message. Connection setup and SMTP round trips bound real throughput;
a pace above that does not speed delivery. Mail that cannot be sent before
its 24-hour deadline fails. Choose a pace the provider and this sequential
sender can sustain. Batch uploads run sequentially within one shared
60-second upload budget.

Reserve JetStream storage for the Core-owned object store
`cloud-outgoing-mail-attachments`: **2 GiB** on every node that holds one of
its replicas, 25 MiB maximum per object, and 48-hour object expiry. Bulk mail
keeps its attachment objects until its attempt, so large paced batches with
attachments can fill the shared store for hours. While it is full, every
application's sends and enqueues with attachments fail with
`attachment_storage_full`. The store limit is fixed, so send links instead of
large attachments in bulk mail.

The settled topic `cloud-outgoing-mail-settled` retains message-ID wakeups for
five minutes with a 2 MiB stream limit; with its dead-letter stream it reserves
4 MiB. The jobs `cloud-outgoing-mail-send` and `cloud-outgoing-mail-drain` use
Sync's default bounded job retention, 66 MiB each. Together, outgoing mail adds
about 2.1 GiB to Core's reservation per replica; see
[Reserve JetStream storage](/en/docs/operations/deployment-requirements#reserve-jetstream-storage).
Losing a wakeup does not remove the durable mail row.

Every 30 seconds, Core recovers attempts stuck in `sending` for more than five
minutes in both lanes and resubmits due immediate rows and bulk profile drains.
Recovery cancels queued bulk mail of removed profiles with `profile_removed`
and fails expired queued bulk mail with its last answer, without using a pacing
slot. Immediate mail of removed profiles is cancelled before its next attempt.
Temporary SMTP failures retry after one minute, doubling to at most one hour
until the 24-hour deadline. Revoked access cancels accepted mail before its
next attempt. Dropping the `mail:send` declaration cancels accepted mail of a
registered app before its next attempt with `profile_not_allowed`, in both lanes.
Temporary absence from the registry does not cancel mail.
Terminal mail releases attachment objects. Failed cleanup is retried by
recovery; object expiry bounds orphan lifetime.

Delivery is at least once. A crash between SMTP acceptance and the log update
can produce duplicate delivery with the same Message-ID. A `sent` status
records SMTP acceptance, including individual recipient rejections in
`failures`; it does not prove inbox delivery. Optional IMAP collection can later
mark the record `bounced` when a standard delivery report identifies failed
recipients.

## Upgrade and rollback

The version that removes the content of
[mail that gives access to an account](#mail-that-gives-access-to-an-account)
also removes the text, HTML, and headers of such mail that is already in the
send log. Core does this once, during setup, for exactly the kinds of mail
listed there. It first logs from `core:outgoing-mail` how many entries it found,
then removes the text, HTML, and headers of finished mail. Queued mail is still
sent and loses its content afterwards. The entries stay. The removal cannot be
undone by a rollback. Backups made before the upgrade still hold the content
until they expire.

Upgrade Core before the other applications. Mail that an application of an
earlier version sends during and after the upgrade is covered too. Until the
last Core process of the earlier version has stopped, that process can still
show the content of a queued mail. After a rollback, the content is still
removed when the mail is sent or given up, but an earlier version of Core shows
the content of queued mail again.

For application content grants, upgrade Core first: its repeatable migration
adds `app_log_access.level`, defaulting every existing grant and old INSERT to
`metadata`. Then upgrade application libraries and administration clients.
Older servers reject the new `contentApps` request key; new clients must not
silently retry without that selection. A code rollback leaves the additive
column and stored content grants intact. New application libraries still honor
those grants even with older Core code. To disable reads, explicitly downgrade
to metadata or remove grants before rolling back; the rollback itself is not a
revocation. Old replacement writes downgrade selected sources to metadata.

Core adds the send log access table during setup and then builds two search
indexes on recipients and subjects in the background. Core starts and sends
mail while they build; on a large send log the build takes about a minute per
million records on a single core. Until it finishes, searches with `q` or
`recipient` run without the indexes and can stop after five seconds with
`bad_input`. One Core replica builds at a time, coordinated through a NATS
lease and without session-level locks, so the build also works behind a
transaction pooler. A build that fails or is interrupted is logged as a warning
from `core:outgoing-mail` and repeated on the next start of Core. The indexes
use the PostgreSQL extension `pg_trgm`, which Core already requires for the
Assistant; Mail and Pulse use it too. No application can read another
application's mail until you grant it. Rolling back leaves the table and
indexes in place; older versions ignore them.

Core adds nullable IMAP configuration and cursor columns automatically during
setup. Existing profiles keep bounce collection off. Enable it explicitly with
`profiles put` and allow IMAP egress from Core only when needed. Rolling back
stops collection; keep the additive columns and previously collected records.

This upgrade activates the bulk lane and adds an index on message `batch_id`
and two partial indexes for queued bulk mail: `outgoing_mail_messages_bulk_due`
for profile due-time order and `outgoing_mail_messages_bulk_deadline` for expiry.
Existing profile pacing settings now control `mail.enqueue` delivery. Core
must run this version to process bulk rows. Before rolling back to a version
without the drainer, stop accepting new bulk mail and finish or cancel its
queued batches; older Core workers cannot deliver that lane. No new
configuration variables are required.

Since 0.34.0, outgoing mail adds about 2.1 GiB to Core's JetStream reservation
on every NATS node that holds its replicas. Before you upgrade from an older
release, make sure `max_file_store` on every node fits Core's new total; see
[Reserve JetStream storage](/en/docs/operations/deployment-requirements#reserve-jetstream-storage).
Otherwise NATS refuses the new streams with
`insufficient storage resources available`, and Core does not start.

On upgrade, Core imports the stored `mail.noreply.*` settings when there are
no profiles and the prior SMTP host is non-empty. The imported profile is
`noreply`, named **No-reply**, and becomes default. Its missing or invalid port
defaults to 587; port 465 selects implicit TLS. Undecryptable settings are treated
as missing and logged by key only. A missing, unreadable, or invalid host leaves
the installation unconfigured. The password ciphertext is preserved only when
it decrypts to a string in the same `APP_SECRET` encryption format; otherwise
the imported profile has no password. Repeating the migration does not
change existing profiles. An unconfigured installation remains empty.

The prior SMTP definitions, the **Mail** settings tab, and its test route are removed;
old links to that tab open **Administration → Outgoing mail**. Email templates stay
under **Email templates**. The stored
settings rows are retained and protected from legacy cleanup for one release
to permit rollback. Changes made to profiles after upgrading are invisible to
an older version, which still reads the prior settings. Check those stored
values before rolling back.

## Security and audit

Every administration route requires the admin role. Profile writes, deletion,
default changes, test sends, and application policy changes produce
`outgoing_mail.*` audit events without SMTP secrets. Profile and access
mutations commit together with their audit entries. Each application send
call also writes `outgoing_mail.send` with application, actor, profile,
recipient count, and record ID; it omits subject, body, addresses, and
attachment content. The entry for an accepted message commits together with
the message. Each enqueue call writes one `outgoing_mail.send` entry for the
batch with profiles, actors, message count and IDs; acceptance and its audit
commit together. Denied calls also audit once without content. Batch
cancellations use `outgoing_mail.batch.cancel`.

The send log and the audit log store the IDs of whoever sent a message, never a
name. **Sent on behalf of** shows them as every
[history of Cloud](/en/docs/identity/service-accounts#show-who-acted-in-a-history) does,
such as "Anna via Backup script". A deleted service account keeps its name there.

Passwords are encrypted at rest using `APP_SECRET`, never returned by the API,
CLI, or `mail.profiles()`. SMTP credentials are decrypted only on the platform
email send path; IMAP credentials only in Core's bounce poller.
Keep the same `APP_SECRET` across applications and upgrades.
Application grants are platform policy, not isolation: applications share the
database and `APP_SECRET`, so only install application code you trust.

## Shared SMTP capacity

Immediate delivery, bulk delivery, and profile test sends share eight SMTP
places across all replicas of the installation. Worker concurrency still
bounds each process. Admission makes one attempt within the existing
60-second attempt deadline; a full budget or unavailable Valkey leaves queued
mail retryable with a visible busy message. Profile test sends return HTTP 503.
The transport closes before its place is released. See
[Scaling and shutdown](/en/docs/operations/scaling-and-shutdown) for slot expiry
and rollout behavior.
