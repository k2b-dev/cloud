---
title: Mail collaborative drafts
navTitle: Collaborative drafts
section: Operations
order: 1200
description: Durability, lazy projections and operating limits for shared Mail drafts.
tags: [mail, collaboration, upgrade, scaling]
updated: 2027-01-01
---

# Mail collaborative drafts

Starting with Cloud 0.77, shared editing is the default for every new Mail
mailbox. Mail uses the platform [shared text room](../data/shared-text-documents.md)
so people with write access can edit a draft together. Existing mailboxes switch
to shared once after the draft log is ready.

Each process shares one room and one live Yjs base for each locally edited
draft. An edit travels from the browser through Mail and NATS to editors on
all nodes. Mail acknowledges it after the JetStream publish acknowledgement.
The log establishes durability even while a SQL snapshot is pending. Mail
considers the draft saved only when retained server updates cover the visible
input. A transport echo, an unrelated peer update or offline device storage
cannot provide that receipt. The composer saves silently during normal typing.
It still reports offline storage, connection problems and failures.

Edits, peer delivery and cursor updates execute no SQL. Each successful edit
checks lifecycle authority twice in JetStream: before validation and after
publication. Sender acknowledgement waits for the second check too.

Mail checks identity, mailbox access, assignment, draft editability and the
writing lease at join. Committed access and lifecycle events revoke affected
sockets on every node. There is no periodic access query. Deploy the matching
Core identity-event support and browser assets with Mail. Existing tabs that
cannot resume retain their local input and request reopening.

## Input while a draft opens

Text, subject and recipients take input from the moment their caret appears. The
draft's lock or live document may still be loading. Buttons such as Send wait
until the draft is open.

In shared mode the browser joins that input with the document it receives, so
changes from other people and the typed text both stay. At the same position the
typed text follows theirs. If the join exceeds the work limit below, the composer
keeps the input as a proposal. In lock mode the input stays in the composer
until the lock is granted, and Mail then saves it.

If the draft cannot open, the text stays on the screen and Mail reports the
failure. Retrying the save opens the draft again. If another person holds the
lock, the composer says who and becomes read-only. Text typed before that answer
stays visible, but Mail does not save it until the person takes over.
Closing the composer early still finishes the opening and saves the input. If
that fails, Mail says so.

## External body edits

Applying a signature or template preserves unchanged shared text and concurrent
peer edits. Device pauses no longer consume an editing deadline. Typing continues
through the shared editor without this diff search.

Mail bounds complex external edits by work: after trimming identical edges,
search considers at most 400 inserted/deleted code points and at most the longer
remaining text length plus 80,000 character comparisons. Pure insertions or
deletions need no search. Both inputs retain the 2 Mi UTF-16 schema bound.
If the search is exhausted, no body or header changes: the composer keeps the
proposal for copying, restoring or discarding. Copy the proposal before discarding
it, then make the desired changes by hand in the current draft. Restoring retries
the same proposal; waiting does not increase its work budget. Mail never falls
back to replacing a broad shared span.

To repeat the end-to-end CPU/wall measurements and the browser search profile:

```sh
bun apps/cloud/services/mail/scripts/measure-draft-body-diff.ts
bun apps/cloud/services/mail/scripts/measure-draft-body-diff.ts --search-profile
```

The search budget targets 100 ms for adversarial 8 Ki middles on a simulated slow
phone: Chromium 158 with CDP CPU throttling at 6x. Five warmed samples of unmatched
and repeated text gave these worst medians and maxima (milliseconds):

| Step limit | Median | Maximum |
| --- | --- | --- |
| 128 | 8.3 | 10.8 |
| 256 | 32.3 | 34.5 |
| 400 | 77.1 | 81.2 |
| 512 | 128.8 | 169.9 |
| 1,024 | 475.8 | 481.7 |

400 is the largest measured candidate below the search target and accepts a
complete 200-character replacement. That replacement took 39.1 ms median;
80 scattered character corrections took 13.5 ms. Initial code-point tokenization
is outside these search measurements; jsdiff's internal array copies and result
pieces are included. Increase the work budget only with new profile measurements.

Five warmed Bun 1.4.4 samples with the 400-step budget produced these end-to-end
medians (milliseconds):

