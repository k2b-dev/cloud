---
title: Mail background database work
navTitle: Mail database work
section: Operations
order: 1162
description: Check Mail sync history growth, background cleanup and disk reuse.
tags: [mail, operations, database]
updated: 2026-12-30
---

# Mail background database work

Mail keeps successful sync batches that imported messages, queued draft work,
changed flags, removed placements or reset UID validity for **three days**.
This covers a weekend and the following incident-response day. Failed,
cancelled and stale-fence runs remain for **30 days**. Mail records a scan
start and the first successful recovery even when the provider has no new
mail. An IMAP folder or JMAP account remembers whether it needs recovery.
After an upgrade its first full commit checks older history once. A success
can then expire before the failure without reopening that incident.

A waiting `sync` command uses one current checkpoint per folder, independent
of history retention. Health views use the resource's last-sync time.
The current reservation lives on `mail.remote_resources` with the fence
and generation. The `mail.sync_activity` view combines it with earlier
history for the operator counts and `cld mail sync runs`. A newer claim
archives its predecessor as stale. Deleting a mailbox cancels its claim.
A quiet commit releases the reservation in the checkpoint transaction
without inserting, updating or deleting any history row. Recorded work
keeps timing, result, folder and counts. Only the current folder or account
holds a full cursor. Existing history expires on its normal schedule.

## Quiet checks and write rates

A quiet IMAP `STATUS` check ends before claiming a fence or recording a run.
This needs CONDSTORE, completed import, no flag walk or reconciliation under
way, a full reconciliation less than six hours old, and settled connection,
binding, resource and mailbox health. Freshness advances at most once a minute.
The Drafts folder, servers without CONDSTORE, recovery and waiting commands
take a full batch; only error recovery keeps a successful history row when empty.
Binding last use follows full commits. Folder checkpoints advance on those
commits; UID metadata and mailbox/connection health change only as needed.

Each minute the scheduler first looks into the mailboxes with folders that are
due, side by side and over one connection each. One command, `LIST-STATUS`, asks
the server for the state of all folders, and Mail compares it with what it has
stored. A look writes nothing except the time of the last sync, so it does not
take the mailbox's provider lease. A send, a move or an import never waits for a
look, and a look goes on while they work. A folder that is certainly unchanged is
done and writes nothing to NATS.

Then every other folder gets its `mail:sync-folder` job, which takes the lease. The
Inboxes of all mailboxes come first. A folder gets a job in these cases:

- The state on the server differs from the stored one, or Mail stored something
  during the look.
- The mail server asks for the folder, or a person asked for it in the last ten
  minutes. A refresh asks for all folders of the mailbox.
- It is the Drafts folder, which never counts as unchanged.
- A full reconciliation is due.
- The server refuses the folder.

All folders of a mailbox get a job, as if there were no looks, in these cases. Each
job costs about 15 entries a minute.

- The server does not offer `LIST-STATUS`, or has no `CONDSTORE`, without which no
  folder counts as unchanged. Mail knows this from the last verification of the
  connection, which runs every 15 minutes, and does not connect for a look.
- The server did not answer in time. All looks of a minute together end after
  0.8 seconds, because the folder jobs wait for them.
- Folder jobs of an earlier minute still wait.

In an installation with fewer than 500 synchronized folders, one mailbox can take the
looks away from all others. While any mailbox is behind, Mail looks into no mailbox at
all, and the folders of all mailboxes get jobs. A mailbox counts as behind when it got
through fewer folders in the minute before than are due now. There are two reasons for
that:

- **It is too slow for its folders.** It then needs the whole minute for its jobs.
  Examples are a server that answers slowly, or a mailbox with more than about 300
  folders on a server without `LIST-STATUS`. A mailbox that is always too slow keeps
  the number of entries high for all mailboxes.
- **It had few folders to check in the minute before,** for example right after
  somebody refreshed it. The scheduler leaves out folders that were just asked for,
  and afterwards the mailbox checks about twice as many folders each minute until it
  is back at all of them. This takes about five minutes for a mailbox with 40
  folders, and longer with more. New mail in the other mailboxes is not later
  because of it.

Looks come back as soon as no mailbox is behind, except into a refreshed mailbox, which
gets none for ten minutes. While a mailbox is behind, one minute in ten has looks all
the same, because folders that are too many for a minute of jobs can be few enough for
a look.

With 500 synchronized folders or more, Mail does not check whether a mailbox is behind.
A slow or refreshed mailbox then costs entries only for its own folders.

A jump in the number of entries therefore does not have to mean a slow server. After
a refresh it ends by itself. The other mailboxes get their looks back as soon as no
mailbox is behind. The refreshed mailbox gets none for ten minutes, whatever its number
of folders, because a person asked for all of them. The refresh also shows in the log
line `Mail folder sync activity`, which each process writes every ten active minutes:
`triggers.maintenance` counts one request for every folder of the refreshed mailbox.
The line names no mailbox, and it can come some minutes after the jump.

