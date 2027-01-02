# Mail operations

Read this reference for provider credential lifecycle, discovery, synchronization, repair, remote message changes, attachment delivery, and platform observability. Start with [Mail CLI](index.md) for normal mailbox setup and collaboration.

## Inspect mailbox health

Inspect aggregate backend state, including bindings, discovery generations, folder coverage, sync runs, hydration, commands, outbox, and search health:

```bash
cld --json mail status
cld --json mail mailbox wait --health active --timeout-seconds 300
```

`mailbox wait` stops early when the mailbox enters an incompatible failure health. A healthy command result does not replace checking the relevant durable command or sync run. `mail status` reports the mailbox's own health: its access, connection, and folder syncs. A message whose body failed to load does not change it; such messages are counted in the hydration line (`hydration.failed` under `--json`), and `mail repair hydration` retries them.

Mail records successful folder batches that changed mail or resolved an error; empty successful checks otherwise leave no history. A failed attempt stays failed when a retry completes the folder afterwards. `mail status` counts the failed runs that started in the last 24 hours (`sync.failedRuns` under `--json`), and `mail operator status` counts retained completed, failed, cancelled, and superseded (`stale_fence`) runs of the same 24 hours in `sync.states`; both also count runs that are still running. List retained runs, newest first, with their folder and error code; those started in the last 24 hours make up those counts:

```bash
cld mail sync runs --state failed
cld --json mail sync runs --state failed --limit 100 --cursor <next-cursor>
```

`--state` takes `running`, `completed`, `failed`, `cancelled`, or `stale_fence`; without it the list shows every state. A page holds up to 100 runs, 50 by default; pass the printed `nextCursor` for the next page. Mail keeps completed changed batches and error recoveries for 3 days, failures and other terminal runs for 30 days. Running rows remain. The list needs read access to the whole mailbox, like `mail status`. A later `completed` run of the same folder, even an empty batch, records recovery from a failure such as a dropped connection. After three days that recovery can disappear before its failure; check current mailbox health too. The same folder failing with the same code run after run, or the mailbox staying `degraded`, needs attention.

Mailbox admins can inspect the redacted operator view. Text output includes one
`Outbox:` line with the existing state counts, such as `290 scheduled, 1 sending`;
`--json` exposes the same counts under `queues.outbox`. These counts include all
outbox states, while `mail scheduled list` shows only visible sends still waiting:

```bash
cld --json mail operator status
```

Cloud super administrators can inspect all active mailboxes:

```bash
cld --json mail admin operations
```

These views intentionally omit provider secrets and message content.
`admin operations` shows `JMAP possible`, `JMAP not detected` or `JMAP unknown`
(`jmap: true | false | null` in JSON). Mail checks without credentials when you
add or change a connection or refresh its limits, never during background
rediscovery. A failed or unfinished check preserves the previous result for the
same IMAP host; a new host starts unknown. Limit refresh waits up to five seconds
for detection. `operator status --json` counts positive hints in
`connectors.capabilities.jmap`. Every mailbox still uses IMAP and SMTP.

## Recover mailbox access as a Cloud administrator

Cloud administrators can discover and inspect active mailboxes without first
having mailbox access. Use an id when a mailbox name is not unique:

```bash
cld --json mail admin mailbox list --query "Support" --limit 50
cld --json mail admin mailbox list --cursor <next-cursor> --limit 50
cld --json mail admin mailbox get <mailbox-id>
```

`admin mailbox list` accepts a limit from 1 to 100 and returns the server's
opaque next cursor in structured output. `admin mailbox get` returns one
redacted operations record. Neither command exposes provider secrets, messages,
attachments, or implicit mailbox-content access.

Inspect direct grants and resolve a user, group, or service account before
changing access:

```bash
cld --json mail admin mailbox access list <mailbox-id> --include-service-accounts
cld --json mail admin mailbox access search-principals "Support" --kind user,group,service_account
cld --json mail admin mailbox access grant <mailbox-id> --user person@example.com --permission admin
cld --json mail admin mailbox access set <mailbox-id> --group "Support Team" --permission write
cld --json mail admin mailbox access set <mailbox-id> --access-id <access-id> --permission admin
cld mail admin mailbox access revoke <mailbox-id> --access-id <access-id> --yes
```