| Text size | Signature, wall / CPU | Disjoint small edits, wall / CPU | Refused replacement, wall / CPU |
| --- | --- | --- | --- |
| 4 Ki | 0.37 / 0.43 | 0.59 / 0.63 | 21.50 / 22.81 |
| 64 Ki | 0.25 / 0.27 | 3.37 / 3.37 | 27.54 / 28.36 |
| 2 Mi | 2.60 / 2.60 | 174.39 / 183.44 | 114.86 / 120.95 |

Identical outer edges are excluded before tokenization. Distant edits still
tokenize the entire middle because jsdiff takes eager arrays; making that lazy
requires a different token adapter or search implementation and is outside this
fix. Linear tokenization and reconstruction at the schema maximum still block
synchronously: the largest disjoint-edit sample was 191.10 ms, versus a 130.44 ms
median for the former timed algorithm. The pretokenized 2 Mi browser case took
147.8 ms median at 6x slowdown, above the search-only target for 8 Ki middles.
These are process measurements, including GC/JIT CPU, and a simulated browser
profile, not a physical phone latency guarantee. The work bound makes acceptance
independent of load; it does not guarantee completion within one frame.

## Upgrade and switch back to lock

The one-time upgrade has the same draft-mode semantics as an administrator's
PATCH. It deliberately writes no audit entries or live invalidations, avoiding
10,000 audit rows and notification writes (DATA-13). Open drafts keep their
existing `edit_mode`, document generation and history. Open lock drafts remain
in lock mode until sent or discarded; new user drafts inherit the mailbox's
current setting.

Mail stores compatible upgrade progress in `mail.shared_drafts_default_migration`,
which Cloud 0.76 ignores. It adds no schema compatibility ledger entry, so older
replicas can restart during a rolling deployment or rollback. The row's `details`
contain the last mailbox ID, mailbox and batch counts, and `completed`. Each
transaction switches at most 100 mailboxes in ID order and commits its cursor.
An interrupted run resumes after that cursor. It never scans or locks drafts.

```sql
SELECT name, details FROM mail.shared_drafts_default_migration;
```

A mailbox administrator can switch a mailbox back to lock at any time:

```bash
cld mail configure --mailbox <id> --drafts lock
```

The API equivalent is `PATCH /api/mail/mailboxes/:mailboxId` with
`{"draftEditMode":"lock"}`. Mailbox settings currently have no draft-mode
selector; use the CLI or API for this setting. The explicit lock setting
survives restarts and later Mail upgrades. An explicit mode PATCH records
`draft_edit_mode_explicit` on the mailbox, so the migration skips that choice
even while log preparation is deferred or the mailbox lies ahead of its cursor.
A completed migration never reapplies settings.

During a mixed 0.76/0.77 rollout, send mode changes to a 0.77 replica. A 0.76
replica cannot record the explicit-choice flag: its lock selection ahead of the
cursor can still be overwritten. Reapply such selections through 0.77 or after
migration completion. Existing shared drafts keep working until
sent or discarded. Use `--drafts shared` to enable shared editing again.

While this process prepares its log policy, explicitly selecting shared via
PATCH returns `409 SHARED_DRAFTS_UNSUPPORTED`. Default creation still stores
shared; it never silently creates a lock mailbox or lock draft. Opening a
shared draft before history checks finish returns a clear starting/retry
error. A failed policy preparation is logged, leaves this upgrade's marker
unset, and retries automatically with exponential backoff from one to 30 seconds
and 20% jitter. Existing lock mailboxes stay available until preparation succeeds.
Gateway Ops Health and health webhooks report `Shared text lifecycle
cloud:mail:draft-documents reservation is not ready` while the required
512 MiB lifecycle reservation is missing or too small. Check the NATS file-store
and account storage limits, free capacity or raise the appropriate limit, and
let Mail retry; no restart is needed. The signal clears once the reservation
is prepared. An unavailable broker is reported by the existing incomplete
Sync inventory signal. Do not remove the marker or bypass readiness
with database writes.

An isolated PostgreSQL 17.11 run with 10,000 mailboxes and 50,000 open lock
drafts completed the switch in 1.134 seconds. `meterSql()` counted 100
nonempty batches, one terminal probe, 101 transactions and 908 migration statements
(including BEGIN/COMMIT). Its completion log adds one INSERT, for 909 statements
when the meter drains all writes. The longest transaction was 37 ms, measured from
PostgreSQL statement timestamps through COMMIT completion at 1 ms resolution.
This measures the setting migration after schema and log preparation.

