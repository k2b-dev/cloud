---
title: Mail connectors
navTitle: Mail connectors
section: Operations
order: 1163
description: Check whether a mailbox server offers JMAP and which protocols Mail uses.
tags: [mail, operations, protocols]
updated: 2026-12-03
---

# Mail connectors

Mail uses IMAP for mailboxes and SMTP for sending. No mailbox uses JMAP yet.
Mail can internally apply each batch of JMAP account changes in one transaction
and load a JMAP account's session for a sync run. Only tests call these paths.

A JMAP account syncs in a background job, one bounded pass per turn under the
same mailbox lease as IMAP work. A quiet account costs no sync run: Mail confirms
it with one database statement and moves the last sync time at most once a
minute. When the server limits requests (HTTP 429), every JMAP request of the
account, body downloads included, waits as long as the server asks, up to
15 minutes. A refused login (401) asks for a new login, and a refused account
(403) asks for a new connection; neither repeats until the connection is checked
again. Only tests queue this job. Without a queued account job, its worker
makes no database queries or provider requests; startup still provisions its
NATS consumer. The IMAP folder scheduler excludes JMAP folders.

An unknown folder gets one account delta first, even during a repair or its
pause, so a newly created folder can arrive normally. A repeated report during
that window fails visibly with `JMAP_FOLDERS_UNRESOLVED` and degrades the
account. A missing Valkey counter permits one delta; an unreadable counter
counts as a repetition. The durable checkpoint prevents another full repair.

After each full repair, the pause doubles from 15 minutes to 30, 60, 120 and
then 240 minutes. A committed folder delta resets that backoff. The pause starts
again when a long repair completes. IMAP folder requests, including mailbox
refresh and reconciliation, exclude JMAP folders. A rate-limited quiet probe
leaves no failed sync run. Repair history uses internal checkpoint version 4;
older test checkpoints are unsupported. No production mailbox uses it yet.

Each provider connection has an empty `jmap_origin` column for the JMAP server
an operator approves later. Mail sends credentials only to that origin and
never derives it from detection. No command sets it yet. The column is added
when Mail starts; this is a short metadata change without a table rewrite.

Mail can also compare a whole JMAP account with its server in a complete scan.
The scan reads the account page by page, brings folders, flags, and folder
memberships up to date, and then removes messages from local folders when the
server no longer has them. Messages that a scan finds never start incoming-mail
automations. When the server rejects the stored mail state, the scan starts from
the server's current state, so messages that arrived in between do not start
automations either, as after an IMAP UIDVALIDITY change. Only tests call this
path.

Adding or changing a provider connection and refreshing its limits checks the
IMAP hostname for JMAP over HTTPS on port 443, **without credentials**.
Background rediscovery never checks. Connection changes do not wait for detection;
limit refresh waits up to five seconds.

A background rediscovery ends without retry when its provider binding was
deleted or is no longer active or degraded; a rediscovery that a person starts
still reports the error. Earlier versions retried such a job into the
dead-letter queue, and the dead letter kept Mail unhealthy. Delete a
`mail:rediscover-binding` dead letter whose binding no longer exists on
**Sync**; do not replay it.

Cloud super administrators can run `cld mail admin operations`:

- **JMAP possible** (`true`): the server indicates JMAP support.
- **JMAP not detected** (`false`): the server responded without indicating support.
- **JMAP unknown** (`null`): no result is available.

The JSON field is `jmap`. Failed or unfinished checks preserve the previous
result for the same IMAP host. A changed host cannot inherit that result.

`cld --json mail operator status` counts active bindings with positive hints
in `connectors.capabilities.jmap`. These hints do not verify account access
or change the mailbox's protocol.