`--scope mailbox|assigned` applies to both `access grant` and `access set`,
including the administrator commands above. Omit it on `set` to preserve the
current scope. Assigned access supports people, groups, and service accounts with `read` or `write`;
mailbox administration requires mailbox scope.

Permissions are `read`, `write`, and `admin`. `grant` creates a new direct
entry or renews one at rest (`atRest: true`) of your own service account. If the principal already has an
entry that counts, it fails with `409`; change that entry with `set`. `set` is
idempotent: with an access id it updates that entry. An entry at rest is renewed
only by the person who owns the account; for everybody else it stays at rest. With exactly one `--user`, `--group`, or `--service-account` it resolves
the principal and creates, renews, or updates the direct grant. `revoke` requires `--yes` and removes only the selected direct entry;
inherited access can still remain. Add a replacement administrator before
removing the last mailbox administrator.

## Choose the contact directory

Mail uses the built-in Contacts app for recipient suggestions and participant
contacts unless a Cloud administrator chooses another app. These commands use
the same server validation as **Administration > Mail > Contact directory**:

```bash
cld --json mail admin contact-directory show
cld --json mail admin contact-directory candidates --app crm
cld mail admin contact-directory set --app crm --suggest customer.suggest --resolve customer.match --no-read --no-books --no-create --yes
cld mail admin contact-directory reset --yes
```

`show` returns the stored mapping, the app name, whether it equals the Contacts
defaults, and `issues` that currently disable Mail features. `candidates`
lists the app's capabilities that are compatible with each function (`suggest`,
`resolve`, `read`, `listWritableBooks`, `create`).

`set` requires `--app` and `--yes`. With the current app, unset functions keep
their capability. With a new app, they start from the same proposal as the
dialog: the Contacts default ID when compatible, otherwise the only compatible
capability. `--no-read`, `--no-books`, and `--no-create` leave a function
unmapped; `--books` and `--create` work only together. Mail stores nothing
when a mapping is incompatible: the command exits with status 1 and prints each
field's issue, or the `{message, code, issues}` error body under `--json`.
`reset` restores the Contacts defaults and is validated the same way.

## Discover, replace, and revoke providers

Discover likely settings and inspect write-only provider records:

```bash
cld --json mail provider discover support@example.com
cld --json mail provider list
cld --json mail provider limits
cld --json mail binding list
```

`provider limits` shows the last mailbox quota reported through IMAP and the
maximum outgoing message size advertised through SMTP. Refresh one connection
when the cached observation is outdated:

```bash
cld --json mail provider limits refresh <connection-id>
```

These limits are optional provider capabilities. `unsupported` means the server
does not advertise the capability; `unavailable` means Mail could not obtain a
reliable value. Mail never invents a limit and does not block delivery from an
unknown or outdated observation.

Replace an existing credential atomically through stdin or a file:

```bash
cld --json mail provider replace <connection-id> \
  --name "Support provider" \
  --email support@example.com \
  --username support@example.com \
  --imap-host imap.example.com \
  --imap-port 993 \
  --imap-tls implicit \
  --smtp-host smtp.example.com \
  --smtp-port 587 \
  --smtp-tls starttls \
  --secret-stdin
```

Replacement requires every affected binding to be verified again:

```bash
cld --json mail binding verify <binding-id> --wait --timeout-seconds 300
```

Revoking a provider credential destroys the secret and revokes its bindings. It does not delete provider mail or mirrored Cloud data:

```bash
cld mail provider revoke <connection-id> --yes
```

Do not revoke credentials merely to pause synchronization. Use `cld mail configure --sync disabled`.

## Rediscover and synchronize

Rediscover namespaces, subscriptions, special-use roles, and effective folder rights for every active binding or one binding:

```bash
cld --json mail rediscover --wait --timeout-seconds 300
cld --json mail rediscover --binding <binding-id> --wait --timeout-seconds 300
```

Each attempt to rediscover or verify one binding, including provider verification, has five minutes to finish. The limit starts when a worker begins that binding, and a whole-mailbox rediscovery checks its bindings one after another, so a `--wait` of 300 seconds can expire first while the command keeps running. Mail cancels a longer attempt and releases the remote mailbox, so rediscovery of other mailboxes continues. An `active` or `degraded` binding becomes `degraded`, and `cld --json mail binding list` shows `Provider rediscovery did not finish within 300 seconds and was cancelled` as its `lastError`; a `pending` binding stays `pending`. The `mail rediscover` or `mail binding verify` command fails with the same message, and `mail operator status` lists it with the error code `PROVIDER_REDISCOVERY_TIMEOUT`. Background rediscovery retries the binding with backoff; the next successful attempt makes it active again. Repeated timeouts indicate a provider that accepts connections but does not complete verification or folder discovery. Discovery also checks the rights of each selectable folder with its own request, so an account with very many folders on a slow server can reach the limit on every attempt.