Each batch takes the existing transaction-scoped migration advisory lock,
row locks on its marker and at most 100 mailboxes, and RowShare/RowExclusive
table locks on those two tables, plus the corresponding index locks. Ordinary
transaction and virtual-transaction ID locks also apply. The mailbox update trigger only
changes `updated_at`; no statement or trigger accesses `mail.drafts`. The
separate schema step sets the column default under the existing startup DDL
lock. These lock claims follow from the executed statements and trigger,
not a production latency guarantee.

## Copy a readable draft

`POST /api/mail/mailboxes/:mailboxId/drafts/:draftId/copy` copies a readable
draft into a new message. The route IDs identify the source; the JSON body is
`{ "targetMailboxId": "Ab1234", "idempotencyKey": "2d374fed-1c32-48ea-a910-f65505db6f8a" }`.
The source and target IDs are public six-character IDs. Generate the required
UUID `idempotencyKey` once for a copy action and reuse it for retries.
It returns 201 with the same draft shape as draft creation, including new
attachment IDs. Source read access and target mailbox-wide write access are
required; assigned-only write access cannot start a new conversation.

The new draft belongs to the caller, has no conversation, and uses the target
mailbox's default verified sender, or its first verified sender when no default
is available. Subject, recipients, body and format are copied exactly. The
target sender's default Cc and Bcc recipients are not applied, including when
the source already has the maximum number of recipients.

Attachments are independent copies within the usual 200-attachment and
100 MiB limits. Removing one never removes the source attachment. Source
attachment security policies still apply. The source content, revision,
document and lease stay unchanged. One `draft.copied` activity records the
source and target after the copy succeeds.

Retrying the same author's key with the same source and target
returns the committed draft without creating another draft, attachment set or
activity. Reusing the key for another source or target returns 409
`IDEMPOTENCY_CONFLICT`. Pending shared edits return 409; retry after they reach
durable storage. No migration or operator setting is required.

## Projections and recovery

Mail queues a snapshot after three seconds without input and at most thirty
seconds after the first unsaved edit. It flushes synchronously on the last
local editor's leave, shutdown and send. One distributed writer saves each
draft. Successful snapshots update the body, subject, recipients, sender,
compose settings, human adoption, revision and provider export request.
Lifecycle markers advance coverage without changing a reviewed revision.

List previews and search can therefore lag live editing by the snapshot delay
plus snapshot queue time. Provider copies also wait for the existing provider
export queue. These are queueing bounds, not a guarantee that an unavailable
provider finishes within thirty seconds. Startup and hourly reconciliation
recover work that outlived a process.

Edits saved in another client's Drafts folder update the shared draft and its
attachments when they replace Mail's current copy and no newer Mail input
exists. This also applies immediately after Undo or a definite send failure;
those lifecycle changes alone do not make an external edit a recovery copy.
Open editors reconnect to the imported version. If either client
changed an older copy, or room input is still awaiting its SQL snapshot, Mail
keeps the external edit as a recovery copy instead of overwriting newer work.
Restoring a recovery copy also retains the version it replaces, including its
attachments. A restore rejected before accepting input leaves the recovery list
unchanged.

The document log retains accepted input until all replayable drafts have
covering SQL snapshots. Mail then prunes the covered prefix. A full log
rejects new edits; browsers keep unacknowledged input for retry. Incomplete
history requires explicit recovery and cannot be sent.

A device can hold unsent input whose base the log has already pruned. An open
draft then refuses that input instead of guessing where it belongs. The browser
keeps the input as a recovery copy of that draft and clears it from the device.
Reopening the draft edits the current version and offers to restore the copy.
A draft with incomplete history keeps the explicit recovery below instead. A
draft lists at most 100 recovery copies, so Mail refuses a new copy beyond that;
the device keeps its text.

When that draft has been sent, scheduled or discarded, the person who wrote
the refused input can choose **Open as a new draft** in the composer or draft
reader. This opens only the selected refused-input copy as a separate new
message; the original message stays unchanged. The contributor still needs
mailbox-wide write access; the draft's author cannot open another contributor's
input on their behalf. Other recovery copies and legacy copies without
explicit refused-input provenance keep their existing restore behavior.
Recovery copies stay stored; only irreversible reply-draft consolidation (F6)
erases them. API clients use the existing recovery restore endpoint with
`asNew: true`; the CLI uses `cld mail draft recovery restore <draft> <copy>
--revision <revision> --as-new --mailbox <mailbox>`.
The copy list returns `openedDraftId` once opening commits, so a client can
retry that explicit copy after a lost response and receive the same draft.

