---
title: Diagnose delayed Mail content
navTitle: Delayed Mail content
section: Operations
order: 1196
description: Distinguish body queue wait, provider contention, and delayed message discovery.
tags: [mail, operations, synchronization]
updated: 2027-01-02
---

# Diagnose delayed Mail content

A new message normally appears together with its text; see
[New messages arrive with their text](#new-messages-arrive-with-their-text) for
the cases where it does not.
When a message appears but its content is still synchronizing, inspect the
mailbox with `cld mail operator status --mailbox <mailbox> --json`. The mailbox operations
API, `GET /api/mail/mailboxes/:mailboxId/operations`, returns the same
`coverage.hydration.timing` values. Both require mailbox administration access
or platform administration access. The text operator status prints them too.
The platform-wide mailbox summary retains coverage counts; inspect an
individual mailbox for its timing samples.

- `queueWaitMs`: time from the durable mailbox request to its first worker
  delivery. A large value points to occupied hydration workers or broker delay.
- `leaseWaitMs`: time from that first delivery until the batch acquires the
  provider lease. This includes resubmitted contention and provider-throttle
  waits. A large value points to competing provider work or a provider pause.
- `batchMs`: elapsed time holding the provider lease for one source batch,
  including provider pacing, source download, parsing, persistence, and live
  invalidation. Failed batches also produce a sample.
- `batchFinishedAt`: when the latest measured batch finished. Values are
  `null` before a sample exists; they are latest samples, not percentiles.

Each Mail process runs up to four hydration jobs. One mailbox takes one batch
of at most 20 sources per turn. The first body batch after an incremental
arrival shares envelope sync priority once that import has no new-mail or
flag continuation left. Initial history, backfill, later body batches and
retries remain background work. A new incremental arrival can promote another
batch. A waiting envelope sync or command can end a body batch after its
current source. Each new body generation joins the lease line again so
commands still alternate with other provider work. Provider pacing, timeout
breakers, and throttling remain in force; provider failures and large messages
can take longer than a few seconds.
Opening a reader does not create a separate job. The arrival already requests
its first batch at this priority; a job per reader would add competing provider
work.

IMAP candidate discovery checks source eligibility in windows of at most 200
pending bodies, then downloads at most 20 from the selected folder. This
larger window lets interleaved folders fill a source batch. Unreadable copies
and folders excluded from synchronization advance a durable cursor; they do
not hide older readable messages. Before each probe, a delivery yields if it
has scanned 5,000 candidates or 30 seconds have elapsed, using the existing
reconciliation window and half the job heartbeat interval. Each database
probe is bounded; a complete unreadable backlog still requires multiple
deliveries. Scan-only deliveries acquire no provider lease.

After an empty fresh-and-retry pass, the mailbox stays quiet for up to 15
minutes, matching the folder-data-error recheck interval and measured by the
database clock. This bounds repeated scans when folder selection or provider
rights prevent hydration. A new hydration request clears that wait and checks
the newest bodies separately from an unfinished backlog scan. When both have
work, new-arrival and backlog deliveries alternate, so continuous arrivals do
not restart the deep scan or prevent older failed bodies from being retried.
Changes to rights or folder selection without a hydration request take effect
by the next recheck. The minute recovery scheduler republishes active passes while
preserving their progress. Explicit requests for a single body still address
that message directly.
Direct IMAP body requests include that target independently and fill the source
batch from at most twenty pending bodies, built from bounded queue-index prefixes
before checking their folder and attempts. A sparse prefix can load only the
requested body; the mailbox cursor continues reaching older pending bodies.

A body that has already failed or returned no source waits for a subsequent
scheduled pass instead of retrying continuously. A message has at most five
hydration attempts. The minute scheduler remains the recovery path for those
message failures; it is not required to wake newly imported messages.

JMAP source batches reuse that bounded discovery window across readable folders in
the account; they do not restart selection from the top of the pending backlog.
No mailbox uses JMAP yet; only tests call the JMAP path. For a JMAP account,
Mail streams each message source from the server into the same parser and
takes the same turns, priorities, and five attempts. Two JMAP messages with
identical sources stay two messages: Mail may store the source once, but it
never merges them into one message as it can for two IMAP copies. A JMAP body
download waits for the account's rate-limit pause, as the account's sync does,
and a refused login or account stops both until the connection is checked again.
When the server has no source for a message, Mail asks the account's sync to
check whether the message is gone.

An unavailable account fails with `JMAP_ACCOUNT_UNAVAILABLE`; its reason is
logged and the requested message's job retries with its existing backoff. Invalid
Session origins, download templates and redirects also end the batch without
consuming message attempts.

For a direct IMAP or JMAP body request, batch filling checks at most 80 pending
bodies: 20 per hydration status, before applying folder selection, attempt and
provider-rights filters. Equal message dates use ascending message IDs in both
the status windows and the final batch.
The requested body is included independently, even when it lies behind an
unreadable prefix. A sparse window can yield a smaller batch; the mailbox scan
continues from its durable cursor to reach older readable bodies. The plan guard
uses 79,980 unreadable bodies before 20 readable ones and bounds rows and buffer
work, rather than elapsed time. Each batch-selection query costs one statement.
With only one readable body per 200 pending rows, mailbox batches can contain
one body each and still pay for a provider-lease turn, a JMAP Session fetch and
about 56 SQL statements per batch.

Direct requests use the existing hydration queue index and the same tie order as
the mailbox scan and its durable cursor. No schema change or index build is
required for this batch-selection change.

## New messages arrive with their text

When a folder sync finds at most 20 new messages in an IMAP folder, it fetches
their text over the connection it already has. All messages up to 1 MB take one
command. A larger message takes one command for everything around its large
attachment, which [follows](#attachments-of-large-messages-follow). Each further
attachment above 64 KB costs one more command. Mail reads the
texts first and then stores messages and texts in one database transaction. The
row, the unread count, the place in the list, the work status and the event for
agents and automations change together. Such a message needs no hydration job
and adds no sample to `coverage.hydration.timing`.

A message appears without its text, and the hydration job loads the text as
described above, when:

- it has more than 256 KB of HTML, by the sizes that the server names for its
  parts. If the server names no size for an HTML part, the size of the whole
  message counts. Mail does not fetch such a text with the others, and it takes
  none of their 8 MB;
- the text is not ready 3 seconds after its sender and subject. From then on, the
  sync starts no further step to read one;
- a person's action, such as sending or moving, waits for the mailbox. The sync
  then stores what it has at once;
- it does not fit into the 8 MB that one sync fetches for all new messages;
- it is larger than 1 MB and the server did not describe its parts, the parts
  do not clearly say which of them are the text, or it has more than 20
  attachments above 64 KB. The same is true when the server may have
  [cut a part at the wrong line](#when-a-server-cuts-a-part-at-the-wrong-line).
  Mail then loads the whole message with the job and shows nothing before;
- the server returned the text incomplete, no longer has the message, or the
  text could not be read or stored. The other messages keep their text;
- it arrived in a Sent folder.

More than 20 new messages at once, the first sync of a mailbox, a folder that is
read for the first time, and JMAP accounts show senders and subjects first and
load every text with the job.

### When agents and automations hear of a message

Mail tells agents and automations about a received message once. A message counts
as received when its first copy outside All Mail comes into a folder other than
Trash and Junk. Where it lies later does not matter.

A message that appears with its text starts its event in the same moment. A
message that appears without its text is in the list at once, but its event waits
for the text. Only the text shows whether the message is a copy of one that Mail
already has. If it is, Mail merges the two and starts no second event. An event
always names the message that remains.

Mail does not wait for a text that may never come. The event also starts when:

- all five attempts to load the message failed, or the message is above 128 MB;
- the message is moved or deleted before its text arrives;
- one hour has passed, for example because the mailbox is paused or its sign-in
  fails.

Mail can also find a copy that is no new mail: it reads a folder for the first
time, or catches up on a message that it missed there. Such a copy starts no
event. It replaces the event of a new message only if Mail stored the copy before
that message arrived. A message arrives with its first copy in any folder, also in
All Mail, Junk, or Trash, and also if Mail gave up on its text. A copy found in
All Mail, Junk, or Trash replaces no event.

There is one exception: a message is only in All Mail so far, and Mail recognizes
its copy in another folder at once, by the Message-ID or by the subject and the
arrival time. If Mail found that copy this way, or if it is in Junk or Trash, it
[takes the event](/en/docs/platform/app-events#mail-receipts), and a later move
starts none. If only the text shows that the two are the same, the event stays
for the next copy.

If Mail cannot decide whether a message is a copy, the event starts. So one
message can still start two events in rare cases, for example when a person loads
a message again that Mail had given up on, and it turns out to be a copy.

Above 1 MB, only the whole message shows that it is a copy. Its event still starts
with its text, unless the mailbox has another message of the same size with the
same Message-ID, or with the same subject if neither has a Message-ID. Then it
waits for the whole message. A message with neither a Message-ID nor a subject
does not wait, because nothing points to its copy.

The database keeps which events still wait, so a restart loses none. A Mail
process also looks for waiting events once a minute. During an update from a
release that does not know this mark, or after going back to one, the older
process may leave events waiting. They start as soon as a newer process runs.
Messages from before the update are not changed and start no event again.

A sync that stops before the transaction stores nothing, and the next sync
fetches the same messages again. A sync job that did not end twice, for example
because its process stopped, leaves the texts to the hydration job. The
transaction locks the mailbox before any
message or conversation, as actions and conversation merges do, and locks
conversations in the order of their IDs. The hydration job stores a text with
the same function and the same order.

## Attachments of large messages follow

A message above 1 MB appears with its text and with the names of its
attachments. The hydration job then downloads the whole message. Until it is
stored, `hydrationStatus` is `body` and `attachmentsState` says why the
attachments cannot be opened:

- `loading`: the download is still to come or running. A failed attempt that Mail
  repeats by itself counts as loading.
- `failed`: all five attempts failed. The reader offers **Try again**, and
  `cld mail cat <message> --mailbox <mailbox> --retry` does the same.
- `too_large`: the message is above 128 MB. Mail keeps the text, makes no attempt
  to download the rest, and never repeats it.

For the list, the conversation, the work status, search, summaries, and events,
such a message counts like a complete one. Everything that needs a file waits.
Opening or sharing an attachment, forwarding with attachments, and downloading
the original answer with status 409 and `ATTACHMENTS_LOADING`,
`ATTACHMENTS_LOAD_FAILED`, or `ATTACHMENTS_TOO_LARGE`. Search finds the words of
an attachment after it is loaded.

When a job finds several large messages without a text, it stores all their texts
before it downloads the first attachment. It downloads one large message at a
time, in pieces of 256 KB to 4 MB. The size of a piece follows the speed of the
connection, so that one piece takes about a second. Between two pieces the job
lets a waiting command or folder sync go first and then continues where it
stopped. If a piece fails, the job asks for that piece again, at most twice and
for less each time, before it ends the attempt.

Fetching the texts first never holds back a message. If the server closes the
connection, refuses the command or does not answer within 15 seconds, the job
goes on with its downloads, and the large message loads as a whole. A job that
did not end twice skips the texts. A message above 128 MB has no download that
could follow, so each failed fetch of its text counts as one of its five
attempts. The same is true when the job loses its turn on the mailbox during this
step.

All downloads of a Mail process share 32 MB of memory for their pieces. This room
is separate from the 256 MB in which Mail reads and stores messages.

When the whole message is read, Mail replaces the text only if it differs from
the one that is already shown. The attachments keep their IDs if each of them is
certainly the file that was listed first: the same place in the message, name,
type, content ID, and size. If one of them differs, all attachments of the message
get new IDs, and an old ID answers "not found". An ID never moves to another file.

A message that Mail sends itself also has the `hydrationStatus` `body` until its
copy from the server is loaded. Its `attachmentsState` is `complete` all the
time, because Mail has the files of the draft.

The hydration job of a JMAP account loads every message as a whole.

### When a server cuts a part at the wrong line

Boundary lines separate the parts of a message. Some servers also take a line of
the text for a boundary when it only starts like one. The text they return then
ends too early, and the rest can look like a part of its own, or like nothing at
all. Some servers also count an empty part between two boundary lines in a row.

Mail uses the list of parts only to find the large attachments. It fetches the
message as it was sent, from its first to its last byte, without the content of
the attachments above 64 KB. The same parser that reads whole messages reads this
copy. Mail loads the whole message and shows nothing before when, outside the
large attachments:

- a line starts like a boundary and is none;
- a boundary line is missing, is one too many, or is in another place than the
  list says, also behind the last attachment;
- two boundary lines follow each other with nothing or only a blank line between
  them;
- an attachment does not end where its announced size says, give or take 4 KB;
- the parser finds other attachments than the list names.

A harmless message with such a line also loads as a whole.

Mail cannot check the content of a large attachment before it is downloaded. If
a server overlooks a real boundary line in there, the first text can lack a part
that stands behind this line, and the list of attachments can lack a file. This
lasts until the whole message is loaded. Then Mail replaces the text and the list,
and the attachments keep their IDs only if all of them are the same files. For a
message above 128 MB, whose attachments are never loaded, it stays.

## Text missing from a complete message

`multipart/alternative` mail can contain HTML with an empty or absent plain-text
alternative. Mail derives readable text from that HTML for the CLI and search.
A single stored HTML part does not prove that the MIME boundary was misread.

Older messages can have an exact stored source and HTML but no readable text,
while already marked `complete`. Reading a message repairs that text, its
plain-text part, and its body search index from the exact source. A conversation
read repairs at most one such message per request. The source stays unchanged.
Opened messages need no provider connection or separate command. A repaired
message with no text, such as an empty HTML part, is recorded as empty and is
not repaired again on every read.

This text repair preserves the message's `complete` status, conversation work
state, snooze, revision, activity, receipts, HTML and attachments. It does not
repeat message merging or attachment extraction. Request cancellation also
cancels a repair waiting for processing memory.

After updating Mail, an administrator should repair unopened messages for
search, previews and agents with the existing maintenance command:

```bash
cld mail repair hydration --mailbox Mail01 --wait
```

The first start of a release that adds or changes them builds two small candidate
indexes in the background without
blocking startup or message writes. Construction reads the existing messages
once and may increase database I/O. Until both indexes are valid, the operations
page and repair command can take longer. Later checks and repair pages use
these indexes instead of examining every complete message's text.

The repair command scans a finite snapshot by message ID in pages of 500,
processes one source at a time under the shared memory budget, and reports `textRepaired` and
`textFailed` in the command result. It also retains its existing retry behavior
for incomplete message hydration. No provider connection is needed for complete
messages with stored sources.

If parsing or text conversion fails during repair, the message retains its
source, HTML and `complete` status. `hydrationErrorCode` reports
`MIME_TEXT_REPAIR_FAILED`; the message stays in its timeline and is not retried
through the provider scheduler. In Mail, the text error offers **Try again**.
In the CLI, retry that message:

```bash
cld mail cat Messg1 --mailbox Mail01 --retry
```

An explicit retry uses the stored source when available, even if the provider
copy is gone. Reader retries share the mailbox's rate limit. `cat` distinguishes
a failed body from a message with no text; a failed text read exits with status
1 and prints the retry command. Ordinary reads do not repeatedly parse a source
that already failed.

## The original of a message cannot be built

Mail can read the original of a message from two forms: the complete original, or
a compact form that leaves out large Base64 attachments and names them by length
and SHA-256. Mail still stores only the complete form. When a message has both,
the complete one counts.

To give the original of a compact form, Mail puts it together from the attachments
of the same message and compares every byte with the recorded SHA-256. When an
attachment is missing or was changed, the message inspector says that the original
cannot be built, and the download answers with status 409 and the code
`MESSAGE_SOURCE_UNBUILDABLE`. The text, the headers, and the other attachments stay
readable.

Mail may notice a changed attachment only during a download. It then resets the
connection and never sends the last block. A browser reports a failed download,
`curl` exits with an error, and `cld mail message source` keeps no file. Trying
again does not help until the attachment is restored, for example from a backup.

## Separate discovery from body delay

A row that appears late is a different symptom. Compare the time Mail created
the row with its body completion time before investigating hydration. The
provider's `internal_date` is a message date, not proof of when Cloud could
first fetch the message. Delivery delay, provider visibility, push reconnects,
and folder sync duration require separate evidence.

When the IMAP server announces new mail in the listened folder, usually the
Inbox, the first batch of that folder's sync ranks with commands. It does not
wait behind the scheduled checks of the mailbox's other folders. Commands and
other provider work still alternate, so those folder checks keep at least every
other turn while the Inbox receives mail without pause. The listener's own
minute check, polling on a server without IDLE, and announced flag changes or
removals alone rank like any folder check.

Each minute, Mail first looks into the folders of most mailboxes without the lease.
There, only a folder that may have changed gets a folder sync, see
[Quiet checks and write rates](mail-background-database-work.md#quiet-checks-and-write-rates).

A folder sync that finds the mailbox's provider lease held does not ask again
every few seconds. It parks with its place and rank in the line, and the release
that makes it next wakes it. A woken folder keeps the free lease for its job for
up to two minutes, and each scheduler run renews that while the job has not
started. A provider that answers again after its breaker opened wakes the line
too. While the breaker is open or remembers its window, folder syncs ask again
instead of parking. When no release wakes a parked folder, for example because a Mail
process stopped or the waiter ahead of it never came back, the scheduler wakes
the line when it next reaches the mailbox, usually within a minute; on an
installation with more than 500 eligible folders that can take a few runs. A
waiter that is not woken within five minutes leaves the line, and its folder
returns with its next scheduled sync. In the folder sync activity log, `busy` counts the turns that
found the lease held, which is about once per waiting folder and scheduler run
instead of every few seconds, and `woken` counts the wakes that started a job.

Inspect `cld mail sync runs --mailbox <mailbox> --state failed` and the mailbox
sync status. A long batch may perform flag or UID reconciliation before its
envelopes commit. Body timings start after the envelope commit and cannot
explain time before that commit.

## Upgrade and recovery

Mail adds the nullable column `received_event_started` to
`mail.remote_message_refs` on startup. It rewrites no stored row. Mail then builds
the small index `remote_message_refs_waiting_event_idx` in the background. Until
that index is valid, each look for waiting events reads the whole table.

Mail adds `mail.hydration_work` on startup. It holds one scheduling and timing
row per mailbox and is deleted with that mailbox. The additive `probe` column
retains candidate progress and empty-pass recheck times across restarts.
Each cursor is bound to its job generation; stale cursors left by rollback
are ignored after roll-forward. New envelope imports commit their hydration
request in the same transaction. Repeated
requests merge; a request made while the current job finishes gets a new job
generation. A bounded publisher pass retries unpublished generations every
second and recovers them after restart. No new environment setting is
required.

Include this table in the existing Mail database backup. Rollback leaves the
additive table in place; an older Mail image uses its former scheduler and
can consume already published jobs but does not advance their durable
generations or update their timings. A later request republishes the generation.
Avoid running older and newer Mail workers together when verifying the new
timing and scheduling behavior.