A rediscovery that cannot reach the provider at all, for example because the connection is refused or times out, or whose login fails only for now, leaves the binding's state unchanged and records only the error, as a failed folder sync does: the mailbox becomes `degraded` with the provider's message as its reason. Folder syncs and IMAP push keep trying, and the first sync that reaches the provider again resumes synchronization.

Rediscovery recognizes folders by their provider path. A folder whose old path is gone counts as renamed only when it is the only folder of its role with that `UIDVALIDITY` and its `UIDNEXT` and `HIGHESTMODSEQ` are not below what Mail last saw; it keeps its messages, cursor, and settings. Any other folder is new and synchronizes from the start, including one that shares its `UIDVALIDITY` with another folder, which some servers allow. IMAP folder listings carry no folder identity, so this is a heuristic: a new folder that the server gives a deleted folder's `UIDVALIDITY`, and whose counters have already passed the deleted folder's, is taken for that folder. If messages show up in the wrong folder after such a change, rebuild the folder as described below.

Queue a whole-mailbox sync or one canonical folder:

```bash
cld --json mail sync --wait --timeout-seconds 300
cld --json mail sync folder <folder-id> --wait --timeout-seconds 300
```

`--wait` waits until each queued folder holds the mail the provider had when you made the request, so mail delivered before it is in Mail when the command prints `finished`. On a server with CONDSTORE this includes read and flag changes made before the request; without CONDSTORE, Mail checks them in turns, so some arrive later. Older mail of a folder that is still importing and message bodies keep arriving afterwards. The sync command stays `executing` while it waits; under `--json`, `result.queued` is `true` for a folder and `result.queuedFolders` counts the folders of a mailbox. Through the API, a `sync_mailbox` or `sync_folder` command with `"wait": true` waits the same way. Each waited sync waits for its own request; Mail checks the waiting syncs of a mailbox together, once a second. Without `--wait` the command is confirmed as soon as its folder syncs are queued and prints `queued`, like **Sync now** in Mail settings, and `mail status` shows when a sync last completed (`sync.lastAt` under `--json`). A waited sync fails with `SYNC_FAILED` as soon as a folder's sync gave up after its retries, for example because no binding may read the folder any more, while the other folders go on syncing. It fails with `SYNC_TIMEOUT` when a folder did not finish within 10 minutes; synchronization then continues in the background. A folder that stopped on a message Mail cannot store tries again only after 15 minutes, so a request made in between waits for that attempt.

When the mailbox cannot synchronize, the command still ends `confirmed` and sets `result.reason`, for example `Mailbox transport is paused` or `Mailbox transport is unavailable: Provider credentials changed; verify the remote resource again`. If that is already the case when the command runs, it queues nothing and prints `not queued` with the reason; `--json` sets `result.queued` to `false` or `result.queuedFolders` to `0`. If the mailbox stops synchronizing while the command waits, for example because it was paused, the command prints `stopped` with the reason and keeps `result.queued` or `result.queuedFolders`. Resume synchronization, reconnect the account, or verify the binding again before you retry.

A sync imports message envelopes; Mail fetches the bodies afterwards, newest first, in batches of up to 20 messages from one folder. Mailboxes take turns: a mailbox with missing bodies holds one place in the shared body queue and returns to its end after each batch, and each Mail process downloads bodies for up to four mailboxes at the same time. A large first synchronization in one mailbox therefore delays new mail in another mailbox by at most one batch, not by its whole backlog. The mailbox's own provider work comes first, in the line described below: when a folder sync or command of the mailbox waits with an earlier place in that line than the body batch, usually one that started waiting shortly after the batch lined up, the batch ends after the body it is downloading, so new mail does not wait for the rest of the batch. The remaining bodies follow with the next batch. A batch that fails at the provider, for example on a lost connection, is not retried on its own; the mailbox's next sync that imports mail, or the scheduler within a minute, queues it again.

