---
title: Files history
navTitle: Files history
section: Operations
order: 1560
description: Understand recorded file transfers, folder creation, uncertain outcomes, and history retention in Files.
tags: [operations, files, history, retention]
updated: 2026-12-20
---

# Files history

Files records folder creation, renames, moves, and copies in
`filesv2.activity`, including the person, channel, request context, and both
paths for a transfer. Web, app, API/CLI, capability, and batch calls use the
same service. A moved folder produces one row for its whole tree; batch rows
share an ID. Copies retain both storage bindings and roots, plus the actual
returned destination path and identity. Copies take the existing source-root
publication lock, then resolve the source again. This keeps another Cloud
writer from replacing the source between recording its identity and copying
it. This lock covers the entire Filegate root, including other users and
groups. A large copy can hold it for the duration of the transfer (up to the
ten-minute call budget). Other publications wait up to five seconds, then
return the existing retryable `operation_busy` error. Copies can likewise
return busy while another publication holds that root. External writers and
a lost lock lease remain outside this coordination guarantee. Uploads, trash,
versions, storage lifecycle, and administration are also recorded as described below.

Files provisions its root and upload lock stream in NATS before accepting
requests. If provisioning fails, application startup fails. The first request
does not spend its lock wait budget creating the stream.

An independently committed `pending` row precedes the Filegate write. Only a
successful response and committed finish mark it `done`. A certain refusal
with no change marks it `failed`, also when recovery already recorded
`unclear`. A missing response remains `pending` until
recovery records `unclear`. Finding the expected folder cannot prove who
created it. `not_done` is reserved for checks that can prove no change; folder
recovery never uses it.

## Read an execution record

The history action **View run** opens `/app/filesv2/execution/:activityId`,
where `activityId` is the Files activity UUID. The page requires the `user`
role and reads the entry again through `filesService.activityEntry` with the
current access subject. Execution context must still be present on that
authorized projection; a projection without it returns `404`. Service `403`
and `404` responses reveal no record details. Server failures offer a link to
retry the same read. Historical writer-controlled text is served with
`Cache-Control: private, no-store, no-transform`.