A look that fails marks no folder or mailbox as broken. The folder's own job
finds the failure and shows it. While a server that stopped answering is left
alone, no look asks it either. The first try afterwards is made by a folder job.

When looks run out of the 0.8 seconds, Mail logs `Mail ran out of time while it
looked into folders` at most once an hour for the whole installation. The next
line comes with the first minute after that hour in which looks run out of time
again. The line names no mailbox, address or folder:

- `mailboxes`, `unfinishedMailboxes` and `unfinishedFolders` count what that minute
  looked into and what it did not finish.
- `duringRead`, `duringServer` and `duringConfirm` say what the unfinished mailboxes
  were doing: reading what Mail has stored, waiting for the login and the answer of
  the mail server, or comparing the answer with the database. Mail had not begun
  with the rest.
- `slowestReadMs`, `slowestServerMs` and `slowestConfirmMs` are the longest times any
  mailbox took for each of these.

Many mailboxes in `duringServer` point to slow mail servers. Many in `duringRead` or
`duringConfirm`, or many not begun, point to a busy database or machine. The mail is
checked all the same, because the folder jobs do it. Only the number of entries in
NATS rises.

A look closes its connection before the folder jobs of its mailbox start. A mailbox
therefore needs two connections at most: one for push, and one for the look or the
work that holds the lease. When a send, a move or a push message starts its work
during a look, it connects beside the look. If the server then refuses the login for
now, for example at its limit of connections, Mail logs in again after 0.25 seconds
and once more after another 0.75 seconds before it reports the failure.

The Mail process that runs the minute's schedule looks into up to 50 mailboxes at
once. If it stops during the looks, the run comes again and takes the same folders:
within about five seconds, or 30 seconds after a crash.

The minute scheduler can ask for 60 checks per folder per hour. Push requests
and multi-batch imports add turns; request coalescing and provider pacing can
reduce them. Before empty-run suppression, 212 folders checked each minute
could record about 305,280 runs per day. A count of 9.13 million over exactly
30 days would mean about 304,333 per day or 12,681 per hour; a planner estimate
alone does not establish that age distribution.

Each process logs `Mail folder sync activity` every ten active minutes. It
counts requests by trigger and batches by outcome, including unchanged and
failed checks. To measure retained history per mailbox/folder/hour, set
`resource_id` in psql to the chosen remote resource UUID:

```sql
SELECT resource.mailbox_id, run.stats ->> 'folderId' AS folder_id,
       date_trunc('hour', run.started_at) AS hour, run.state, count(*)
FROM mail.sync_runs run
JOIN mail.remote_resources resource ON resource.id = run.remote_resource_id
WHERE run.remote_resource_id = :'resource_id'::uuid
  AND run.started_at >= now() - interval '24 hours'
GROUP BY resource.mailbox_id, run.stats ->> 'folderId',
         date_trunc('hour', run.started_at), run.state
ORDER BY hour, folder_id, run.state;
```

## Cleanup and upgrades

The first start after the upgrade that adds message address forms validates
a new rule on `mail.remote_message_refs` and `mail.draft_provider_snapshots`.
Mail reads both tables once before it finishes starting, then builds two
indexes in the background. Neither step blocks writes, so an older Mail
instance keeps synchronizing over IMAP while they run. Later starts skip both.

The folder-identity upgrade builds two small indexes on
`mail.binding_folder_refs` in the background, then replaces the old path
uniqueness rule once both indexes are valid. Index construction permits
writes; the final rule change uses a short lock wait and retries on a later
start if the table is busy.

`mail:runtime-history-cleanup` runs every minute while the Mail scheduler
worker runs. Each pass gives successful runs, other terminal runs, automation
logs and workflow ordering a separate 1.25-second share of a five-second work
budget. Unused time then goes to sync sources still returning full batches,
with at most 100 batches of 1,000 rows per source over the entire pass. Every
batch has its own transaction, a statement deadline and a lock wait of at most 250 ms.
Locked rows are skipped. An auxiliary-table failure cannot roll back committed
sync-history cleanup; it is logged and reported to the scheduler.

Partial age/order indexes cover the two sync states separately. Automation
logs use `(created_at, id)`; workflow ordering uses `(expires_at, event_id)`.
Deletion targets the already locked tuple locations, so a generic prepared
plan cannot replace the bounded delete with a hash join over the whole heap.

The upgrade adds one nullable folder checkpoint column. It builds the four
cleanup indexes with `CREATE INDEX CONCURRENTLY` after startup, using Mail's
existing index-build lease. Busy or failed builds are retried by subsequent
minute passes. The smaller auxiliary indexes build first. Sync-history cleanup
waits for its matching index to be valid; auxiliary cleanup continues with
bounded statements even before its new indexes exist. No startup migration
deletes the backlog or waits for these index builds. Fresh installations use
the same four retention indexes; the obsolete combined terminal index is no
longer created.