Mail does one provider operation at a time per provider mailbox. While both wait, commands such as moves, flag changes, sends, and draft saves take turns with the other provider work: after a turn of other work, a waiting command goes next, and after a command's turn, a waiting folder sync goes next. Waiting background work also goes next after a command's turn, unless the only waiting command is another of the mailbox's moves, flag changes, or folder commands, which share one place in line; then the background work waits for at most 30 seconds of those commands. A waiting command therefore waits for the running operation and at most one more folder sync or background batch, also on a mailbox with hundreds of folders that sync back to back, and a folder sync waits for at most one command turn, such as one set of moves. Among the other work, folder syncs and folder rediscovery go before background work: body downloads, draft imports, and sync batches that only continue importing older mail or recheck the folder's existing messages. A folder sync that still has new mail or flag changes to fetch stays a folder sync. A waiting operation keeps its place in line; folder syncs that start waiting after background work go first for at most 60 seconds, then the background work is next. A folder sync that continues with another batch lines up for it before it lets go of the provider, also when that batch is one a sync requested meanwhile; when no other folder waits, a command that asks in between waits for those batches for at most 30 seconds. Any other operation that finishes and asks again lines up anew. During a rolling update, Mail processes of the previous version do not record their turns, so these turns apply fully once every Mail process runs this version. Bodies that an automation waits for rank with commands. Waiting operations try again within five seconds; one that comes back late, for example because its queue is busy, is passed over until it is back and keeps its place. New mail therefore arrives with the next folder sync even while a bulk move of hundreds of messages is still running, and the move continues after the sync. A sync you queue by hand, or that the schedule or a new-mail notification queues, ranks as a folder sync, also for a folder that is still importing older mail: it joins that import, whose next batch checks for new mail first. A sync requested while a folder's last batch runs gets one more batch, because that batch may have checked the folder before the request. Mail that arrives while a folder imports a large amount of new mail is fetched right after that import, not with the next scheduled sync.

Sender verification also takes its turn in this line, as a command. When provider work holds the mailbox, Mail keeps the verification as a `verify_sender_identity` command, which `command list` shows like other commands, instead of refusing it with `PROVIDER_BUSY`. The command ends within 10 minutes. After an update, the first start of Mail allows the new command kind in the `commands_kind_check` constraint of `mail.commands` without reading the table. During a rolling update, Mail processes of the previous version leave such a command to updated processes, and a `cld` from before this change prints `Verified` for a verification that still waits, so update `cld` together with Mail.

Commands of one mailbox run one at a time, in the order Mail accepted them, also when two requests arrive at once; a command that waits for a retry lets the next ones go first. Moves are the exception that keeps a bulk move fast: queued moves from the same folder to the same destination run together in sets that end after about two seconds of work or 50 moves, whichever comes first, with one IMAP `UID MOVE` for all their messages, ahead of commands for other messages accepted between them. A message whose earlier change is still pending waits for it instead, and of several messages with the same Message-ID only one goes into a set, so each can be found on its own when a move's outcome is unclear. Each move keeps its own command, activity entry, and outcome, so a message the provider refuses to move ends as `needs_attention` while the rest of the set is confirmed. When the provider refuses part of a set without reporting where the other messages went, Mail looks for each of them in the destination before it confirms the move. Providers without `MOVE` get a copy, a `\Deleted` flag, and a `UID EXPUNGE` of exactly the moved messages, which needs `UIDPLUS`; without either extension Mail refuses the move with `SAFE_MOVE_UNSUPPORTED` before it changes anything. Without `UIDPLUS` the provider reports no new UIDs, so moved messages appear in the destination with its next folder sync. Each set takes one turn on the provider, and the moves it leaves out run with the next set, after a waiting folder sync, so a folder sync waits for at most one such set. When the provider limits requests while Mail checks a message, the command waits and retries before any change; after a change, Mail reconciles the outcome instead of reporting the message as missing. Each Mail process runs the commands of up to four mailboxes at the same time, so a long backlog in one mailbox does not hold back another mailbox's commands. Sends have their own queue. Sends, folder syncs, rediscovery, body downloads, and draft saves and imports each run up to four at a time per process as well, and only one of them works on a provider mailbox at once, so a provider that is slow or does not answer holds back its own mailbox, not every other mailbox.