The page presents exactly one recorded Files action and its recorded result,
with authorized before and after paths. Optional source context and correlation
references appear in a closed disclosure. Request and invocation references
are not run URLs or access grants. The page neither queries the administrator
execution console nor reads a private source conversation, and it does not
claim the outcome of the complete originating run. It starts no writes,
automatic rechecks, or related-record discovery. The existing reader privacy
boundary remains in force. See [Files](/en/apps/filesv2/guide#read-an-execution-record)
for the user-facing description.

## Read an event or restore a file

Activity groups events by local day. A group shows its count and the latest
time. Select the row or focus its button and press Enter or Space to see
each file and its own time. The file inspector, share history and Files
administration use the same event rows. Switching a filter removes the
previous result while the new one loads.

The day heading stays visible as you scroll. Activity loads older entries as
you approach the end. An open group stays open when another page adds files
to it. If the read fails, retry at the end of the list. An empty scan with
a cursor offers to look further without claiming that the history is empty.

In the inspector, open an earlier version to download it. **Restore** asks
for confirmation and replaces the current contents. **Restore as new file**
asks for a name and leaves the original alone. When both actions are
available, the second is in the menu beside **Restore**. Writing the
original and creating a file in its folder require separate permissions.
An administrator deleting a saved version must confirm its full path.

## Open Chat from history

History's **Message …** action requires the Chat application to be running
and advertising `chat.conversation.compose`. Files shows a retryable error if
the command is missing or Chat is unavailable. The handoff opens Chat's normal
form; it does not create a conversation, send a message, or widen guest access.

## Retain history

Administrators set `activityRetentionDays` in the Files configuration. The
default is **365 days**; the allowed range is **30–3650 days**. Older saved
configurations use the default.

Maintenance runs every minute. Each run purges at most **10,000** expired rows,
using their start time. Pending rows are kept regardless of age. If the saved
configuration is unreadable, purging stops until it can be read again.

Account deletion sets `actor_user_id` to null and retains the entry. History
stores no person's name snapshot. Binding IDs have no foreign key: deleting a
storage binding must not erase its history.

## Recheck uncertain writes

A running write renews its heartbeat every 10 seconds. Maintenance claims at
most 50 due entries whose heartbeat is more than 60 seconds old, skipping
locked rows. Rechecks wait 1 minute, 5 minutes, 30 minutes, then 6 hours between
attempts. Staleness, the seven-day limit, and retention use the database
clock, so clock drift on an app host cannot make a running write look stale.

For folder creation, a recheck records only what storage currently shows in
`detail.observed_after`. Transfers additionally record `detail.observed_before`
and check the destination root separately. Same-root moves and copies have no
retained Filegate transfer receipt. Even a missing source and present target
cannot establish completion. For a copy whose name was chosen after a
conflict, recovery can inspect only the originally intended path.
Unreadable configuration or unavailable storage gives an unavailable
observation. Recovery cannot mark these operations done from appearance. A late successful response can still replace `unclear` with
`done`.

Unclear entries become final seven days after their start: they stay unclear,
receive `detail.final = true`, and stop being scheduled. They still expire
under the retention policy. Recovery never overwrites done, failed, or
not_done outcomes.

## Keep every write guarded

Only `service/filegate-facade.ts` holds Filegate SDK clients. Its derived
clients keep the same guard. Folder creation needs an open activity scope
matching the server, root, action, and path. Missing, closed, or mismatched
scopes fail before a request is sent. Transfers additionally match the exact
source and destination paths, destination root, move/copy mode, and conflict
policy. The finish records only a completed response at the intended path
(or a sibling selected by the requested rename policy).

Activity scopes and write accounting stay private to the history module. The
facade asks that module to check each mutation; callers can read only the
activity ID. The guard uses a copy of the committed intent, so changing the
caller's object cannot redirect an authorized write.

All user-data writers now use activity scopes; `PENDING_MIGRATION` and its method
table are empty. The classification test prevents new bypass keys or call sites.
A separate `lifecycle.probe` exception permits only owner-probe folder creation
and removal. Statistics refresh and index rebuild change derived metadata and
need no user-data history entry.

The `filegate-facade` repository check prevents SDK access outside the facade.
The activity classification test detects new service methods and migration
keys that have not been reviewed.

The file inspector and Activity send the revision they displayed when restoring a version in
place. Files compares it again under its publication lock and returns
`version_restore_changed` (409) if it changed; reload before retrying. This check
coordinates Cloud writes. Filegate does not provide a conditional restore, so
it cannot prevent a filesystem writer from changing the file between the check
and the restore.

## Interpret changes discovered on contact

In local Cloud areas, Files compares the current item with the last confirmed
Cloud change when the item or its history is opened, before a document save,
and during maintenance. POSIX areas do not produce these observations.
Opening history for a specific item compares that item after checking current
read access; a missing path requires a readable parent. The global history view
does not trigger comparisons of all its entries. Files records a changed revision
or size, a missing item, or a stable ID found at another path.
The entry gives the time Files noticed the difference. It does not identify who
changed the item, when the change happened, or what caused it.

This comparison needs a retained, confirmed Cloud entry. It creates no baseline
from a first read and makes no claim while a related Cloud operation is pending
or uncertain. Repeated contact with the same difference produces one entry.
Without stable IDs, an external move can only appear as a missing item. Without
a revision, a same-size content change can go unnoticed. Files cannot reconstruct changes that it never saw.

## Export history for administration

Administrators can download CSV or JSON Lines through
`GET /api/filesv2/admin/activity/export`. Pass `format=csv` or `format=jsonl`, and
inclusive UTC dates as `from=YYYY-MM-DD&to=YYYY-MM-DD`. Optional `baseId`,
`actor`, `action` and literal name/old-path search `q` filters narrow the export. Current administration rights
are checked before reading and again before authorizing the download.

The same parameters on `GET /api/filesv2/admin/activity/export/preview`
return a row count for the export dialog without starting a download. The
download recounts its own snapshot; concurrent changes can alter the estimate.

An export covers at most one calendar year and 100,000 entries. A wider range
or larger result returns `413` before any file bytes; narrow the dates or add a
filter. Counting and streaming use the same database snapshot, so changes made
during the download cannot shift its pages. CSV cells are quoted and protected
against spreadsheet formulas.

Each authorized export is recorded in the security audit before streaming
starts. The audit records the filters and selected row count, not a claim that
the download completed. Canceling a download stops the export and releases its
database snapshot; its audit evidence remains. A failed or interrupted stream
is incomplete and should be discarded before requesting a fresh export.

Exports cover local Cloud areas only. Counts and search exclude POSIX-only
events; a cross-area operation exports only its local side. Selecting a POSIX
area returns `history_unavailable` (HTTP 409).

Exports contain file names, paths and the names of accounts that still exist.
Protect the downloaded file separately: Files retention cannot delete copies
an administrator has downloaded. Operators should agree access and retention
with the responsible privacy representatives, including a works council where
applicable, before using history in a workplace.
## Read visible history

The Files history API, `cld filesv2 history`, and the `activity.list`,
`activity.get`, and `activity.chain` capabilities use the same permission-aware
reader. Reading history never provisions storage or adopts a new binding.
Group management grants no additional history access.

History is available only for local Cloud areas: Cloud grants control access to
all items in the area, without a per-user Unix execution identity. POSIX and
FreeIPA areas return `history_unavailable` (HTTP 409) when selected. Their item
and area views show a notice in the viewer's language. Filegate's index does
not contain the Unix ACLs needed to authorize historical activity, so Files
does not offer history for those areas.

Postgres selects only authorized local bindings before applying `LIMIT` or
counting batch members. Each side of a move or copy requires its own current
Cloud grant; a visible source does not disclose a hidden destination. Rows in
other areas cannot change page sizes, counts, scan limits or cursor anchors.
Losing a grant also removes access to the person's own earlier actions in that
area. Administrators can read local snapshots, including archived bindings;
they receive no POSIX history. A row in an area that they may open themselves
is checked against the storage like anyone else's, so it leads to the item. A
row from any other area shows only what was recorded. Stored snapshots never authorize navigation or
recovery: those operations check the current target separately.

Names are resolved from live accounts; deleted accounts have no retained name.
Fully visible `share.create` and `share.revoke` entries include
`share.expiresAt` from the retained share. Null means no recorded expiry or a
missing share row. Disappearance-only entries carry no share metadata.

Search and counts use only the projected fields. A search result's movement
history names other members of a batch only from the loaded visible entries,
never the stored batch size. A page returns at most 50
visible entries after inspecting at most 500 candidates. An empty page may
still have a next cursor. Search stops after 200 visible matches. Keep filters
unchanged when following a cursor. Movement chains follow path segments for at
most 20 steps. A current endpoint is verified with stable identity and fresh
read permissions, or explicitly marked probable when only path evidence is
available. Chains never claim complete history across retention gaps.

`GET /api/filesv2/activity/:activityId/batch` freshly authorizes the selected
event before reading its batch. It returns only `{visibleCount, complete}`;
search filters and page boundaries do not restrict that count. The anchor is
included, and Postgres scopes peers to the same authorized local areas
before the bounded read. Unknown, denied and unbatched anchors all return 404.
No peer names, paths, people or raw totals are returned.

The read inspects at most 500 events, including the anchor. `complete: true`
means all retained candidates in the caller's scope were projected; it makes
no claim about expired history or descendants inside a selected folder.
`complete: false` makes `visibleCount` a lower bound, including when exactly
500 candidates fill the bound. Clients must use an “at least” label. The read
uses the existing history request deadline and cancellation, never creates
storage or bindings. Administrator reads of foreign history record one scoped read per request, as described below. This release adds a partial
batch/effective-time index for this bounded lookup; no worker or configuration
is required.

`GET /api/filesv2/activity/:activityId/chain` also accepts `oldPath`, the
opened old address relative to its base. For example, a move of `Customers`
can locate `Customers/Proposal.pdf` without a separate history row for that
file. The old path must match the visible before-side or descend from that
directory on a slash boundary. Absolute paths, empty or dot segments,
backslashes, control characters and `.filegate` segments are rejected;
unrelated addresses return 404.

A descendant inferred from a folder move is always `probable`. The folder's
stable ID never identifies its child, and the result grants no move-back
authority. Later recorded child and ancestor moves continue the same chain;
copies, replacements, deletions and truncated path evidence prevent an
endpoint. A returned endpoint requires current membership, binding, server,
traversal and leaf read checks at that child's current address. Saved own
snapshots do not grant those rights. Opening an old folder address shows its
own name and an explicit jump action; it never redirects automatically.
Omitting `oldPath` keeps the existing exact-item chain behavior.

Only a public link's creator and current administrators can read its access
counts and shortened networks. The link must belong to a local Cloud area,
and the viewer must retain its Cloud grant or be an administrator. A current
full user profile is required.
The access result repeats the selected inclusive UTC dates as `from` and `to`.
Its `pages`, `downloads`, and `passwordFailed` totals cover the whole period,
independently of either page cursor. Networks are shown only for the last 30 days,
even while maintenance has a backlog. Overflow gives a lower bound, and daily
rollups provide no network identities or counts. Counters measure released
downloads, not completed transfers.

Networks are ordered by page plus download counts, descending, with canonical
network keys breaking ties. Password failures do not influence that order.
`networks.incomplete` means the known count is only a lower bound: expired,
rolled-up, overflow, or unclassified accesses prevent an exact period count.
For a sentence such as “96 page views from 21 networks”, use `pages` and
`pageNetworks`: the latter counts only networks with page views, excluding
download-only and password-only networks. It is null when those page-view
identities are incomplete; then show the page count without an exact network
count. Follow `networks.next` with `networkAfter` and the same dates;
an expired cursor returns `share_access_cursor_expired`/409. Refresh the first
page. Ordering uses current totals, so concurrent access can reorder networks.

`timeline.items` returns up to 50 latest UTC aggregates with `date` (bucket
start), `granularity` (`hour` or `day`), `pages`, `pageNetworks`, `downloads`, `passwordFailed`,
`knownNetworks`, and `overflow`. These are bucket times, never individual
request times. Hourly rows cover at most the last 30 days. Older data appears
as daily rows, including while rollup is pending. If any part of a UTC day has
expired or already rolled up, that whole day's timeline row uses daily
granularity. `knownNetworks` is null for daily rows and unclassified hourly
accesses; otherwise it counts known networks, with `overflow` marking a lower
bound. Daily rows retain no overflow evidence. Follow `timeline.next` with
`timelineAfter` and the same dates to read older aggregates. Both cursors are
independent. Ordinary history reads create no activity or audit action. Administrator reads of bindings outside their current Cloud grants record one `admin.read` and one `filesv2.admin.read` security audit event in the same transaction before exposing a foreign snapshot. Each request or page records its endpoint, bounded input filters, and every distinct foreign binding represented in its returned results once. Existing page, scan, and chain limits bound that list. Rows rejected by filters do not create a read record. This includes item, batch, chain and link-count reads. Audit failure prevents the read; export keeps its separate export audit.

The file inspector shows these aggregates to the link's creator or an
administrator as rows in the item's history, ordered with recorded changes by
bucket start. They stay aggregates, not activity entries, and the Activity API
never returns them. One request per loaded link serves both the link facts and
the history; older aggregates load only on request. A row appears once every
source that could still hold a newer row has loaded past it. The history shows
a count only after all its sources and link pages are loaded.

The inspector initially shows up to three shortened networks. Expanding
the list loads further pages as you scroll. A failed page offers a retry
at the same position. An expired cursor starts a fresh read. Changing the
period or removing the link cancels the pending read. If permission is
lost, the inspector hides the totals, networks, and timeline for that link.

Each row's required nullable `pageNetworks` counts distinct networks with
page views in that bucket, independently of network pagination. Download-only
and password-only networks do not contribute. An hourly row returns null
when a page view has an unknown or overflow network; unknown or overflow
activity without page views does not invalidate the count. Hourly rows with
no page views return zero. Daily rows always return null, including while
rollup is pending. For a bucket's page-view sentence, use that row's `pages`
and non-null `pageNetworks`; when null, show only the page count.
`knownNetworks` continues to cover all access kinds.

Administrators use `GET /api/filesv2/admin/activity/bases?q=…&after=…` for
history filter labels. It returns `{items,next}` with at most 50 recorded
local Cloud bindings, including archived locations. Each item has `id` (the public base ID),
`bindingId` (its UUID), `area`, `kind`, `name`, `displayName`, `root`, and `path`.
Names come from current accounts; deleted users are labeled “Deleted account”,
while missing groups use the recorded base name. Search matches the displayed
name or public ID, examining at most 500 bindings per request; an empty page
can have `next`. Pass `next`, a binding UUID, unchanged as `after`. Historical
bindings can share a public ID. Use `baseId` for an exact public-base lookup
or `bindingIds` for up to 50 comma-separated binding UUIDs. This read checks
current administrator rights on every page and never inventories or provisions
storage. The ordinary `/activity/bases` membership list is unchanged.

## Storage and administration

Provisioning, archiving, restoring, and retiring storage produce history.
Automatic provisioning names the person whose request required the storage,
with the system channel; automatic archiving names the system. Retries keep
the original actor and request context. The operation journal, history intent,
and exact allowed parent-folder creation options commit before storage changes.
Completion updates the journal, history, and security audit in one transaction.
A returned storage receipt can finish a retried operation. A folder appearing
at an ordinary create or restore destination cannot establish completion.

Adopting an existing storage binding writes its security audit in the same
transaction as the binding. Template creation, import, content or metadata
changes, removal, and access grants and revocations also commit their security
audit with the change. Configuration updates and resets do the same, without
putting credentials or configuration values in the audit event.

Creating or revoking a public link records one history entry per selected
top-level item and a security event in the transaction that changes the link.
Revoking a link still works when its creator has lost access to its original
folder. The recorded paths describe the original selection; they do not grant
access to the history reader. Repeating a revocation produces no second event.

The overall activity overview persistently explains that POSIX areas have no history when the person has both Cloud and POSIX bases, including while searching, loading or showing an ordinary load error. A POSIX-only overview, or a history-unavailable response, shows the single unavailable notice instead.

## Public-link and administrative reads

Files records administrative folder listings, downloads released to the
administrator, and version listings in history and the security audit before
returning the result. Ordinary signed-in listings, searches, previews, and
downloads do not create read-history events.

For public links, Files counts page views, released downloads, and failed
password attempts. Files counts a download when it issues permission to
download a file or archive. The count does not confirm that the visitor
received the data. For example, an S3 archive download can still fail if the
owner revokes the link before the visitor starts the transfer.
Internal share-management listing does not increment the public counters.

Only shortened networks are stored: IPv4 /24 and IPv6 /48. Browser names come
from a fixed family list, with no stored user-agent string. Each link and hour
keeps at most 100 distinct networks, then uses an overflow bucket. A network
is not a person. After 30 days, maintenance replaces those buckets with daily
counts without networks or browser families. Daily counts expire under the
configured history retention. One maintenance call handles at most 10,000
source rows across aggregation and deletion.

A definitive refusal of directory publication or a same-root move leaves the
original operation retryable. A missing response keeps it unresolved. Recursive
permanent deletion can remove part of a tree before failing, so its refusal is
not treated as proof that nothing changed. Existing unfinished operations from
before this rollout receive an adopted history entry with their original
actor and dates. An ordinary create or restore target, or a missing delete
source, cannot prove their completion; such operations remain unresolved.

## Trash, versions, and permanent deletion

The trash journal and its pending history entry are committed before Files creates
the internal trash directory or moves an item. Restoration has a separate entry.
A batch shares one batch ID, with one entry per selected top-level item. Completing
the journal and history is atomic; retries retain the original call context.

A missing source and the matching item at `trash/<uuid>` can confirm a trash
operation. The UUID belongs to that journal. This evidence assumes an external
writer has not reproduced that exact private target and snapshot. Restoration
uses an ordinary destination, so its appearance alone does not prove completion.
If its response or completion write is lost, the journal stays unresolved, even
when the file is visible at the intended location. Listing and retry do not repeat
the move or infer success from the destination.

Each version comment, restore, copy, and deletion gets an entry. A comment's saved
version carries `metadata.comment_activity`, leaving its content activity marker
intact. Maintenance checks both the version ID and marker before confirming the
comment. History stores an options fingerprint instead of copying comment text
or author names. Other version mutations need their successful response; a missing
version is not a deletion receipt, since pruning can also remove versions.

The file inspector and Activity send the revision they displayed when restoring a version in
place. Files compares it again under its publication lock and returns
`version_restore_changed` (409) if it changed; reload before retrying. This check
coordinates Cloud writes. Filegate does not provide a conditional restore, so
it cannot prevent a filesystem writer from changing the file between the check
and the restore.

Permanent deletion commits its intent with the operations journal. Success commits
the journal, history, and `filesv2.delete` audit event together. Version deletion
commits history with a `filesv2.version.delete` audit event. An audit failure leaves
the operation unresolved. A missing target after a lost delete response is not
proof of completion and never triggers another deletion.

After confirmed permanent deletion, an affected pending trash or restore journal
closes only when fresh storage reads confirm that both endpoints are absent.
A surviving endpoint or unavailable read keeps it open. Its unresolved history
becomes final `unclear` and becomes eligible for ordinary retention; earlier
terminal outcomes stay unchanged. Archived storage uses the linked archive's
location for these checks.

Retention preserves entries attached to an open trash or deletion journal. Older
journals adopt their stored actor with an unknown channel when first contacted.
Durable markers prevent terminal history from reappearing after its retention
period. Old journals without a known storage server remain unresolved.

## Upload reservations and direct writes

Files saves each upload reservation and its pending activity in one Postgres
transaction. All private, capability, and public inbox publication paths reuse
that reservation's activity. The guard binds session creation to the persisted
server, root, target, byte count, write options, and idempotency key; commit and
abort require its stored session ID. Each invocation permits one mutation and
renews the activity heartbeat while it runs.

A retained committed response finishes the upload and history together. Confirmed
abort or expiry records `not_done`. A `412` leaves the session open, and a missing
receipt never proves failure. Status, retry, lease, abort, and maintenance paths
all reconcile terminal receipts. Original request context and visitor attribution
survive recovery. Older journals are adopted with their stored person or link,
`via = 'unknown'`, and `detail.adopted = true`.

History belonging to an open upload reservation is retained even if it is final
and unclear. Closing the reservation makes it eligible for ordinary retention.
Direct document, template, byte creation, and Office writes have separate entries;
a lost response remains uncertain. A certain refusal records `failed`, including a
revision conflict when saving a document. The current Filegate Node
contract exposes no revision metadata that can prove these direct writes later.

Upload keys retain the exact spelling used by their journal and Filegate
idempotency key. The history's upload link is stored as text, including older
keys; the migration does not rekey existing reservations. New incoming content
carries its activity ID in Filegate metadata for later saved-version attribution.
Direct-write scopes also bind ownership, ACLs, publication conditions, and this
metadata marker to the persisted intent.

Contact observation never waits for a busy root publication lock. It leaves the read usable and defers due comparison work for one minute without spending a failed retry. Editor saves observe under their existing publish lock; upload start compares before reserving the target, and skips the comparison if the root is busy. Repeated healthy detail reads do not update comparison schedules before they are due. Storage and history-write failures retain their explicit error behavior.

The upload-start comparison describes the content at that contact. On a root without managed revision preconditions, an external change after the reservation and before commit may be overwritten without separate difference evidence; the open upload journal suppresses contact comparisons during that interval.