Operator note: Mail adds the recovery provenance and retry-link columns during
its startup migration. Update Mail before clients use `asNew` or `--as-new`;
existing restore requests keep their behavior.

Input for a reply that can no longer take it lands in the conversation's reply
slot. When an open reply holds the slot, the input becomes its recovery copy.
When the reply holding the slot is already scheduled or sending, for example by
another person, a mailbox-wide writer's input becomes a separate new message. An
assigned-only writer may not start one; their input stays a recovery copy of
that reply, which can be restored only if its send is undone. The limit of 100
listed copies applies to every draft that receives one.

With Sync 7.2.0, a join whose missing prefix is covered by the SQL snapshot
rebases in place. A gap in the live stream reconnects with backoff and resends
pending input. For an uncovered gap, Mail saves the valid retained updates at
the captured head, preserves the original revision and marks history incomplete.
The next join requests recovery rather than reopening incomplete content for editing.

Human-adoption checks use the same committed pruning coverage as snapshots.
After a covered reconnect, the next edit can be saved without replaying the
removed prefix. Reconnecting alone does not create a content revision.

Background coverage (the hourly reconciliation and saves that change nothing)
advances an idle draft's cursor without a new revision. A revision-checked
update (`PUT`, `cld mail draft update`, `mail.draft.update`) at the revision a
read showed therefore still succeeds after Mail pruned the prefix behind that
revision. A refused update keeps the submitted content as a recovery copy and
answers 409 with the draft's current `revision`, so a client can read again
and retry.

Document reads distinguish unavailable history (`DRAFT_DOCUMENT_HISTORY_UNAVAILABLE`)
from malformed history (`DRAFT_DOCUMENT_INVALID_HISTORY`), both with status 409.
Keep device text and ask a mailbox administrator to follow the recovery steps
below. Unexpected read failures return `DRAFT_DOCUMENT_READ_UNAVAILABLE` (503);
retain device text and retry. Mail logs the underlying exception with the draft
and request identifiers. Existing typed rejections retain their code and status.

### Recover a quarantined draft after upgrading

Upgrade every Mail instance before recovering drafts quarantined by an older
release. An older instance can still prune without the newer coverage safeguards.
Do not reset `doc_history_complete` directly: recovery rewrites the current cursor,
and later idle coverage cannot prove what happened before that recovery. In
particular, a previous revision may itself be an incomplete recovery snapshot.

A mailbox administrator can inspect a draft even when the ordinary draft read
is blocked:

```sh
cld mail draft recovery inspect <draft-id> --mailbox <mailbox-id> --json
```

Use its revision and generation in the repair request. Choose one UUID and keep
it for retries of the same request:

```sh
cld mail draft recovery repair <draft-id> --mailbox <mailbox-id> \
  --revision 4 --generation 1 \
  --request-id 2d374fed-1c32-48ea-a910-f65505db6f8a --yes --json
```

The operation rechecks the evidence under document admission, the pruning
coverage lock and the draft row lock. A queued, executing or ambiguous send must be resolved
first to avoid sending the message twice. It never sends automatically.

- `original_repaired`: the original generation-one, revision-one seed and the
  entire topic prefix are still available, every event replays completely,
  and the replay includes the quarantined state. Mail preserves the quarantined
  bytes, opens a new generation and repairs the original. Reopen it before sending.
- `recovery_copy`: completeness cannot be proved. Mail preserves the original in
  quarantine and creates a linked compose draft from the readable retained state,
  or its last durable projection when Yjs dependencies are unresolved. Active
  attachments are copied and the exact source bytes are retained. The copy stays
  separate from the conversation and links back to the original, leaving its reply
  slot occupied. It is a starting point for review, not proof that all text was
  recovered. Compare recipients, subject, body and attachments with any device
  copies before sending. Automatic source-message quoting is turned off in the
  detached copy; consult the source message when reviewing it.