When a folder sync, body download, rediscovery, command, or draft save or import fails because the mailbox's IMAP server did not answer before a timeout, for example a host that lets each connection attempt wait 15 seconds or a command whose reply never arrives, Mail pauses that mailbox's provider work for 15 seconds. Its waiting syncs, commands, sends, and other work do not connect and do not use one of their attempts; they check again every few seconds, so a pause that ends early takes effect within seconds. When the pause ends, the next operation in line tries the provider once. Each Mail process lets one mailbox at a time try a provider that timed out, so mailboxes whose servers stop answering, on one host or on several, hold at most one of the process's places with connection attempts that wait for their timeout, and other mailboxes keep syncing. Only the first timeout of each mailbox, before it pauses, holds a place of its own. When many mailboxes wait to try their providers again, each waits for its turn. If the attempt times out again, the next pause is twice as long, up to one minute, with up to a quarter added at random so that mailboxes of one host do not all ask at the same moment. A folder sync, body download, or rediscovery that completes ends the pause, and the next timeout pauses for 15 seconds again. IMAP push ends it too when it connects to the provider again, and so does a new connection saved in Mail settings once the provider answered its check, so the mailbox syncs at once instead of after the pause. A refused or dropped connection fails at once and does not pause the mailbox, and neither does an SMTP server that does not answer.

Each body has a retry budget of five attempts. A body whose fetch failed waits until the mailbox has no other missing bodies and is then retried about once a minute. When a fetch returns no message source, Mail first searches for the message in the provider's folder. A message the provider no longer lists uses one attempt and queues a reconciliation of the folder, which removes the deleted message. A message the provider keeps listing and answers without a source uses one attempt per fetch and fails with `MESSAGE_SOURCE_MISSING` after its budget, instead of holding back the mailbox's other bodies. A fetch the provider throttled, or whose check failed, uses no attempt and is retried later. A download that Mail could not finish because its process stopped, for example during a restart, uses one attempt as well. Mail notices it 15 to 30 minutes later and records it as a failed attempt with the error code `HYDRATION_INTERRUPTED`, so the reader shows that the body could not be synchronized until a retry fetches it; like any failed body, it waits for the mailbox's other missing bodies, which during a large first synchronization can take hours. When that was the last attempt, the body stays failed. The message still moves its conversation to **Needs action** like a loaded incoming message, unless a decision already covers it, such as an automation's Done for that message or a person's Done after it arrived.

A failed sync whose binding and credentials stay valid, such as a provider connection timeout, makes the mailbox `degraded` with the provider's message as its reason. Background sync and IMAP push keep running for that mailbox, and the next sync that completes, including one you queue, makes it active again without waiting for rediscovery; after a timeout, that sync runs once the pause described above ends. Authentication failures do not take this path: Mail rechecks the binding through rediscovery, and the account may need to be reconnected. A login that fails only for now is a connection failure, not an authentication failure: an IMAP server refuses it with `[UNAVAILABLE]`, `[INUSE]`, or `[LIMIT]`, or Gmail with `[ALERT] Too many simultaneous connections`, an SMTP server answers it with a `4xx` reply such as `454` or closes the connection with `421`, or the connection breaks before the server answers.

IMAP push keeps one IDLE connection per binding and holds NATS leases for it with a 60-second lifetime, renewed every 20 seconds. When NATS does not answer a renewal, for example during a short broker stall, Mail retries with backoff and keeps the connection open. It logs `IMAP push lease renewal recovered` once a renewal succeeds again. If no renewal succeeds within 50 seconds of the last one, or NATS answers that the lease could not be extended, for example because another process holds it, Mail closes the connection and logs `IMAP push listener stopped unexpectedly` with the code `IMAP_PUSH_LEASE_LOST`. The listener then restarts within about 15 seconds. A listener that is reconnecting during such a stall cannot take its leases and stops with `IMAP_PUSH_FAILED` and a NATS timeout in `error`; it restarts the same way. The log entry names the lease (`leader`, `permit`, or a scope such as `permit:mailbox`), the `reason` (`rejected` or `expired`), the time since the last successful renewal in `sinceLastExtensionMs`, and the last error. Other failures use the provider's code, or `IMAP_PUSH_FAILED` together with the provider's original code in `originalCode` and its message in `error`. A slow database delays only the listener's health record, not its lease renewals. New mail is not lost while a listener restarts: background sync still picks it up.