During the short deployment window with mixed Mail versions, a waiting
`sync --wait` can time out because an older process does not write the new
folder checkpoint. Synchronization continues without data loss; retry the
command after the deployment finishes.

The earlier age/order sync index existed in fresh-install SQL but was missing
from upgrade additions. The old hourly worker also shared a transaction and
five seconds across all three tables, and only checked its deadline between
batches. An index missing on an upgraded installation could therefore cause
repeated heap scans and long transactions.

Look for `Mail runtime history cleanup`: after deletions or errors it reports
committed row counts per table, duration and `rowsPerMinute` (the pass's rate,
normalized to one minute). Empty, healthy passes are silent. A budget warning
means that source used its turn; a sync source with full committed batches can
borrow spare time in the same pass, and the next minute retries any remainder.
An index warning means its background build is still needed. Check
`pg_stat_progress_create_index` and `pg_index.indisvalid` to distinguish an
active build from a failed one. Repeated errors or no cleanup logs despite
expired rows require checking scheduler registration and worker health in the
operator view. Code registration alone does not prove a job ran on a particular
installation.

In an isolated PostgreSQL fixture limited to one CPU, 40,001 expired runs
drained in 41 sync-delete batches over 11 passes in about 2.1 seconds. This is a small,
warm fixture, not a throughput promise for a 17 GB heap. Measure committed
rows/minute on the target: backlog falls only when deletion exceeds arrivals
into the expired set. The old theoretical ceiling was 2.4 million sync rows/day;
the new ceiling is 144 million/day per sync state, with the time budget normally
binding first.

## Reuse or reclaim disk space

Run `cld --profile "$PROFILE" --json mail admin storage objects` to compare
`syncHistoryBytes`, `syncIndexBytes`, `syncActive` and `syncOverdue` with
the [file inventory](/en/docs/operations/mail-object-storage). For an index
breakdown, run this read-only query on the Mail database.

```sql
SELECT indexrelid::regclass AS name, pg_relation_size(indexrelid) AS bytes,
       idx_scan AS scans_since_reset
FROM pg_stat_user_indexes
WHERE relid = 'mail.sync_runs'::regclass
ORDER BY bytes DESC;
```

On an older installation, check for `sync_runs_terminal_retention_idx`
alongside the current indexes. A low scan count can reflect a statistics
reset. Verify the definitions and query plans before retiring any index.
For an inflated index, consider `REINDEX INDEX CONCURRENTLY` with space for
another copy. Rebuilding an index cannot shrink the table itself.

Deletes make rows dead; the relation file can remain large. Autovacuum, or a
separately scheduled ordinary `VACUUM (ANALYZE) mail.sync_runs`, makes that
space reusable and refreshes planner statistics. Ordinary vacuum usually
keeps the existing file allocation.

To return substantial space to the filesystem, plan `VACUUM FULL` or
`pg_repack` separately with backups, disk headroom and a maintenance window.
`VACUUM FULL` rewrites the table under an `ACCESS EXCLUSIVE` lock and blocks
readers and writers. `pg_repack` requires its extension/tooling, additional
disk space and brief exclusive locks; check its prerequisites for the operator's
PostgreSQL version. Mail never runs `VACUUM FULL` automatically.

## Related history stores

| Store | Current cleanup |
| --- | --- |
| `mail.automation_log` | The minute Mail worker, after 30 days; rows linked to a resumable workflow remain. |
| `mail.workflow_effect_order`, `workflow_effect_claim` | The same worker removes old ordering rows after the audit window; pending dispatch or active sibling runs keep the ordering. Claims cascade with ordering. |
| `logging.entries` | Core queues cleanup every five minutes; default age 30 days, 10,000-row batches and a bounded pass. |
| `logging.trace_spans`, `trace_events`, `run_minutes` | The same Core job removes completed rows by age (default 30 days) in batches. A second Core job, `app:traces:size`, checks the size limit (default 1 GiB) once an hour. Open spans remain; events cascade with spans. |
| `workflows.event`, `event_delivery` | Core sweeps at startup and every six hours: after 30 days from dispatch/failure, clear payloads and delete deliveries in batches; preserve slim cause/deduplication rows and resumable work. |
| `workflows.run`, `step_outcome` | No automatic age cleanup for execution payloads; workflow deletion cascades. Follow-up: [execution payload retention #3150](https://github.com/k2b-dev/cloud/issues/3150). |
| Pulse samples, events, state changes, rollups | Nightly `pulse:retention` at 03:17 UTC advances through bases in jobs; raw metric partitions drop only after all rows expire and replay/checkpoint guards permit it. ClickHouse TTL handles events, state changes, rollups and sensitive fields. Defaults: raw 30 days, rollups 365 days, sensitive fields 24 hours. Current states are durable state. |

Only the Mail cleanup had the confirmed missing/mismatched age-index and
shared-transaction problem addressed here. Other stores keep their own
retention and provenance contracts.