A later generation, a missing seed or a pruned prefix always takes the copy
path. Current idle coverage alone never unlocks the original. Retrying the same
request ID, source generation and revision returns the committed result without
creating another copy. The HTTP equivalents are `GET /mailboxes/:mailboxId/drafts/:draftId/quarantine`
and `POST /mailboxes/:mailboxId/drafts/:draftId/quarantine/recover` with
`{ expectedRevision, generation, requestId }`; both require mailbox administration.

Original repair is best effort: normal pruning may already have removed the
evidence before the upgrade finishes. Mail does not pin quarantined drafts to
the start of the shared log, which could fill the log and block other mailboxes.
Expect a review copy for old incidents. Keep the original and any device copies
until review finishes; retained source bytes and the retry receipt are removed
when either the original or its recovery copy is retired or deleted. Before
repairing an original, preserve any unaccepted device input too:
the new generation cannot automatically merge that older input.

## Find out why a draft's text changed

When Mail saves a shared draft, it logs where each change of the text since the
last save came from. Open **Admin > Observability > Logs** and choose the source
`mail:draft-snapshots`, or read the entries with SQL:

```sql
SELECT created_at, message, metadata FROM logging.entries
WHERE source = 'mail:draft-snapshots' AND metadata->>'draftId' = '<draft UUID>'
ORDER BY created_at;
```

The message is `Draft text changed`. It is `Draft text emptied` when one update
left nothing of a text that was not empty. `changes` lists the changes in order.
Successive updates of the same kind from the same connection share one item; an
update that emptied the text always has its own.

| `source` | Where the change came from |
| --- | --- |
| `typing` | Someone typed, pasted, deleted or inserted a template in the editor. |
| `undo` | Someone used Undo or Redo. |
| `page` | The page wrote the text without the editor, for example a refused change that someone adds again with **Apply proposal**. |
| `replay` | The browser synced: it sent input it still held when it connected or reconnected. |
| `server` | No editor sent it: a table action, the API, the CLI, or a copy that changed at the mail provider. |
| `unknown` | A browser tab from before the update sent it. |

`by` says whether the person who started the draft made the change (`author`),
someone else (`other`), or nobody Mail can name (`system`). `actorId` holds the
account and `connectionId` the connection of the tab, which changes with every
reconnect. `inserted`, `deleted`, `before` and `after` are lengths in UTF-16
units. The log never holds the text, a part of it, or a hash of it.

An item has the time of its first and last update. An entry lists the 40 latest
changes and up to 40 earlier ones that emptied the text; `omitted` counts the
rest. The browser names the source itself, so it is a hint for diagnosis and not
proof.

These entries stay as long as every other log entry: `logs.retention_days`, 30
days by default. They do not depend on the document log, which Mail prunes soon
after a save. If Mail cannot read the changes, it logs `Draft text changes could
not be read` and still saves the draft.

## Sending and Undo

The browser waits for its visible input to be accepted before reviewing and
submitting a send. Mail freezes the draft across nodes, drains accepted input
and flushes the exact state. It commits the send command, immutable content
snapshot and scheduled draft state in one SQL transaction, then releases the
freeze. Cancellation or rollback releases it too.

Legacy drafts with an in-body signature can be sent before their first save.
The send review and first shared-document admission use the same normalized
signature, so that admission does not invalidate an unchanged approval. Broken
signature marks are removed while complete segments still render once. Scheduled
sends retain their reviewed inline logo bytes after logo replacement or removal.

Undoable and scheduled sends hold no long-lived freeze. New joins check the
draft state. Existing editors lose access when the committed revocation event
reaches their node. During this revocation window, after thaw and before event
delivery, an existing editor can still publish an edit. At actual dispatch,
Mail briefly freezes again, checks the complete document against the command's
snapshot, then releases the freeze before contacting SMTP. A mismatch refuses
the dispatch and returns the draft for review and editing. Temporary room or
broker failures before SMTP use Mail's bounded send retries. Slow SMTP therefore
does not depend on a sixty-second lease.

A definite failure restores the same draft and room for editing. Undo and
cancel do the same through the existing revision and reconnect flow. They
continue the same document generation because the content was not replaced.
Accepted or uncertain outcomes keep the draft noneditable, preserving Mail's existing
send semantics. Their outcome transaction stores a durable close intent.
Mail drains a fresh freeze and closes the room, with an idempotent receipt so
startup can finish a close interrupted by a crash. Once the outcome has committed,
the sent draft state is authoritative: late room input is drained only into the
technical document snapshot and cannot change the outbound content or prevent
retirement. A definite snapshot rejection during dispatch releases its freeze
immediately, so a content mismatch returns an editable draft without waiting for
the lease to expire.