Use `--idempotency-key` when an external script may retry the same maintenance request.

## Repair projections

Rebuild a folder only after a confirmed `UIDVALIDITY` or remote identity change. The command retains message content but invalidates stale remote placements before resynchronizing:

```bash
cld --json mail repair folder <folder-id> --yes --wait --timeout-seconds 300
```

Retry messages whose body or attachment hydration exhausted its normal retry budget, or whose download a stopped Mail process left unfinished more than 15 minutes ago:

```bash
cld --json mail repair hydration --wait --timeout-seconds 300
```

A retried message that loads or fails again on its last attempt sets the work status again, so repair can move conversations whose newest incoming message still cannot load to **Needs action**.

Maintenance commands require mailbox `admin`. A folder repair is not a routine refresh; use normal sync for ordinary new mail.

## Find failed commands and page through history

`command list` returns an array of commands. Filter by `--state failed` or `--state needs_attention`; text output includes the error and a next-page hint when the page is full:

```bash
cld mail command list --state failed --limit 100
cld mail command list --state needs_attention --limit 100
cld mail command list --state failed --limit 100 --before <last-command-id>
cld --json mail command get <command-id>
```

Keep the same state filter while paging. `--before` is a command UUID visible to you in this mailbox. Pages run from newest to oldest, including commands created at the same instant. A missing or inaccessible anchor returns 404; an invalid UUID returns 400.

With mailbox admin access, choose recovery from the command's kind and state:

```bash
cld --json mail operator run reconcile --command <command-id> --wait
cld --json mail operator run retry --command <command-id> --wait
```

`reconcile` accepts only `ambiguous` or `needs_attention` provider effects: flag or message-state changes, moves, copies, deletes, folder creation, renaming, deletion or subscription changes, and sends. It reads provider evidence; do not blindly repeat an unclear action. `retry` accepts only `failed` provider-read maintenance (`sync_mailbox`, `sync_folder`, `discover_folders`, `verify_binding`, `rebuild_folder`, `hydrate_missing`) whose provider effect has not started. It cannot retry a failed move or send. An equivalent pending operator action makes either request ineligible.

## Run explicit operator actions

`operator run` exposes bounded durable actions without bypassing normal permission or idempotency checks:

```bash
cld --json mail operator run sync --wait
cld --json mail operator run rediscover --binding <binding-id> --wait
cld --json mail operator run hydrate --wait
cld --json mail operator run rebuild-search --wait
cld --json mail operator run rebuild-threads --wait
cld --json mail operator run sync-folder --folder <folder-id> --wait
cld --json mail operator run rebuild-folder --folder <folder-id> --wait
cld --json mail operator run reconcile --command <command-id> --wait
cld --json mail operator run retry --command <command-id> --wait
cld --json mail operator run cancel --command <command-id> --wait
```

`sync` and `sync-folder` with `--wait` wait like `mail sync --wait`. Use rebuild actions only after diagnostics show the corresponding projection is incomplete. `rebuild-threads` also removes copies of Mail's own drafts that an earlier synchronization imported as messages, for example from Gmail's All Mail. `reconcile`, `retry`, and `cancel` require the target durable command id.

## Observe storage

Cloud super administrators can inspect the last completed storage snapshot and queue a fresh reconciliation:

```bash
cld --json mail admin storage show
cld --json mail admin storage reconcile
```

Reconciliation runs asynchronously. `storage show` continues returning the previous completed snapshot until the new one finishes. The report separates mirrored messages, draft attachments, shared-link bytes, physical relation size, and physical blob size.

Choose the storage for Mail files with
`cld --profile "$PROFILE" admin settings set mail.storage_bucket --app mail --value '"default"' --yes`,
where the value is `default` or the ID of a connected bucket. This stores only
the setting. After activation, Mail keeps writing to the active bucket.

For the live file inventory, bucket configuration, transfer progress, failure counts
and sync history sizes, use `cld --profile "$PROFILE" --json mail admin storage objects`.
The separate `check` operation writes and removes a probe. Before `activate`,
upgrade and drain every Mail writer, confirm the bucket and rehearse a restore.
Restart all Mail processes after activation. Use `transfer --operation` with
`copy`, `pause`, `resume` or `verify` to control a background run.
Copying and verifying retain the original database blocks. See the operations
guide “Move Mail files to object storage” for the recovery boundary.

