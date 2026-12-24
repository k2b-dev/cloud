---
title: Code policy operations
navTitle: Code policy
section: Operations
order: 1253
description: Configure Code execution budgets and inspect durable policy pause work.
tags: [operations, code, policy, settings]
updated: 2026-11-17
---

# Code policy operations

Hosted routes now pass the signed-in visitor's account profile (`user` or
`guest`), identity provider ID (`local` or `ipa`) and display name alongside
their ID and groups. Deploy Core and the Code runner from the same Cloud
version so request validation and generated SDKs agree. Public routes keep
receiving `null`; see [Serve routes](/en/docs/platform/code-sdk#serve-routes).

Hosted Code paths use exact static route spellings and normalized parameter
spellings before dispatch, including for existing versions. Newly checked
versions expose a segment-decoded `c.req.path`; earlier SDKs see parameter
segments in the canonical spelling produced by `encodeURIComponent` after one
decode. Characters such as `@`, `:`, `+` and `&` become percent-encoded; escaped
apostrophes and parentheses become literal, and percent-encoding hex digits
become uppercase. Route parameter values and query strings are unchanged.
Deploy Core and the runner together; existing versions need no resubmission
for the hosting normalization.

Before checking a new version, remove manual `decodeURIComponent` calls on
`c.req.path` segments: the SDK already decodes them once. Decoding them again
changes literal percent-encoded data, and a literal `%` can throw and fail the
request. `c.req.param(name)` remains decoded once; `c.req.raw` retains a
URL-encoded pathname.

Core adds the policy tables to the existing `code` schema at startup. Include
them in the same backup as Code versions and identity data. An existing policy
is preserved on restart; an empty installation starts with the Admin preset.
See [Code policy](/en/docs/platform/code-policy) for group precedence, revision
conflicts and the policy capabilities.

Mailbox-owned Code requires Mail's canonical `mailbox.read` response to include
`data.view.title` and `data.view.permission`. Deploy the Mail update with Core
before enabling this workflow. The shared Code page and attention indicator read
the standard Core capability response envelope. No database migration or new
setting is needed.

## Bounded personal-chat inference

Deploy Core and the platform chat worker together. The worker requires Core's
`beforeChatTurn` callback for Code-attributed chat turns. Keep the existing
Code daily balances, historical turn receipts and `ai.inference_calls` in the
same database backup. See the [runtime upgrade](/en/docs/operations/build-and-deploy#ai-runtime-upgrade-to-nessi-5).

When adding `ai_chat_you` to an existing installation, startup copies the global
`ai` requirement and its `admin`/`never` group overrides. Existing rules remain
unchanged on restart. The all-turn inference index is built with `CONCURRENTLY`
after the quota schema transaction on a reserved connection, so ordinary pool
queries and inference writes remain available. Startup replaces invalid indexes
left by interrupted builds and leaves active builds alone. A failed build logs
a warning and is retried at the next migration; it does not abort startup.

Core checks the Code and owner balances before queuing and again when the
worker takes a turn. Cloud checks them before each model request, including
repairs, retries, tool calls and compaction. Each attempt uses the reference
prices saved when it started. Running calls can exceed the remaining balance.
The next request stops once the known spending reaches the limit.

A personal Code chat needs a priced profile and a known context window.
The worker installs technical limits for the turn. Resuming a turn preserves
its model, context window and output ceiling. Daily allowances apply across
turns, including retries. See
[Code policy](/en/docs/platform/code-policy#ai-in-a-personal-chat).

## Pages with the owner's data

Startup adds the `owner_data` policy row once and records a new policy
revision. Its value follows the stored preset: `off` gets `never`, `open` gets
`automatic`, and `admin` or a custom table gets `admin`. A Code version with an
`{ audience: "owner-data" }` route needs this row, so under the Admin preset
such a version waits for administrator approval. Existing rules remain
unchanged on restart.

## Pages with their own scripts

Startup adds the `page_scripts` policy row once, with a new policy revision,
and gives it the value of the stored preset as for `owner_data`. A version
with a `{ scripts: true }` route needs this row. Without it, the frame's policy
lets only Cloud's own script run, named by its hash; with it, the page's inline
scripts run too. Approved scripts can send data out. The frame's policy carries
`webrtc 'block'`, but browsers do not enforce it yet, and peer connections do not
go through `connect-src`. Cloud's script removes peer connections and nested
frames before the page's scripts run. That is a guard inside the page, not a
browser boundary. An approved script can also use the viewer's processor and
memory until they close the page, and it can act on this Code's own routes as
the viewer. Approve the row only for authors you trust with that.

## Set execution budgets

Code execution budgets are registered administrator settings for
**Administration → Code**. They use the existing settings API and have no
environment fallback. They complement the
[storage budgets](/en/docs/platform/code-data-model#storage-limits-and-retention).

| Setting | Default | Accepted range |
| --- | --- | --- |
| `core.code.wall_clock_ms` | 300,000 ms (5 minutes) | 1–300,000 |
| `core.code.file_bytes` | 300 MiB per generated download | 1–9,007,199,254,740,991 bytes |
| `core.code.calls_per_run` | 200 bridge calls | 1–1,000 |
| `core.code.calls_per_second` | 60 per Code | 1–1,000 |
| `core.code.database_bytes` | 100 MiB per Code | 1 byte–1 GiB; reserved, no Code database in this release |
| `core.code.ai_budget_usd` | 1 accounting unit per run attempt for generation and decisions | 0–100, zero disables generate/decide |
| `core.code.ai_daily_budget_usd` | 1 accounting unit per Code per day | 0–100, zero disables AI |
| `core.code.ai_owner_daily_budget_usd` | 1 accounting unit per owner per day | 0–100, zero disables AI |
| `core.code.concurrency_per_code` | 1 active attempt | 1–100 |
| `core.code.concurrency_per_owner` | 10 active attempts | 1–1,000 |

The database setting remains visible in administration but has no effect in this
release: Code has no database.

### Streamed file downloads

Deploy Core, Runner and gateway together before submitting Code that passes streams to
`c.file`. No migration or new environment variable is required. The file-byte
default budgets 1 MiB/s for the default five-minute wall clock. Operators may
set it independently; `core.code.wall_clock_ms` already bounds the complete
attempt, including queueing, generation and a slow download. Initial route
answers retain their eight-second deadline.

Streaming retains the runner slot and the Code/owner concurrency admission
until completion or cancellation. Data uses NATS request/reply with one
acknowledged 64-KiB chunk in flight per request. The Core replica receiving the first file header
holds that transient chunk; the consumer and runner may reach other replicas.
A restart of that replica fails its active downloads. File size does
not increase memory or broker message sizes. Chunks are not retained in
JetStream or Valkey; the one-use browser ticket remains a short-lived Valkey
cache entry. SDK calls still consume their normal budgets.
Core and gateway suspend their normal connection-idle timers while a file
response is open. Each chunk acknowledgement and each active read has the
`core.code.runner_transport_ms` idle budget (30 seconds by default); the
existing run deadline also bounds generation and slow downloads.
The normal connection timer is restored at completion or cancellation.
No file bytes are stored in the run ledger. Closing or cancelling the download
stops its run; exceeding a limit fails the transfer instead of producing a
successful truncated download. A browser download offered by the page has
eight seconds to begin and can be redeemed once with the same viewer session.
An unclaimed ticket cancels its run when those eight seconds expire and clears
the transient visitor input and output.

Pausing Code or revoking its execution policy prevents new admissions; it does
not interrupt an already admitted download. Subsequent SDK calls still check
the current execution fence. A public route's slow reader occupies the same
Code, owner and runner concurrency slots as a signed-in reader until completion,
client cancellation, the chunk idle limit or the run deadline. Consider that
shared capacity when exposing large public downloads; there is no minimum
average transfer rate.

All values except the AI budgets are whole numbers. The wall-clock maximum
matches the Phase 1 runner budget. The call maximum preserves the existing run
storage boundary. AI and concurrency defaults and ranges are initial
operational budgets; administrators can lower them for their installation.
An owner is the exact personal, resource or application identity, so changing
an author does not create another owner allowance.
Code-started chat turns also consume the daily per-Code and per-owner budgets;
they do not use the generate/decide per-attempt limit. All three settings are
installation-wide. Zero disables the corresponding AI path.

The settings keep their historical `_usd` keys and configured numbers.
They now use the installation's accounting unit. Check their values when
upgrading. No exchange rate is applied.

Each `core.ai.generate` or `core.ai.decide` request checks the current
attempt, Code day and owner day. An exhausted attempt returns
`code_ai_budget_limit`. The two daily limits return `code_ai_daily_budget_limit`
and `code_ai_owner_daily_budget_limit` respectively. The run detail names the
limit. A new generation gets a fresh attempt allowance. Starting another
version, repeating a run or deleting run history cannot reset daily spend.

Cloud checks known reference charges before dispatch. With 0.02 left, an
attempt that costs 0.05 can finish and the next attempt stops. Other calls
already running can also finish. Technical limits, permissions, and user
allowances still apply. Read-only catalog and history operations incur no
model cost.

Each provider attempt records its own usage, including failed repairs and
partial output on cancellation. A refusal before dispatch costs zero. An
unmeasured attempt stays unknown when there is no estimate. It does not
consume the remaining balance. Prices and the provider's separate reported
charge are described in [AI usage](/en/docs/ai/usage-and-feedback).

Days follow `app.timezone`, with UTC as the default. Each call belongs to the
day it starts, including when it finishes after midnight. An owner's
allowance covers all Code of that person, resource, or application.

`core.code.read` returns the Code's day as `code.ai` with `spent`, `limit`
and `unit`. Replace reads of `spentUsd` and `limitUsd` with these fields.
`spent` is null when a final cost is unknown. The Code page displays the
day under **Quota**. Direct Gustav chat and direct CLI calls have their own
allowance checks outside Code.

## Inspect policy pause work

A policy update commits a row in `code.policy_pause_outbox` with its revision.
Core processes bounded batches every five seconds and drains pending work on
startup. Shutdown drains the active pass. Replicas claim work through the
shared PostgreSQL outbox; no additional process variable or queue setup is
needed.

For an operator investigating delayed pauses, the outbox contains `revision`,
`cursor`, `attempts`, `next_attempt_at`, `claimed_until` and `last_error`.
Failures remain stored and logged as `core:code-policy`, with exponential
backoff capped at five minutes. Keep failed rows intact so Core can retry.
The dispatcher must check policy on each call even while visible pause work
is pending.

The policy update audit preserves changed rules and the expected pause count.
Completed batches record `core.code.policy.pauses_applied` with actual counts,
including both the job revision and the policy revision used.

A successful pause is visible through Code list/read as `state: "paused"`,
`pauseReason`, `pauseRows` and `pausePolicyRevision`. Replacing the table with a
looser preset does not resume Code automatically. Resume follows the current
activation and approval checks.

## Version approvals

Core creates the additive version submission, decision and comparison-baseline
tables during setup and installs the Code-version approval handler during
service startup. Requests fail closed while that handler is unavailable.
Deploy Core with the platform role-approval migration before submitting Code
versions. Pending versions leave the current version running.

[Code versions and approval](/en/docs/platform/code-versions) describes the
checker manifest, hash-bound decisions, sole-admin confirmation and the
pause/resume checks. Sending without a person remains blocked in Phase 1.

Core also bounds each lasting version's capability calls to its saved checker
permissions. `code_capability_undeclared` (403) appears as a failed policy call
in the run; inspect the version's declared operation, target and refs before
checking and submitting a corrected version. Current grants or a broader
automatic policy do not expand that declared set. Source reads during file
transfers pass through the same check. No database migration or new setting
is required.

## Model loops and file inspection

Deploy Core and Runner together when enabling SDK `tools` and `files` on Code
AI calls. Direct Code invocations now carry their fenced attempt generation;
nested capability invocations cannot start another Code model loop. No new
setting or database migration is required.

SDK tools use the same per-call authorization, approval and durable call log as
direct Code. File viewer calls and owning-app source reads consume the existing
call limit. Each model step and vision fallback checks known spending before
dispatch. The run deadline bounds the entire loop. Policy changes and version
approvals are checked before subsequent model steps. Owning applications
recheck resource grants on tool and source-file calls.

SDK execution calls use the existing 240-second long-call transport window,
separate from the runner's short bootstrap and heartbeat timeout. The run's
abort signal still cancels the request, and ordinary capability deadlines
continue to apply (45 seconds per query). A model loop must fit that query
window as well as its remaining run time; use a faster model, fewer steps or
separate explicit Code calls when it cannot.
