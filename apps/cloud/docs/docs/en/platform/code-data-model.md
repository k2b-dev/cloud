---
title: Code data model
navTitle: Code data model
section: Platform services
order: 568
description: Understand Code ownership, immutable versions, Query access and run retention.
tags: [code, capabilities, data, permissions]
updated: 2027-01-02
---

# Code data model

A Code exposes `pauseReason`, `pauseRows` and `pausePolicyRevision` alongside its
state so people can identify a policy pause.

A Code has one owner and a fixed `codeId`, such as `c_8hw2`. Saving a new
version preserves that identity. Core stores Code, its versions and its runs
in the Postgres schema `code`. Its optional RSQL namespace is keyed by that
Code identity, so all versions share one lazy database. An unused database can be deleted after its visible grace
period; a later first call creates a fresh incarnation (see [Code storage](/en/docs/operations/code-storage#database-lifecycle)). The first `db` call
creates it; reading Code details does not. See [Database](/en/docs/platform/code-sdk#database).

## Owners and access

An owner is one of these identities:

```ts
type CodeOwner =
  | { kind: "person"; userId: string }
  | { kind: "resource"; ref: { type: string; id: string } }
  | { kind: "app"; appId: string };
```

A member creates their own personal Code and can own several Codes.
Guests cannot author Code, including creating Code, checking, testing, simulating or submitting versions through Gustav, the CLI or the HTTP API.
Creating resource or application Code requires current owner administration,
including for Cloud administrators. A resource or an application can own at most
one. Resource identity uses `CloudResourceRef`; Core does not interpret the
owning application's domain IDs.

For resource Code, the owning application must register the local resource type
in `manifest.code.owners`. Core checks that declaration before creating Code
or its account. An ordinary resource reader alone does not enable Code.
Unsupported types are refused with `BAD_INPUT` and a localized explanation,
including for Cloud administrators. Among the built-in applications, Mail
mailboxes and Grids bases can own Code. For resources of other applications use
personal Code, which runs with its owner's access.

The personal owner is an editor. For resource and application Code, the
owner's current administrators are editors. Resource administrators come from
the canonical reader; application administrators come from application access
grants. Reading that administration grant does not require a write-scoped credential. An application's `canManage` callback restricts changes to its access
list, independently of Code editorship. Other people get access through
explicit editor or reader shares. An editor can add or remove shares using
the common access-entry model. Cloud administration provides reader visibility
for all Code. Writing, reading source or bundles, comparing source versions, pulling source and reading run contents require ordinary editor rights,
including for administrators. Resource readability alone does not grant access
to its Code.

| Permission | Code and version metadata | Source, bundles and source differences | Run metadata | Run inputs, outputs and calls |
| --- | --- | --- | --- | --- |
| Editor | Yes | Yes | Yes | Yes |
| Reader | Yes | No | Yes | No |
| No Code access | No | No | No | No |

A read-scoped credential can read source when its person has editor rights.
Cloud administrators without those rights use only the separate, read-only
administration source reader for approval review. Administration alone never
permits source reads through the ordinary APIs or CLI.

There are no reader shares by default. Service accounts of kind `code` cannot
use the Code management Queries, including Queries about their own Code.
A credential's scopes still limit reads and writes.

Each resource or application Code has its own credentialless service account.
Its stable machine name is `code:<resource-type>:<resource-id>` or
`code:app:<app-id>`. Its handle and stored owner title support the authorized display rules in
[Code account handles](/en/docs/identity/code-service-account-handles). Creating
the account or activating Code grants no target permissions. Target managers
use normal sharing to grant View or Edit.

Unused database mappings persist their deletion date, its visible start and the
retention-setting generation. Setting writes or resets advance that generation;
recalculation preserves at least the reminder period before automatic deletion.

## Immutable versions

A version stores all source files, the exact UTF-8 bundle, `sourceHash`,
`bundleHash` and a checked-version manifest slot. Source paths are relative
POSIX paths. Source, bundle and jsonb inputs reject NUL characters and malformed Unicode
with `BAD_INPUT`. Results preserve their exact JSON text, including escaped NUL.
Submitted versions use the checker's entry-bound source hash, described in
[Code versions and approval](/en/docs/platform/code-versions#checker-manifest).
Unsubmitted storage snapshots hash compact JSON of sorted `[path, content]`
pairs. The bundle hash is SHA-256 of the exact bundle bytes.

The source, bundle, hashes and manifest are immutable. The checker and
submission services supply the final manifest when inserting a version. The
checked-version manifest is separate from the generated SDK manifest.

A save supplies `baseVersionId`, or `null` for the first version. A stale base
fails with `CONFLICT`; read the newer version before saving again. Version
numbers increase within the Code. A run always references a version of the
same Code.

## Choose a personal Code's chat

`core.code.chat_binding.read({ codeId })` is available to every Code reader:

```ts
{
  codeId: string;
  revision: number;
  canChange: boolean;
  used: boolean;
  chat: null
    | { state: "available"; id: string; title: string; href: string }
    | { state: "unavailable"; reason: "archived" | "deleted";
        id?: string; title?: string }
    | { state: "hidden" };
}
```

`null` means no binding. The owner receives an available chat's short ID, title
and open link. An archived chat returns `unavailable` with
`reason: "archived"`, its short `id` and `title`, so the owner can offer
“Restore chat” through `POST /api/ai/conversations/:id/restore`.
A deleted chat returns `unavailable` with `reason: "deleted"` and no identity
or title. If the optional AI schema is absent, it also counts as deleted. Other
readers receive `hidden` for a bound chat, without its title or ID.
Only the personal owner has `canChange: true`; shared editors and Cloud
administrators receive no ownership through their grants.
`used` is `true` when the running version, or the newest version before one
runs, writes to the bound chat with `chat.send`. A list such as Gustav’s “Code”
names the chat, or says that it is missing, only then.

The resource Action `core.code.chat_binding.set` targets
`{ type: "core.code", id: codeId }` and accepts `{ chatId, revision }`, plus the
usual required idempotency key. `chatId` is the short ID of an own active chat.
Reuse the response from `read` for `revision`; a stale value returns `CONFLICT`.
A reader or editor who does not own the Code receives `FORBIDDEN`. So does the
owner who chooses a chat of a shared agent, with a message that names the rule:
Code writes only into chats of agents that belong to its person alone. An
unknown, foreign or archived destination returns `NOT_FOUND`, and unreadable
Code remains `NOT_FOUND`. The Action reviews the named Code and chat and returns the same
shape as the Query, with the revision increased by one.

The change creates no version and needs no administrator decision. The target
chat's model and files determine the resulting turn. Already queued
messages keep their destination. Core records `core.code.chat_binding.changed`
with the previous and next internal chat IDs and the new revision.

`code_init` binds newly created personal Code to its authenticated originating
chat at revision 1, if the chat belongs to an agent of the person alone. In a
chat of a shared agent, also in the person's private chat with it, the Code
starts unbound at revision 0, like Code created outside a chat. The result then
has `startsWithoutChat`, a sentence that gives the reason, so that Gustav can
tell the person. The owner chooses a chat on the Code page.
The binding is neither source text nor version state. A Code's owner never
changes, so the binding stays with the person who chose it; a new copy starts
unbound. Only personal Code can have a binding. AI remains optional, so the stored UUID has no foreign key.

Personal Code needs a chat only when its running version, or its newest version
before activation, uses `chat.send`. A missing, archived or deleted bound chat
then supplies `chat_missing` through Code attention for its owner.
The version read model includes a blocking notice with `code: "chat_missing"`
and a localized recovery sentence. The existing `ai.open_questions` feed carries
one `kind: "code_attention"` item with “<title> needs a chat”, `reason: "chat_missing"`
and an `href` to the Code page. When the owner's bound chat is archived, the item
also carries `archivedChat` (`id`, `title`), so Waiting for you offers **Restore
chat** beside **Choose a chat …**. Consumers use this existing feed for Waiting for you, including Code
without a submitted version; they do not synthesize a second waiting item.
An unused binding supplies no chat notice or waiting item.

## Read through Core Queries

### Load a Code overview during SSR

Use `codeOverview` from `@k2b/cloud/server` for a person's overview. Pass the
top-level request's `cookie`, `authorization`, `locale`, `requestId` and `signal`.
The helper sends those credentials only to Core. Use it from any application;
it has no knowledge of built-in applications.

```ts
import { codeOverview, getLocale } from "@k2b/cloud/server";

const caller = {
  cookie: c.req.header("cookie"),
  authorization: c.req.header("authorization"),
  locale: getLocale(c),
  requestId: c.req.header("x-request-id"),
  signal: c.req.raw.signal,
};
const managed = await codeOverview.managed({}, caller);
const codeIds = managed.items.map((item) => item.codeId);
// timeZone is the person's resolved zone (the same value used by Cloud's shell).
const days = await codeOverview.days({ codeIds, timeZone }, caller);
const failures = await codeOverview.failures({ codeIds }, caller);
```

`managed` fills a response with up to 50 admitted rows within 800 ms, reading
at most two candidate batches of 50 after filtering for apps the person may use. Core returns a
row only after the owner's canonical management read confirms Manage under this person.
The result includes the Code title, owner reference and current owner title,
state, pause reason, active version ID, latest run timestamp, `waitingVersion`
(the newest undecided, unexpired approval version newer than the active version,
or null), `pages` (up to five title/link pairs), and `pageCount` (all eligible pages).
The complete response stays within the 256 KiB transport budget; byte-heavy rows
continue through the same cursor instead of losing fields. Pages follow owner navigation: private,
static GET pages of the checked, non-revoked active version, home first; active Code
and Code paused manually retain their pages. Other pauses and drafts return no pages.
These fields use the same candidate statement and current owner-management check. Personal,
application-owned and deleting Code are excluded. Explicit Code shares alone
do not make an owner managed. Missing and refused owners both produce no row.

SSR loads only the first response. Read `nextCursor` as the list's end comes
into view, with a visible retry when a page fails (the paging end of a
windowed list); never loop through all pages during SSR. An empty page with a
cursor means there is more to read. At the budget or batch limit, the cursor
continues after the last candidate resolved without a gap. It is encrypted and bound to
the person. It preserves Code ID order, not a snapshot: changes to Code or
permissions are rechecked, and restarting the list includes earlier insertions.
Applications can bind `code.ownerRead` to a bounded management Query using
`codeOwnerRead` from `@k2b/cloud/contracts`. Core groups candidates by application
and calls that Query once per application and candidate batch, with at most
`CODE_LIST_MAX_ITEMS` (50) exact owner references. The application returns only
current managed references and their titles; missing and refused owners are both
omitted. Grids bases and Mail mailboxes implement this projection. Applications
without the binding keep their individual canonical readers. See
[Implement a managed-owner batch](/en/docs/platform/code-lifecycle#implement-a-managed-owner-batch).

Owner reads run with concurrency at most 8 and at most 2 per provider,
share a provider catalog and resource answer within this request, and stop at
the overview's 800 ms budget. Each provider has reserved concurrency so a slow
app cannot occupy every slot. Pages with more than eight providers divide the
owner budget between provider waves; each provider gets at most 400 ms.
Provider errors and slow providers set `partial` when rows are skipped at or
before the progress cursor. Rows beyond an unresolved gap are retried on the
next page without changing this page's `partial` state. Undecided app-access
checks also set `partial`.
Show a written notice beside the group and a retry that repeats the same input
cursor, including when that page has no rows. The progress cursor independently
allows reading further pages. Healthy-provider rows remain available.
Request cancellation still
cancels the read; it is not returned as a partial success.

`days` and `failures` accept up to 50 Code IDs, using the same read permissions
as an ordinary Code read. They also work for personal and explicitly shared
Code. Every requested Code must be readable; otherwise the whole read fails.
Their owner permission checks use the same request-local caches, concurrency
limit and 800 ms budget. An unavailable owner fails the read so the host can
show an error and retry, rather than returning incomplete run statistics.
`days` uses the shell's `normalizeTimeZone` rule: Intl-recognized IANA names and
aliases are accepted in Intl's spelling, including UTC and legacy names. Numeric offsets and
unrecognized names are rejected as `BAD_INPUT`. It returns 30 local calendar days through today for every Code, oldest first,
including zero days. Succeeded runs and failed or cancelled runs have separate
counts; unfinished and skipped runs count as neither. `failures` counts failed
or cancelled runs in the last seven rolling days and returns the newest
failure's run ID, timestamp, outcome and localized reason, or null without one.
It shares the single-Code page's failure query and reason projection.

These are read-only POST routes at `/api/code/overview/managed`, `/days` and
`/failures`. Use the helper with a root viewer credential, not an invocation
or child-Query callback. Core's existing root invocation path checks every
owner with a target-bound invocation; owner apps never receive a person's
cookie or reusable token. The one-child limit inside a capability invocation
is unchanged. All three routes share a nine-request allowance per person per
three-second sliding window using the existing Valkey limiter. One rendered
overview sends three requests (`managed`, `days`, `failures`), so the allowance
fits three complete renders. Invalid cursors do not spend
that allowance. Overload returns 429 with a `Retry-After` that allows the counted
attempts to expire before retrying. An unavailable limiter returns retryable 503
with `Retry-After`.
For 50 resource Codes across three batch-enabled applications, without direct
Code grants, those three reads perform 3 + 50 + 50 owner calls. Two full
candidate batches raise that total to 6 + 50 + 50. Only `managed` uses the batch
projection; statistics retain their ordinary Code-read permission checks.
Providers without a batch binding still need up to 50 individual managed-owner
calls per candidate batch, or up to 200 owner calls for a rendered overview
with two full candidate batches.
`CodeOverviewError` from `@k2b/cloud/server` exposes `status`, `code` and optional
`retryAfterMs`: restart a managed list after a cursor `BAD_INPUT` (400), wait
before retrying a 429, and offer retry for unavailable or timed-out reads
(503/504). Other failed HTTP reads also require visible recovery feedback.

### Read individual Code data

Use these capabilities through the standard capability client. They all
check current permissions in Core's Code service. When a permission depends on
the owner's application and it does not answer, they fail with status `503` and
the code `code_owner_unavailable`; try again when the application responds. Only
`core.code.attention.list` leaves out the Code of that owner and answers with the
rest.

| Query | Input | Result |
| --- | --- | --- |
| `core.code.list` | Optional `owner`, `cursor`, `limit` (1–20) | Visible Code items with `permission` and `nextCursor` |
| `core.code.read` | `codeId` | `code` (including database bytes, limit, and availability, plus today's `ai.spent`, `ai.limit`, and `ai.unit`) and `permission` |
| `core.code.owner.pages` | `owner: { type, id }` resource ref | At most 50 member pages from the active checked version for callers who may read the owner, plus `hasMore`; see [owner-page navigation](/en/docs/platform/code-page#list-a-resources-code-pages) |
| `core.code.owner.account` | `owner: { type, id }` resource ref | One account identity or `null`, requiring current Manage on the owner; target grants remain the target app's responsibility. See [Code account lookup](/en/docs/identity/code-service-account-handles#resolve-a-resources-code-account). |
| `core.code.version.read` | `codeId`, `versionId`, optional `content`, `offset`, `length` | Version metadata and optional text chunk |
| `core.code.run.list` | `codeId`, optional `cursor`, `limit` (1–50) | Run metadata and `nextCursor` |
| `core.code.run.read` | `codeId`, `runId`, optional numeric `cursor`, `limit` (1–20), `content`, `offset`, `length` | Run metadata; editor-only `contents` |
| `core.code.automation.list` | `codeId` | The running version's automations with `kind`, `cron`, optional one-time `at` and `timeZone`, `nextRunAt`, newest `lastRun` (with its `id` and, when it failed, the localized `reason` that `code.run.words` gives) and `missingTargets`, plus every `removedTargets` entry |
| `core.code.run.count` | `since`, at most 7 days ago | `runs` and `failed` of the caller's own personal Code since then |
| `core.code.run.days` | `codeId`, `timeZone`, optional `days` (1 to 30, default 30) | One entry per local day up to today, oldest first, with `succeeded` and `failed` (cancelled runs count as failed); the run chart of a Code page |
| `core.code.run.failures` | `codeId`, optional `days` (1 to 7, default 7) | `failed` count and `latestFailure` in the window, or `null` when no run failed |
| `core.code.run.routes` | `codeId`, optional `days` (1 to 7, default 7) | Up to 970 `items` with `entrypoint`, `calls` and `failed` per route of the running version, or the newest version before activation; `truncated` signals omitted routes |
| `core.code.summary` | Exact `owner` | For each readable Code: `automations` of the running or newest version, and an empty `access` array; Core does not inventory target rights. For settings and delete dialogs |
| `core.code.attention` | Exact `owner` | Visible Code items with `reasons`: `run_failed`, `access_missing`, `chat_of_shared_agent`, `approval_pending`, `chat_missing` |
| `core.code.attention.list` | Optional `cursor` | Across owners: resource or application Code the caller may edit that needs them, plus own personal Code with a missing bound chat, with `lastRunAt` and the same `reasons` plus `paused`; checks 50 candidates per page and returns `nextCursor`, also on empty pages |

Use `core.code.run.failures` for a Code page's error count and link to its
newest failure. `latestFailure` carries `runId`, `at` (the run's creation time),
the stable `outcome` code and a localized `reason`; either of these fields can be
`null`. It contains no run input, output or capability-call contents and is
available to Code readers.

Both count Queries cover rolling 24-hour days through the read time, including
both boundaries. Failure totals include every trigger, including manual runs.
Cancelled runs count as failures, as in the run chart.
Route `calls` count all recorded HTTP attempts, including those still queued,
running or skipped; manual runs are excluded. Routes without calls have zero
counts. Removed routes and non-route entrypoints are omitted. Results contain
the first 970 distinct route entrypoint names in UTF-8 byte order, or fewer
when legacy names require more space, to keep the complete capability result
within 256 KiB. `truncated` is `true` when routes were omitted; there is no
pagination. Counts span all versions that used the same entrypoint name.
These Queries serve page summaries and are unavailable to
the Code SDK.

For example, invoke `core.code.run.routes` with
`{ "codeId": "c_8hw2", "days": 7 }` to populate a route table. Join `items`
to the displayed manifest by `entrypoint`; each row contains only its counts.
When `truncated` is `true`, omitted counts are unavailable, not zero.

`core.code.attention` serves an owner's navigation. The reasons per Code are
cached for 30 seconds, with one computation at a time; who sees which Code is
checked on every request. The owner's `chat_missing` reason is checked live so
restoration or a changed binding clears it immediately. Missing access
comes from a recorded `target_refused` call in the latest failed run, never
from target-rights inspection. `missingTargets` and `removedTargets` retain
that recorded reference for editors, with no fetched title; readers receive no
refused target IDs. A successful later run clears the indication.
`chat_of_shared_agent` comes from a call with this recorded kind in the same
run. It is no missing access, because no grant changes it: the Code has to write
into another chat. The next successful run clears it.
`core.code.attention.list` serves a person's own list when no owner is known.
It finds candidates from stored state, so missing access shows with the failed
run it causes, and it reuses the same reasons.

Without an owner filter, a normal caller lists their personal and explicitly
shared Code. To discover Code through live owner administration, supply the
exact resource or application owner. Unfiltered pages never call owner
providers, including for Cloud administrators, who list all Code. Open the
Code or filter its exact owner to resolve live editor rights.
Code IDs provide the list cursor; run history uses a cursor containing the
exact creation timestamp and run ID, so newer runs do not shift later pages.
Treat both cursors as opaque. If an owner provider is unavailable, an explicit
reader share remains usable; operations that need owner administration fail
visibly until the provider recovers.

A list page can be empty while `nextCursor` is present: filtering permissions
applies to a bounded candidate window. Continue until `nextCursor` is null.
Inaccessible identities return `NOT_FOUND`. Missing person authority or
insufficient credential scopes return `FORBIDDEN`.

For version text, select `content: { kind: "source", path: "code.ts" }`,
`{ kind: "bundle" }` or `{ kind: "manifest" }`. `offset` defaults to zero;
`length` defaults to and cannot exceed 16,384 UTF-16 code units. Follow
`content.nextOffset` until null. Chunks preserve surrogate pairs; a one-unit
request can return one two-unit pair to make progress. Without a
content selector, the Query returns metadata and `content: null`.

`run.read` returns `contents: null` for readers. For editors, `contents`
contains the run input and output plus at most one capability call by default.
To read a page of calls in invocation order, pass `{ codeId, runId, limit: 20 }`.
Core may return fewer calls to keep the response within 256 KiB. Pass
`contents.nextCursor` as the next `cursor` until it is null. Each page checks
current permissions. Only the first page includes console output.

A call records its normalized `{ capability, target, refs, input }`, capability
name, kind,
result, state and times. Call states are `running`, `succeeded`, `failed`,
and `uncertain`; an unfinished call in a lost attempt stays uncertain until an
authoritative result arrives. It is an observation of one attempt; it does not
provide replay or resumption.

Values larger than 16 KiB of compact JSON return `null` inline and set
`inputChunked`, `outputChunked`, `callChunked` or `resultChunked`. They remain
complete in storage. Select `content: { kind: "input" }`, `{ kind: "output" }`,
`{ kind: "call", ordinal: 1 }` or `{ kind: "result", ordinal: 1 }` to read
JSON text through `contents.content`, using the same UTF-16 chunk contract as
version text. Readers still receive `contents: null` with any selector.

`entrypoint` is the declared handler name. For a path handler it never contains
the concrete URL, request IDs, query parameters or other run input.

## Where people see Code

People meet Code in Gustav, the product name of the Assistant application.
Only the name, the icon `ti-moustache` and the plum app color changed: the
application ID stays `assistant`, its addresses stay under `/app/assistant`,
and chats, settings, files, memories, Skills and saved "always
allow" answers are untouched.

- **Code** (`/app/assistant?code=1`) lists the person's own
  Code projects: one row per Code with its schedule, state, last run, runs of
  the last 30 days and pages. A second group, **Other Code you manage**, lists
  Code of places the person manages (Core's `codeOverview.managed` read) with
  the place's app mark and name, and each row opens that place's Code page. A
  waiting version says **Version N is awaiting approval**, and its pages link
  directly to the running Code. Only named pages appear in the list; further pages
  are counted beside a link to the place's Code page when available. A Code shows
  **Failed** with Core's reason when
  its newest run failed. When
  some places do not answer, the group says so and offers to read again; the
  person's own Code stays visible. The sidebar shows the entry only when `core.code.list` with the person as
  owner returns an item; when Core cannot answer, the entry stays so the list
  can show its error with a retry. Without Code, two example sentences start a
  chat with Gustav. Each Code opens as a project at
  `/app/assistant/code/<codeId>` with the tabs Overview, Runs, Routes, Files
  and Rights (`CodeProject` from `@k2b/cloud/ssr/code-project`).
- **Code of …** sits at the top of the Gustav panel when the page's place
  owns Code the person may read. It has one row per automation with its status,
  including **Access missing** and which target removed it. Only the automation
  that needs the access shows this; the others keep running, and a whole paused
  Code shows **Paused** on each row. Removed access that cannot be tied to one
  automation appears once below the rows. If Core cannot list the automations,
  the Code is one row. The block folds to one line while a chat is open, naming
  the number of automations and any status that needs attention, and shows an
  error with a retry when Core cannot list it. A place whose type is a declared Code owner
  (`code.owners`) but has no Code says so and offers to start with Gustav; any
  other place shows nothing.
- **Waiting for you** shows the same entries as the "Waiting for you" row
  above the chat field and its count in the sidebar, grouped by kind. Approvals
  come with the shared approval card. **Secrets** Gustav asks for in a chat
  each lead to their Secret card. **Versions** of the person's own Code
  (`code_activate`, `code_changes`, `code_expired`) come from the same open
  questions as the row (`ai.open_questions`); each leads to its card in the
  chat. **Load more** continues the shared waiting feed beyond its first 20
  entries, including newer versions and additional automations. The sidebar
  counts the whole feed; the strip links to this page for its omitted entries.
  Existing cards stay visible while another page loads; a failed read offers
  a retry. **Automations** that need the person (`code_attention`, such as a
  missing secret or chat) are read with `kind: "code_attention"`; an archived
  chat can be restored in the row. This chat's only entry leaves the row above
  the field while its card's answers are in view; entries of other chats stay.
  Code of a
  place that is paused or whose last run failed is no entry here; it shows on
  the place's Code page, in the panel's **Code of …** block and as the
  attention dot in the place app's navigation.

All of these read only through public Core Queries (`core.code.*` and
`ai.open_questions`) with the person's own credentials, the same Queries
any application can call.

## Storage limits and retention

Core declares these administrator settings. They have no environment-variable
fallback. Administrators edit them through Core's settings API using
`cld admin settings apply --from ./code-limits.json --yes`. See
[Code storage](/en/docs/operations/code-storage) for the JSON input and reset command.

| Setting | Default | Maximum |
| --- | --- | --- |
| `core.code.source_bytes` | 1 MiB, including paths | 16 MiB |
| `core.code.source_files` | 100 | 100 |
| `core.code.bundle_bytes` | 4 MiB | 16 MiB |
| `core.code.manifest_bytes` | 1 MiB of JSON | 4 MiB |
| `core.code.payload_bytes` | 32 KiB per run input or normalized call input | 32 KiB |
| `core.code.calls_per_run` | 200 | 1,000 |
| `core.code.calls_per_second` | 60 per Code | 1,000 |

The [Code policy](/en/docs/platform/code-policy) controls which classifications
can run. [Code policy operations](/en/docs/operations/code-policy) lists the
registered execution, AI, database and concurrency budgets.

All storage settings require positive integers. New versions use current limits; a
run pins its call and payload limits at creation. Smaller settings do not
rewrite existing versions or active runs. The bridge enforces the smaller of
the saved attempt limits and current payload/call settings on each new call.
Transport budgets bound the file count and input maximums. Run/call input admission uses Postgres's `jsonb::text`
byte count, including its separator whitespace, before invocation. Capability results use the public 256 KiB
result budget independently of the run input setting. Results and run output
use Postgres `json`, preserving exact JSON text without expanding numeric
exponents or adding whitespace. An oversized result outside the capability
contract is replaced by an explicit diagnostic without changing the recorded
execution state.

Core removes completed runs and their calls 30 days after `endedAt`, in bounded
batches. Queued and running attempts are preserved regardless of their age.
Versions remain with their Code; individual version deletion is rejected.
Deleting a personal owner cascades to their Code, versions, runs and shares.
Creator attribution uses `ON DELETE SET NULL`, so removing a creator leaves
resource-owned Code intact.

This data layer does not schedule runs, activate versions or revoke grants in
other applications. Those services own their lifecycle transactions and the
owner-deletion outbox.

## Maintainer contracts

Core modules consume `apps/cloud/services/core/src/code/index.ts`. It exports Zod schemas
and types (`CodeOwner`, `Code`, `CodeVersion`, `CodeRun`, `CodeCall`,
`CodeCallRefusalKind`, `CodeRefusedCall`),
`codeQueryContracts`, `CODE_TABLES`, permission-aware reads and version/share
services. `CODE_TABLES.shares` names `code.shares`, which links editor/reader
shares to `auth.access`; it is separate from normal shares granted to the Code service account. Use
`addCodeShare` and `removeCodeShare` to edit these shares. Repeated shares for
one principal update the existing access entry. Share and version writes lock
the Code row and recheck permission within that transaction. Other applications
consume the five capabilities instead of importing Core or accessing its tables.

`insertCodeRun`, `appendCodeCall` and `finishCodeCall` are internal runner-host
storage seams. The dispatcher must authorize execution and validate its lease
and generation in the same transaction before recording calls. They do not
grant invocation authority. `finishCodeCall` accepts the bridge's optional `refusalKind`; it writes a
`target_refused` call's ordinal onto its run in the same transaction. The
[run Query contract](/en/docs/platform/code-runs#read-runs-and-calls) keeps
refused target coordinates inside editor-only contents.
`generation` and `lease_expires_at` reserve the
additive storage columns for the execution service.

Scheduling, retries, generation fencing and skipped ticks are described in
[Code runs](/en/docs/platform/code-runs).