## Manage provider folders

Create, subscribe, rename, and safely delete empty provider folders. Every provider command is durable and rediscovery updates the canonical projection before confirmation:

```bash
cld --json mail folder create "Cloud Review" --wait
cld --json mail folder create "2026" --parent <folder-id> --wait
cld --json mail folder create "Provider only" --hide-in-sidebar --no-subscribe --wait
cld --json mail folder unsubscribe <folder-id> --wait
cld --json mail folder subscribe <folder-id> --wait
cld --json mail folder rename <folder-id> "Cloud Reviewed" --wait
cld --json mail folder delete <folder-id> --yes --wait
```

A folder's display decides where its mail appears in Cloud Mail, for everyone in the mailbox. It requires mailbox administration and does not subscribe, unsubscribe, delete, or stop synchronizing the provider folder:

```bash
cld --json mail folder display set folder_only <folder-id>
cld --json mail folder display set hidden <folder-id>
cld --json mail folder display set everywhere <folder-id>
```

- `everywhere` shows the folder's conversations in the folder, in All mail, and in the work views.
- `folder_only` keeps them inside the folder. They leave All mail, Needs action, Waiting, Later, Done, Unassigned, Recently active, the cross-mailbox overview, and their counts, but stay in Assigned to me, Send problems, search, and saved views.
- `hidden` does the same and also hides the folder in the sidebar.

Subfolders inherit the stricter of their own and their parent's display. A conversation leaves the views only when one of its messages lies in a `folder_only` or `hidden` folder and none lies in an `everywhere` folder; Sent, Drafts, Trash, Junk, and provider collections such as Gmail's All Mail, Important, and Starred do not count.

Use `cld --json mail folders` to inspect the canonical hierarchy, discovery state, provider subscription, and display; `DISPLAY` marks an inherited display. Shared or other-user folders remain part of this connected account. Commands fail closed when the current provider rights do not permit a requested create, rename, or delete.

For providers with missing or ambiguous special-use metadata, map a semantic role without renaming the provider folder:

```bash
cld --json mail folder role set archive <folder-id>
cld --json mail folder role clear archive
```

Supported roles are `sent`, `drafts`, `trash`, `archive`, and `junk`. Role changes affect how later Mail operations resolve semantic destinations.

Gmail has no `\Archive` folder. When a Gmail mailbox has no archive folder and no mapping, conversation archive moves the messages out of the source folder to `[Gmail]/All Mail` (`\All`), which removes that Gmail label, such as Inbox. A mapped archive folder always takes precedence. Other providers still fail with `No archive folder is configured` until you map one.

## Change one remote message

Use the public message `id` and source `folderId` from `message get` or `conversation messages`. The API resolves that exact active provider placement inside the mailbox; provider placement UUIDs are never public selectors. Additive commands preserve unrelated concurrent state:

```bash
cld --json mail message read <message-id> --folder <folder-id> --wait
cld --json mail message unread <message-id> --folder <folder-id> --wait
cld --json mail message star <message-id> --folder <folder-id> --wait
cld --json mail message unstar <message-id> --folder <folder-id> --wait
cld --json mail message keyword add \
  <message-id> \
  CloudReviewed \
  --folder <folder-id> \
  --wait
cld --json mail message keyword remove \
  <message-id> \
  CloudReviewed \
  --folder <folder-id> \
  --wait
```

The Mail UI calls the standard `\Flagged` state **Flag**. The message commands use `star` and `unstar` for that state, and the conversation commands use `flag` and `unflag`. All of them change only that flag and preserve unrelated provider flags.

`message flags` remains available as a low-level exact replacement for diagnostics. It replaces the complete provider flag set, so prefer additive commands for normal operation:

```bash
cld --json mail message flags \
  <message-id> \
  --folder <folder-id> \
  --flag "\\Seen" \
  --flag "\\Flagged"
```

Copy or move one remote placement:

```bash
cld --json mail message copy \
  <message-id> \
  --source <folder-id> \
  --destination <folder-id>
cld --json mail message move \
  <message-id> \
  --source <folder-id> \
  --destination <folder-id>
```

Remote deletion uses the provider's safe UID operation and requires confirmation:

```bash
cld mail message delete <message-id> --folder <folder-id> --yes
```

## Change a conversation in one folder

