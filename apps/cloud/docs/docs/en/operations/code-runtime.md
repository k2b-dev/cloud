---
title: Operate Code requests
navTitle: Code requests
section: Operations
order: 920
description: Size and diagnose Code route requests in the shared runner pool.
tags: [code, runner, limits]
updated: 2027-01-02
---

# Operate Code requests

Code routes run through Core and the shared runner pool. They have an
eight-second deadline including queueing, capped further by
`core.code.wall_clock_ms`. Existing `core.code.runner_slots`,
`core.code.concurrency_per_code`, `core.code.concurrency_per_owner` and
per-run capability call limits apply. Admission refuses excess work with 503;
there is no unbounded HTTP queue and no automatic request replay after failure.

Private scripted POST routes also accept a single binary upload. Deploy
Core, the Code checker and runners together before activating versions that use
[page uploads](/en/docs/platform/code-files-and-pages#send-a-file-to-a-processing-service).
Core transfers the body through the existing run file channel and buffers up to
8 MiB per active upload, also bounded by `core.code.file_bytes`. The usual
interactive deadline, admission, network approvals and call budgets apply.
No new storage or migration is required. Before rolling back, switch affected
pages to a version without uploads and drain active requests. Deleting a Code
does not remove data already sent to a processor.

The HTTP contract limits text bodies to 8 KiB, public bodies to 4 KiB and responses
to 128 KiB. Public routes share 20 requests per minute per client network and
per Code across Core replicas, enforced through Valkey. A 429 response carries
`Retry-After`. Unsupported body content types return 415; oversized bodies
return 413, including streamed requests.

Use the Code page's route entrypoints and Runs to inspect outcomes, queue and
execution timestamps, and capability refusals. Request input and output are
cleared when the waiting request ends. Capability calls retain the existing
Code audit and retention contract. A client disconnect cancels admission or
fences the current lease; it does not roll back committed domain effects.
Do not blindly retry a failed POST: read the domain state first and use the
capability's idempotency contract when repeating an intended effect.

Core declares `/code` in the gateway registry and checks each path against the
active version's manifest. Sign-in is required unless that exact matched route
was reviewed as public. Public responses contain only the data that Code
returns. Public routes never use visitor session authority, CSRF tokens or
an anonymous binding cookie; public forms omit the token. Non-public mutations
still require a session-bound CSRF token. Incoming request headers and cookies
are not forwarded to Code. R1 webhooks use ordinary public POST routes without
signature verification; handlers take an ID, read its state back with bound
secret HTTP, then act ([example](/en/docs/platform/code-sdk#webhooks-without-signature-verification)).
Keep the shared runner, NATS, Postgres and Valkey healthy; request
capacity competes with scheduled runs and authoring checks.

Host navigation can read a resource's Code pages through
[`core.code.owner.pages`](/en/docs/platform/code-page#list-a-resources-code-pages).
Deploy Core and host applications from the same release before consuming this
query. It reads checked metadata and the owner's current read permission
without using a runner slot. Every member who may read the owner receives the
page links (title and path), also without Code rights; before, only people
with Code rights did. Core stores the validated page derivation with each immutable
version, including the derivation format version. Missing or outdated derivations
are backfilled automatically, active versions first, one manifest per committed
batch without a delay between batches. Once empty, the background sweep retries
every minute for rolling deployments; no operator action is needed. Until a version is backfilled,
both owner navigation and the managed overview hide its pages. Invalid manifests
remain hidden. A host should read it
once per request and offer reload when Core or the owner provider is unavailable.

A page response is HTML, at most 128 KiB, in the same runner response budget.
Core never serves it as a document of the Cloud origin: it puts the HTML into a
sandboxed `srcdoc` frame (`allow-scripts allow-forms`, no `allow-same-origin`, no `allow-modals`)
with a policy that allows no network. The frame sits in a script-free wrapper
document whose only policy is `frame-src 'none'`, so the frame cannot navigate
anywhere, and a blocked navigation sends no request. The Cloud page's own
frames, such as the side panel, stay outside that wrapper. A reverse proxy that adds its own `Content-Security-Policy` to Cloud
pages also applies it inside the frame; keep `script-src 'unsafe-inline'`
possible there, or Code pages lose their scripts. Core builds the native
HTML stylesheet and optional Web Components with its page kit. Serve the
content-hashed CSS and JavaScript files under `/public/code-kit/` with their
original MIME types and public CORS headers. A page using the components
also needs the specific script URL in its frame policy. Keep the manifest
and assets from the same Core build together. Page HTML and visitor
identities are transient; the retained run records the outcome and timings.

## Mail capability compatibility

Deploy Mail and its capability consumers from the same release. R1 names the
text readers `mail.message.content.read` and `mail.attachment.text.read`;
`mail.attachment.content.read` opens the original file as a stream. Refresh
generated SDKs and resubmit preview Code after upgrading. There are no aliases
for the previous text-reader names; update external capability clients as
described in [Deprecations](/en/docs/reference/deprecations-and-migrations#code-sdk-declarations-are-simpler).

## Spaces task automation

Spaces task creation and updates declare an explicit `silent: "shared"`
Action policy. This lets an approved Code version run those operations under
its version mandate and the target's current access grant. It does not change
chat's first confirmation or remembered Space scope. Calls that require their
own confirmation, deletes, sends, and Actions with `unattended: false` remain
blocked unattended. Deploy the updated Spaces declaration with the platform;
legacy `approval: "rememberable"` alone does not admit a Code Action.

## Private secret entry from Assistant

Deploy Core and Assistant from the same release to use `code_secret` with
`target: { code, pathPrefix }`. Core's normal startup migration adds open secret
requests to the existing waiting-list invalidations. No new runner setting,
secret store or lease is required. Existing personal chat secrets continue to
use Assistant storage; automation secrets use Core's editor-only capability.
See [Code secrets](/en/docs/platform/code-secrets#ask-for-private-entry-in-gustav).

## Schedule and result delivery compatibility

Code schedules use one declaration, `{ cron | at, timeZone?, name?, title? }`.
When `timeZone` is omitted, Core uses the instance setting `app.timezone`
(default `Europe/Berlin`). Existing checked schedules without a zone inherit
that setting too. Changing it changes future ticks of those schedules; use an
explicit IANA zone when a schedule must keep its own wall-clock time.
Handlers receive `{ runId, scheduledAt, input }`; retry attempts keep the same
run ID and original scheduled instant. Action idempotency keys have the same
principal/capability scope across runs for at least 24 hours, including chat delivery
and chat turns. Include the intended occurrence in keys for recurring effects.
Old Assistant routines are retired; rebuild them as Code.

All non-public Code routes now admit every signed-in person, including routes
owned by a person. Handlers restrict access through the explicit `c.user`
identity before reading or changing data. SDK calls retain the Code account's
grants. Public routes always receive `c.user === null`. Previously checked non-public page bundles fail closed with 503 after this SDK update until they are resubmitted; schedule old page versions for resubmission before upgrading a development stack. Resubmit old sources
using `c.user.groups` or `provider`: the supported fields are `id`, `username`,
`groupIds`, `groupNames`, `kind` and `name`.

## Rebuild scheduled Assistant routines

Rebuild an open-ended routine as personal Code with `app.schedule` and
`core.ai.chat.send`, preserving its prompt, destination and explicit time zone.
Use `{ at, timeZone }` for one-time work and `{ cron, timeZone }` for recurring
work. Export definitions on the old release before upgrading. The upgrade stops
all old routines; it does not activate replacements. Ask Gustav to rebuild and
review the new Code, then enable its schedule. See
[Routines became Code](/en/docs/operations/routines-to-code).

The replacement starts a normal turn in the owner's chat. Required approvals
wait there and the Code run ends promptly; this differs from routines that
refuse tools that require approval. Each provider call uses the owner's
normal Assistant allowance and the daily limits for the Code and its owner.
All amounts use the installation's accounting unit. A request can start with
any positive balance. Calls in progress can exceed it. The next request
checks the new total. The attempt limit for `core.ai.generate` and
`core.ai.decide` is separate. Loop and step limits still apply. See the
[capability contract](/en/docs/platform/capabilities#write-to-a-gustav-chat)
for states, budget codes and a cost example. Bounded text tasks can keep
`core.ai.generate` instead of starting a tool-using turn.

Send currently retains its accepted-message state in `ai.queued_messages`;
ordinary chat messages and turns retain their own history. Keep the normal AI worker and sweep running so committed queued turns
recover after a failed wake-up. A waiting turn appears in the chat and remains
subject to its normal wait and execution limits.

A personal Code using `chat.send` needs a chat even before its first binding.
Its owner can recover from the Code page or Waiting for you. A version that
also creates chats with `ai.chat.create` writes to the chats it creates, so it
is not reported as missing a chat; should it still send to its bound chat
without one, that run fails with `chat_unbound`. A binding change
during send admission returns `chat_busy` (409) without queuing a message;
retry with the same idempotency key to use the current chat. Messages already
queued keep their destination. This requires no additional configuration.

## File transfers

Core now transfers a Code FileRef directly between capability providers.
The additive `code.file_redemptions` table holds only spent-reference digests,
scoped to each run and removed by existing run retention. No new service or
configuration is needed. Each source read at redemption uses the ordinary
per-run call budget; binary bodies do not use the JSON bridge budget.

A failed import attempt spends its FileRef. Inspect the destination's domain
receipt and the run's calls before recovery. Read a fresh reference and keep
the intended import's business idempotency key. Expired references and references
from another attempt cannot be resumed. Providers remain responsible for
reclaiming abandoned upload reservations. Cancellation does not undo a
publication already committed by the receiving application.

## Middleware in checked Code

The generated SDK supports `app.use()` for HTTP routes registered after it.
Keep Core, checker and runner images on the same release, and pull the current
SDK before checking sources that use middleware. Existing checked versions
continue using their bundled SDK. Middleware adds no policy classification;
its SDK calls use the version's ordinary declared capabilities and the Code
account's current grants. Request variables remain transient, per request.
See [Middleware and request variables](/en/docs/platform/code-sdk#middleware-and-request-variables).

## Event place compatibility

`app.on(handle, event, handler)` can subscribe to a readable place in another
app. Existing mailbox handlers without a handle keep their owner and
entrypoint names. Activation checks the executing account's read access;
every Runner attempt repeats that check. Withdrawn access leaves a visible
`resource_access_revoked` delivery or run and sends no event to the Runner.
Restore the share before using Retry delivery or Run again. An unavailable
readability provider prevents execution and follows the existing recovery
budget.

The generic event-place readability query is generated from the ordinary Type
reader when the application has no explicit batch-readable hook. Deploy the
publisher apps with the same platform release before activating new event
places; an older app manifest may not yet expose this query.

`core.code.event_backlog` also bounds active registrations per Code; no new
transport or queue is installed. Handlers at one place share ordered admission
and execution even when they react to different event types. Catch-up uses
the same saved snapshots and checkpoints as Mail, only for events whose
publisher declares a catch-up reader. See [Code runs](/en/docs/platform/code-runs#understand-event-deliveries).

## Temporary generated files

Deploy Core and the platform together before authoring Code with `pdf`,
`sheet`, `finance` or `chart` helpers. They use versioned `core.file.*.v1` read
Queries; older stored Code versions continue using their checked SDK. PDF
generation uses Core's existing Gotenberg configuration. Generated-file cache
entries use encrypted, expiring Valkey values: at most 50 MiB per file and 250 MiB
per run, with at most 64 generation attempts. Calls outside Code share these
limits per principal for ten minutes. These are output byte limits; Valkey
capacity must also cover encryption and encoding overhead. Valkey loss or
expiry makes an unspent reference unavailable; the run fails visibly. It never changes a
destination Action's receipt or proves that an earlier transfer failed.

Deploy Core and the platform together to add `core.file.text.fromText.v1`, the
`core.file.text.from-text.v1` Query. It encodes valid Unicode text as UTF-8 and
returns the same single-use FileRefs as the other generators; it needs no
renderer or new configuration. Accepted types are `text/plain`, `text/csv`, `text/markdown`,
`application/xml` and `application/json`, each with optional `charset=utf-8`.
The full input uses the existing 256 KiB capability request budget; lasting
Code also applies `core.code.payload_bytes`, at most 32 KiB per normalized
call including JSON formatting and operation metadata. Refresh the SDK and
resubmit Code before using the helper. Its optional shorthand `files.fromText`
is absent whenever an app owns the `files` export in the checking person's SDK.
Use the Core path in shared projects.

The text is retained in the run's call log like any Query input. The encrypted,
expiring cache does not remove that retained input. See
[Generate a file](/en/docs/platform/code-sdk#generate-a-file).

Deploy Assistant's `chat.file.read.v1` capability before chat Code uses an
attachment as a FileRef. It rechecks the person's access to the chat at
redemption. No new environment variables, storage bucket or public file URL
is required.

Deploy Files and Mail with their FileRef receiving Actions before using chat
attachments with those destinations: `filesv2.file.save.v1` and
`mail.draft.attachment.import.v1`. Mail's ordinary schema update adds the
reservation's expected revision and one-time write claim to existing draft
uploads; keep the existing upload cleanup running. No new service or
configuration is needed. Files keeps its upload quota, collision, versioning
and confirmation rules; Mail keeps its
draft-write policy and never sends as part of attachment import.

## ZIP files in chat Code Mode

One-off Assistant scripts can use `cloud.zip.open(file)` to list entries and
read their bytes (`read(name)`) or UTF-8 text (`text(name)`).
`cloud.zip.create([{name,data}], "files.zip")` returns a ZIP `File` for the
existing `cloud.download`, `code_export` and `present` flow. CAMT parsing is
available through `cloud.finance.camt.parse`, backed by `@k2b/stdlib/finance` (camt.052.001.08 only).
Read the Assistant code-mode ZIP reference for bank-report and download scripts.

The ZIP SDK retains the 50 MiB chat-file ceiling. Expanded data is limited to
16 MiB per archive, the smaller of the existing chat-file and runtime-data
budgets, with 64 entries matching the runner input-path ceiling. Each entry
may expand at most 64:1: one 16 MiB expanded-data budget per 256 KiB
bridge-sized compressed input. These SDK ceilings cannot be raised by scripts.
The runner's memory, wall-clock and bridge limits still apply; selected input files and captured outputs
include base64 and envelope overhead in the 256 KiB bridge limit. Actual
`code_run` binary transfers are therefore below 192 KiB (about 190 KiB after
envelope overhead). Larger archives may be attached to chat but must be split
locally before loading into a run.

No service, setting or dependency is added. ZIP creation uses the installed
stdlib writer; extraction uses bounded native decompression streams in the
runner. Archive paths never reach a filesystem. Encrypted, multipart and ZIP64
archives, symlinks, duplicate names and unsafe paths are refused. Declared
size and ratio limits are checked before extraction, and actual output is
bounded while reading.

## Upgrade chat writing to send

This release replaces `ai.chat.run`, `ai.chat.run.read`, `ai.chat.deliver` and
`ai.chat.message` with `ai.chat.send` and message snapshots in `ai.chat.read`.
The removal of `ai.chat.message`, published in `cloud-v0.10.0`, belongs to the
release-wide breaking Code migration (#3010). Rebuild and review callers with
the new input, review and result contracts; there are no compatibility aliases.

Chat-to-chat messages that the previous release accepted but had not delivered
are not carried over. The upgrade marks each pending `ai.inter_chat_messages`
row `failed` with a reason that asks to send it again; its text stays readable.
To deliver them instead, let the previous release finish them first:

```sql
SELECT count(*) AS pending FROM ai.inter_chat_messages WHERE status = 'pending';
```

Idempotency keys change scope. `ai.chat.run` matched a key within one Code run;
`ai.chat.send` matches it per person for 24 hours, like every Action key. A Code
that reused one key in every run, such as `daily-briefing`, now replays the
first message for 24 hours instead of starting a new one. Include the
occurrence in the key, for example the scheduled time.

Automation sends now have 32 waiting places per chat, separate from the person's
20 composer places, with one place per source Code or source chat. A refusal at
start is final for that message and releases its place; re-enabling Code does
not restart it. Code messages also expire when their accepted budget day ends,
even behind a blocked queue head. Use the read Query to inspect the reason and
a new occurrence key for a later scheduled attempt.

The migration creates durable send receipts and backfills accepted messages
that still carry their send metadata. A replay keeps the original destination
after a chat-binding change or queue removal. Deploy Core and the platform
library together so queue promotion uses Core's current admission policy.

Back up the
database before upgrading. The migration
removes `code.chat_deliveries`, its recovery path, `code.chat_runs` and old
`meta.codeDelivery` markers. Existing message text stays readable. Send uses
the normal turn-completion notification path. Rollback requires the pre-upgrade
database backup together with its matching application release.

Chat-send receipts are retained for the owner's account lifetime as admission evidence and
status references, including after queue removal or chat deletion. The 24-hour key window does
not limit receipt retention. The legacy queue backfill runs once; the immutable receipt trigger is created in
the same transaction as the backfill and marks completion.

Unknown queued-chat start errors remain pending with `dispatch_failed`, visible to the person
and removable. Recovery attempts are at least 15 seconds apart and reuse the existing 30-minute
queued-turn start deadline, measured from acceptance; pending Code messages can expire earlier
at their budget-day end. If an entry is already older than 30 minutes at its first unknown
failure, that is its only start attempt: the next due sweep marks it finally failed with
visible `dispatch_failed`. Lock contention and transaction retries leave the entry unchanged
and do not count as unknown failures. Final refusals retain their original reason through later expiry and
archiving, and automation refusals discard input, context and attachments.

## Route page metadata

Newly checked Code versions record `route.page` as display evidence for the
Code page's Open action. Existing versions remain valid without this optional
field and need no migration or recheck. Keep checker and Core on the same
release so newly submitted manifests preserve the field. This metadata does
not change route admission or permissions.

Code page-link projections preserve declared titles and neutral route metadata
(`path`, `isRoot`); callers provide localized fallback titles. Link selection
uses the same first matching GET route as hosting, including earlier public
or parameter routes. Unknown checker page evidence retains the private
literal GET/ALL fallback. Live run identity reads use the existing authorized
metadata list in coalesced snapshots; live events remain payload-free.

## Newest run per automation and run hints

Core's Code migration adds the partial index `runs_entrypoint_latest` on
`code.runs(code_id, entrypoint, created_at DESC)` for runs that are neither
skipped nor cancelled. `code.automation.list` reads each automation's newest
result through it, one index step per automation, whatever the run history.
Core builds the index after its last startup migration with `CREATE INDEX CONCURRENTLY`,
in the background and outside any transaction: startup does not wait for it,
and run writes go on while it builds. One replica builds it at a time; a build
another replica runs is left alone. An invalid leftover of an interrupted build
is dropped and built again on the next start. Until the index is valid the list
answers without it, only slower on a long run history. A long transaction, such
as a nightly dump, can hold the build back; the log names the
"newest run per automation" index when it was built or could not be.

The run trigger's `code.run` hint now also carries the run's `entrypoint` and
`createdAt`. Pages of the same release read both; hints already in the outbox
without them stay valid. The run trigger is replaced when Core starts.

## Personal Code chat bindings

Core's additive Code migration adds a nullable chat UUID and binding revision.
It requires no AI schema or foreign key; a check keeps bindings on personal
Code. `chat.send` uses the ordinary chat handle with the
reserved ID `bound-chat`. Core resolves it inside Send for each personal Code
call; the runner lease carries no chat ID. Missing bound chats appear as
`chat_missing` in attention and fail with `chat_unavailable` during resolution. Explicit chat
handles return `NOT_FOUND` (404) for missing, archived or foreign chats.
For a missing bound chat, restore it or have the personal Code owner choose
another active chat through
[`code.chat_binding.set`](/en/docs/platform/code-data-model#choose-a-personal-codes-chat).
A chat of a shared agent cannot be chosen: the owner gets `FORBIDDEN` with the
rule. Code that names such a chat by its ID fails with `chat_of_shared_agent`
(403). No grant changes this. The Code needs a chat of an agent that belongs to
its owner alone.

## Scheduled chat messages

Core also registers the minute-based Gustav alarm scan with the existing AI
maintenance scheduler. It requires the same Postgres, NATS and Valkey services
as chat execution. No per-alarm scheduler stream or new operator setting is
needed. Alarm turns share Code's per-source and per-owner daily reference
limits; owner counters include both. Existing Code budget settings therefore
also cap scheduled chat messages. See [Chat alarms](/en/docs/ai/chat-alarms) for
limits, queue holds, archive behavior and recovery after downtime.

## Managed Code overview fields

The managed Code overview also returns each admitted Code's `waitingVersion`
(number or null), up to five active page title/link pairs in `pages`, and
`pageCount`. The whole response fits the 256 KiB transport budget; wide metadata
can shorten a page, with the remaining Codes available through its cursor.
The extra fields use the existing candidate statement; they add no SQL or
owner-provider calls per batch.

Scripts write larger files with `core.file.text.fromPieces.v1` and
`core.file.sheet.rowsToCsv.v1`. Deploy Core, the platform, the Assistant and the
runner together to add them. The runner sends pieces of at most 64 KiB to Core,
which encrypts each one and keeps it in Valkey. The limits above count what is
written. One run holds up to 250 MiB of content. Encrypted and encoded, it takes
about 2.7 times that space in Valkey, like the other generated files. Pieces are
not calls. `core.code.calls_per_run` and `core.code.payload_bytes` do not apply
to them, and they are not in the call log.

Core removes the pieces of a run when an attempt ends, and they no longer count
towards the limits of the next attempt. If Core was stopped in the middle, the
recovery that runs every five seconds removes the pieces of runs that Postgres
no longer lists as running. It never removes a file of a running one. Without
any Core, Valkey drops them one minute after the time limit of the run.