A send is taken back in the notification or at the message itself: with
**Undo**, with the button that cancels a planned or delayed send, or with a
recovery draft after a failed one. One rule decides what happens when the answer
arrives. If the person has done nothing where text goes since they pressed the
button, the returned draft opens with the caret in it. Every key, paste, drop and
press in such a place counts, and so does choosing how to answer.
Otherwise their reply or internal note stays open with its caret, also when they
chose it before the conversation has refreshed after the send. A notice says that
another draft is there and offers to open it. The text of the other reply stays on
the device. Once the returned reply is open, a line in the reply box offers that
text again. A reply sent from its own window comes back as a bar at the bottom of
the page. Where no reply box is open, the notification holds the link to the
draft. If Mail does not answer within ten seconds, a message says so, and nothing
in the reply box changes.

A send command's stored result also records `undoUntil`, the Undo deadline
Mail set, as an ISO time. The field is additive: results stored before this
release lack it, and a rollback ignores it.

Changing reply or forward mode replaces document content. Mail checks lifecycle
authority under document admission, publishes the platform's ordered generation
marker, and anchors the replacement SQL snapshot to that cursor. A rolled-back
replacement restores its previous generation marker. Editors reconnect to the
replacement document; frozen and closed rooms reject replacement.

The reply box takes no input during this change, because the server decides the
new recipients. It shows "Changing the reply …" and keeps the focus and the
caret at their place in the text. The editor does not report that its document was
replaced, because the changed reply takes over from it. Letters in a recipient
field that are no recipient yet go along: the field stays open with them, and with
the caret if the person was typing there. The last choice counts: if
someone chooses Reply while a change to Reply all still runs, the reply ends as
Reply. The server refuses a change if a colleague wrote in the draft in that
moment. Mail then reads the draft again and repeats the change with the new text.
If another reply takes the place, such as one that **Undo** brings back,
the change ends, and the new reply takes input at once.

After an error the box says so and shows the recipients that the draft has. After
ten seconds without an answer it says that Mail did not answer. The reply with
its text, its recipients and its caret stays as it is, and the box takes input
again. Nothing replaces it by itself later, because someone may be in any of its
fields.

The server can still carry out the change after that. Mail therefore remembers
it until the draft was read with a newer revision. The next choice of the person
settles it, also if they choose the way that the box shows already. If the change
went through, Mail changes the draft back to the last choice. If it did not, Mail
sends the change once more and then the last choice, so the late request meets a
newer revision and is refused. If nobody chooses, the next save or send is refused
because of the older revision, and the existing notice about a changed draft
appears. So a message never goes to recipients that the box does not show.

If the late change replaces a shared document, its text and fields stay on the
screen with the caret, but take no letters, because nothing could store them. The
box says "Recipients still open" until the person presses **Try again** or chooses
how to answer. Half an address is still in its field after that, and the person can
finish it.

Half an address counts as something written, like a word in the text. **Reply** or
**Forward** on another message then does not replace the reply, and **Discard reply**
is available, also while the recipients are folded in.

## Capacity and deployment

Keep all shared-text declarations identical across Mail nodes. The retained
document log reserves 1 GiB, awareness reserves 64 MiB, and lifecycle authority
reserves 512 MiB per replica. Snapshot jobs and dead letters have their own
platform budgets. Preserve lifecycle authority together with the document log
and SQL snapshots in backups. Drain older nodes without lifecycle admission
before enabling this release's shared editing path.

Connection, process buffer, payload and retained-history limits remain bounded.
Backpressure retains the browser's unconfirmed input. Watch process RSS,
JetStream storage, snapshot backlog and durable close errors when increasing
the number of simultaneous drafts. Keep inter-node clocks within the platform's
five-second freeze safety margin.