The everyday commands `archive`, `rm`, `mv`, `read`, `unread`, `flag`, and `unflag` in [Mail CLI](mail.md#triage-conversations) change every current message placement of a conversation in one source folder, the Inbox unless `--in` names another. Junk and provider keywords use the same model:

```bash
cld --json mail conversation junk <conversation-id> --wait
cld --json mail conversation not-spam <conversation-id> --wait
cld --json mail conversation keyword add <conversation-id> --keyword FollowUp --in "Support:Projekte / 2025" --wait
cld --json mail conversation keyword remove <conversation-id> --keyword FollowUp --wait
```

`conversation not-spam` acts on the Junk folder unless `--in` names another. Archive, Trash, Junk, and Inbox resolve through effective folder roles. The source folder matters because one conversation may have placements in several provider folders.

## Download attachments and create public links

Download a complete mirrored attachment or an explicit byte range:

```bash
cld --json mail attachment download <message-id> <attachment-id> --out attachment.bin
cld --json mail attachment download \
  <message-id> \
  <attachment-id> \
  --offset 0 \
  --length 1048576 \
  --out first-megabyte.bin
```

Create a revocable public link for a mirrored message attachment or draft attachment. Passwords are accepted only from stdin or a file:

```bash
cld --json mail attachment link create \
  <message-id> \
  <attachment-id> \
  --source message \
  --expires-at <ISO-timestamp> \
  --max-downloads 10
cld --json mail attachment link create \
  <draft-id> \
  <attachment-id> \
  --source draft \
  --password-stdin
cld --json mail attachment link list
cld mail attachment link revoke <link-id> --yes
```

Public links expose only the selected attachment and remain independent from mailbox access. Revoke links that should no longer work.

## Two-account smoke test

Use a unique marker for every run and keep both mailbox ids explicit:

1. Configure and verify mailbox A and mailbox B.
2. Send A to B with `--undo 0 --wait` and the marker in the exact subject.
3. Queue B sync and use `message wait` for the marker.
4. Read the message and its conversation with `show` and `cat`, then reply B to A with `reply <conversation-id>` and `send <draft-id> --undo 0 --wait`.
5. Queue A sync and verify that the reply appears in the same conversation.
6. Create a uniquely named provider folder, hide and show it in Cloud navigation, unsubscribe, resubscribe, rename, and delete it after confirming it is empty.
7. Test additive `read`, `flag`, and keyword state, and a role-based `archive`, using discovered folder paths.
8. Send a known attachment, download it from the receiving mailbox, and compare its bytes with the source.
9. Test Undo Send with a second marker and `command cancel`.

Do not automatically delete provider mail after the run. The marker keeps test messages easy to inspect or remove later with explicit approval.

## Command map

| Area | Commands |
| --- | --- |
| Health | `status`, `sync runs`, `mailbox wait`, `operator status`, `admin operations` |
| Access recovery | `admin mailbox list|get`, `admin mailbox access list|search-principals|grant|set|revoke` |
| Providers | `provider discover|list|add|replace|revoke`, `binding list|attach|verify`, `identity list|add|setup-default|configure|verify|disable`, `identity transport set|remove` |
| Maintenance | `sync`, `sync folder`, `rediscover`, `repair folder|hydration`, `operator run` |
| Storage | `admin storage show|reconcile|objects|check|activate|transfer` |
| Folders | `folders`, `folder create|rename|delete|subscribe|unsubscribe|show|hide`, `folder role set|clear` |
| Message state | `message flags|read|unread|star|unstar`, `message keyword add|remove`, `message copy|move|delete` |
| Conversation provider actions | `conversation read|unread|star|unstar|archive|trash|junk|move` |
| Attachments | `attachment download`, `attachment link create|list|revoke` |

For contact-directory changes, use `cld mail admin contact-directory set` to change
a provider and its capability IDs together. A single-key
`cld admin settings set --app mail` write validates the complete resulting mapping and rejects incomplete
combinations.

## Earlier conversations from a sender

```bash
cld --json mail conversation by-sender ada@example.test --mailbox Support --limit 5 --exclude CvB234
```

Returns `{ items, total }`: up to five newest conversations with an active
message from that exact From address, plus the total visible matches. `--exclude`
leaves the open conversation out of both. Assigned-only access filters both the
preview and total. Each JSON item includes its conversation permalink. Recipients
and matching subjects do not establish a sender match.