Mail retains closed lifecycle entries after send. Cleanup must wait until
the platform can prove every producer has drained; asynchronous close and
access events alone do not establish that boundary. Monitor lifecycle storage
as well as the retained content log. A full lifecycle stream rejects new
lifecycle transitions without evicting existing fences.
Safe retirement is tracked in [#3254](https://github.com/k2b-dev/cloud/issues/3254).

Each Mail process can open one additional PostgreSQL control connection,
created lazily on the first cancelled shared-draft transaction. It cancels
reserved transactions without waiting for a free slot in their application
pool, and closes after Mail's runtimes drain. Include this extra connection
when sizing PostgreSQL's connection limit.

Mail prepares the lifecycle stream during its post-startup draft-log preparation,
including when no one opens or sends a draft. It increases an older 16 MiB
budget to 512 MiB in place, preserving every entry. A larger operator-set
`max_bytes` stays unchanged. A reservation failure temporarily leaves shared
drafts unsupported on that process. Mail logs the error and retries with backoff
capped at 30 seconds; Health reports the missing reservation. Provide account
and disk capacity and let the retry finish. Other Mail services remain available.

An isolated NATS 2.14.3 sample of 100 freeze/close transitions, with seven-digit
log sequences and three-digit lifecycle revisions, measured 139 JSON bytes and
377 JetStream-reported bytes per closed entry. The planning assumption for a
large installation is 1,000 sent drafts per day for three years:
`377 × 1,000 × 365 × 3 = 412,815,000 bytes`, about 394 MiB. The 512 MiB
budget keeps that estimate below the 80% warning threshold, leaving at least
20% operating headroom. The reservation is 512 MiB on each replica, or 1.5 GiB
across three replicas. Include it alongside the document log, dead letters and
other JetStream reservations when sizing the account and disks.

This increases capacity; it does not reclaim closed entries or remove the
cumulative limit. Open and frozen documents also consume storage. Longer
cursors, revisions and retained headers change the cost per entry, so the
calculation is a planning estimate, not a supported draft count.

### Monitor lifecycle capacity

At 80% of the **installed** byte limit, Gateway Ops raises a shared broker
health warning with the log ID, percentage, bytes used and byte limit. It
marks NATS in Observability and participates in existing health webhooks,
including webhooks scoped to applications. To receive capacity warnings, include
`warn` in the webhook's **Send on** events and set its minimum status to
`warn` or `ok`. The default health-check schedule
is every five minutes. The warning clears on the next evaluation once usage
is below 80%, for example after an operator increases the byte limit.

Open **Observability → NATS & Sync**, search for `draft-documents` and enable
**Problems only**. Leave the app-owner filter empty: lifecycle streams have
no Sync owner. The namespace filter works. The Storage column shows usage,
limit and percentage; refresh to take a new snapshot. For CLI inspection and
safe sizing changes, see
[Operate the lifecycle stream](../data/shared-text-documents.md#operate-the-lifecycle-stream).
Increase capacity before exhaustion; never purge or delete lifecycle entries
to free space.

An isolated two-node test with 4096-byte starting documents, one edit per
editor every two seconds and awareness traffic passed for 200 drafts with
two and three editors each. Each node had two CPUs, a 1536 MiB hard memory
limit and a 1024 MiB RSS abort budget. Cross-node p50/p95 was 240/600 ms for
two editors and 290/950 ms for three; edit and delivery SQL was zero. Peak
node RSS was 653/645 MiB and 791/822 MiB respectively. The 60-second runs
also exercised exact send, Undo, resumed editing and access revocation on
both nodes. A later 200-draft smoke covered reply/forward mode replacement.

At 500 drafts with two editors, the test stopped at 1037 MiB RSS; observed
cross-node p95 was 3330 ms. That configuration is outside the measured budget.
The 200-draft result has limited latency headroom and does not establish a
production concurrency guarantee. Measure with the operator's document sizes,
hardware and traffic before increasing concurrent editing. The shared mailbox
default does not increase these measured capacity limits.

## Sending without a subject

Mail adds `missing_subject` to its existing saved-draft safety review when the
subject is empty or contains only whitespace, including edited replies and
forwards. Clients must accept this warning ID and include it in the approval
for the exact reviewed revision and fingerprint. The browser and Mail CLI
handle it through their existing confirmation flow.

Upgrade consumers together with Mail: the warning enum gains `missing_subject`
and `safetyApproval.warningIds.maxItems` increases from 6 to 7. Closed output
enum validators need an updated schema, and send callers must be able to
confirm this warning. Follow the [Mail safety review migration](/en/docs/reference/deprecations-and-migrations#mail-safety-review-adds-a-missing-subject-warning)
for the existing revision, fingerprint and warning-ID approval flow. No database
migration or new setting is required.
