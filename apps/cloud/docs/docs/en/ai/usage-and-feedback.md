---
title: Usage and feedback
navTitle: Usage and feedback
section: AI
order: 1065
description: Inspect AI reference costs, configure Assistant budgets and a background emergency stop, and investigate workflow costs.
tags: [ai, usage, feedback, administration]
updated: 2026-12-31
---

# Usage and feedback

Open **Admin → AI → Usage** to see what AI calls cost by period, user, model,
application, internal task, or workflow. The page and its APIs require a platform
administrator. They expose metadata and feedback, not another user's chat content.

## Configure reference prices

Set a model's **input** and **output** prices per million tokens together.
You can also price cache reads and writes. For transcription, set a price
per second of audio. Each rate accepts up to six decimal places and a
maximum of 1,000,000. Zero sets an explicit free price. Leave the prices
empty to record usage without a reference price.

Choose the shared **Accounting unit** on **Assistant limits → Rules**. The
default is `EUR`. You can use a unit such as credits. The first priced call
locks this choice. Cloud never converts currencies or looks up market prices.

Each attempt keeps the prices in effect when it started. Nessi calculates the
reference charge from the token counts or audio duration. Reported cache reads
and writes are part of the input count. Their rates replace the ordinary input
rate for those tokens. Missing cache rates use the input rate. Changing a
price affects future calls only.

An unpriced model can still run when a chat allowance is exhausted or the
background stop is active. **Rules** lists enabled, unpriced chat models.
A model-specific allowance needs an enabled chat model with a positive rate.
Code that starts a personal chat also requires a positive reference price.

A provider can report its own amount and currency. Open a run to see this
amount separately from the reference charge. Only the reference charge enters
budgets. The provider may include charges that token counts cannot explain,
such as image processing. Cloud keeps missing measurements unknown.

## Read the report

Every call has its own opaque Nessi request ID and a separate Cloud record ID.
A retry, repair, tool follow-up or summary that reaches the provider gets a
new record. A refusal before admission makes no charge. Cloud can repeat the
write for an interrupted settlement without repeating the request. Cloud
records partial usage even if the request fails or the caller cancels it.

The last usage snapshot replaces earlier ones. For example, 12 followed by
14 input tokens counts as 14. Loop totals describe the conversation and
never create a second charge. A resumed invocation reports only new usage.
Saved assistant messages can still carry the original request's usage.
Cloud reconstructs the durable turn's displayed aggregate from its saved
requests, including archived messages, and the current invocation. Response
details therefore remain cumulative after recovery, while the latest request
and quota ledger retain their individual call measurements. An unmeasured
final request never borrows a previous request's token count.

Use period, user, model profile, actual provider model, and application filters.
Scroll through each table independently. Links to runs and feedback preserve
the filters, sort order, reporting period and batch. **Refresh** advances
the period end. Models are grouped by profile and actual
provider model so editing a profile does not combine different provider models.

- **Overview** shows reference costs, raw tokens, coverage, a UTC timeline,
  applications, internal tasks, workflows, and chat launches. Charts also offer
  a table of exact values and copying.
- **Users & models** compares cost, calls, failures, latency, and feedback. Sort
  by costs or tokens as well as the existing quality metrics.
- **Feedback** shows current ratings, their reasons, and comments on remaining
  chat messages. In the chat itself, only the person who rated sees the reasons
  and the comment; everybody else there sees the thumb.
  Negative share is negative ratings divided by all ratings; coverage is rated
  messages divided by stored assistant messages. Read both alongside the counts.
- **Errors & runs** lists individual attempts. Open a run to see its price,
  the provider's reported amount, measurement status, cache counts, audio
  duration, model, task, trace, and chat or workflow. The workflow reference
  opens its observability page.

Each run keeps fixed Cloud error text (for example
`AI provider request timed out.`), never the provider message, response body,
request content, or credentials. The same rule applies to traces and logs. A run stopped by the user or by the turn's run budget has status
`aborted`, `cancelled: true`, and no error; it is not counted as failed.
Runs also record request milestones measured from the moment the provider
request left Cloud: `headersMs` (response headers), `firstByteMs` (first body
byte), `firstBlockMs` (first text, thinking, or tool-call block), and
`generationMs` (until the call finished). `requestStartedAt` is null for calls
recorded before this instrumentation or that never left admission.

One actual `stream()` or `complete()` attempt produces one record. Structured
output repair and real retries are separate calls. Replaying a completed
workflow step, copying a chat, or reopening a conversation does not call a
provider and adds no cost. Chat compaction has its own background task record.
Capability executions are not inference; inspect them in
[Observability](/en/docs/operations/observability).

Periods use each provider call's start time. Duration covers that call, not the
whole chat turn or workflow. Feedback is counted once per chat turn even when
that turn made several calls. It uses the current rating; editing feedback does
not move the original response to today's period. Switches away compare a chat
turn's model with the next turn in the same conversation.

**—** means unknown. Totals add known charges and coverage shows the share
of calls with a known charge. Explicitly free pricing records zero even if
the provider omits usage. A refusal known to precede processing costs zero.

When output arrives without measured usage, Nessi can estimate text tokens
from instructions, tool schemas, request text and the partial response.
Binary file contents do not enter this estimate. Cloud marks estimates in
the report. A decision without counts uses its estimated input. For audio,
Cloud prefers reported seconds. For a PCM WAV file it can also estimate
duration from complete frames. If neither a measurement nor an estimate is
available, the cost stays unknown. This can happen after a process crash or
a dropped connection before any output. See
[transient provider failures](/en/docs/ai/chat-runtime-and-streaming#transient-provider-failures).

Accounting survives retry/edit truncation and chat deletion. Deleting a user
clears the user reference; workflow names, application, and version are captured
at call time. Raw call records are retained for 8,760 hours with bounded cleanup;
active calls are preserved. This is retained history, not a lifetime total.

## Attribute background work

`runAiStructured()` accepts `attribution` with `userId`, `conversationId`,
`turnId`, `workflowRunId`, and `stepKey`. Authorize the domain operation before
supplying existing IDs; attribution does not grant permission. A conversation
can supply its owner's identity and launching application when not specified.

Workflow AI supplies its run and step automatically. Cloud resolves the workflow
ID, name, version, and application from the workflow store. The workflow table
groups all calls for one definition, including after a rename. Click its name
to open its runs in workflow observability. Filter usage by `workflowId` or
`workflowRunId` to inspect costs for a definition or one execution.

Calls through the [OpenAI-compatible API](/en/docs/ai/openai-compatible-api) appear as task
`openai-api`. Those of a person's service accounts count against the person’s chat allowance,
those of an account of the organization against its own.

Compaction, enrichment, memory learning and image inspection appear under their
own internal task names with available chat/turn references. They do not invent
workflow references. System-owned tasks can have no user; choose **Unassigned**
to inspect those calls. No prompts, source files or generated content are stored
in the cost ledger.

## Set Assistant budgets

Open **Admin → AI → Assistant limits → Rules**. Enforcement is **off by default**.
Priced usage is recorded while enforcement is off, so enabling budgets uses
already-recorded consumption in the current window.

Each rule selects a priced model profile or **All chat models**, a reset interval
of 1–8,760 hours (new rules default to **24**), and assignments to users, groups,
service accounts or all signed-in people. An assignment gives a personal
cost allowance, not a shared group pot. The largest matching allowance applies;
assignments are never added together. No matching assignment means zero for that
rule; no applicable rule means no limit.

People see their own budget in the chat as a percentage with its reset time.
Cloud shows them no AI cost for a chat or a task. Amounts are for administrators.
The one exception is the [Overview of a Code](/en/docs/platform/code-page): it
shows everyone who may read that Code what its AI calls cost today.

**Unlimited on All chat models overrides all model-specific budgets.** Otherwise
both a finite wildcard and a finite model budget apply. Model-specific unlimited
does not override a finite wildcard. Unpriced models are exempt from both.
Model permissions remain separate, including for administrators.

These budgets cover direct Assistant calls, including personal Code-started
Gustav turns through `core.ai.chat.send`, API/CLI submissions,
queued messages and retries, and OpenAI-compatible API calls. Compaction,
enrichment, image inspection, audio,
workflows and retired routine history are excluded. Switching chat models does not
refill the shared wildcard allowance.

Before each attempt, Cloud checks the known charges against every applicable
limit. A positive balance permits the whole request. At the limit the next
request stops. A long response or several concurrent requests can exceed the
limit. Cloud does not hold funds, predict the next cost or shorten a response
to fit a balance. Model, time, token, and concurrency limits still apply.
Missing measurements lower coverage and do not by themselves block a call.

**Users** lists accounts with direct-chat activity and their per-model balances.
Search also finds accounts without usage. Scroll to load 25 more accounts
with the same filters and reporting period. Open an account to see its
current allowances, matching grant identities, reset times and manual resets.
Historical consumption follows the selected report period; current balances
always follow each rule's current window. Percentages across model rules are
never added together.

**Reset allowance** resets one identity and one scope without deleting cost
history or changing other scopes. Calls started before the reset stay in the
old allowance even if they finish afterward. The action records its administrator
and timestamp. Changing assignments or amounts does not reset usage. Changing
an interval in the GUI starts a new period after confirmation.

Rule dialogs edit a draft. **Save changes** persists the complete configuration;
stale revisions require reloading and reconciling. Blocked queued messages are
retained and checked again after a reset or window change.

Users never see amounts, limits, or the unit. Beside the model selection the
Assistant shows a small ring for the share of the allowance that is used, and an
infinity sign when usage is unlimited. The ring changes tone and gains a mark
from 80 percent and again when the allowance is used up. When the usage cannot
be loaded, a dashed circle replaces the ring, so a failed refresh never reads as
nothing used. Its panel is called **Usage** and lists, per allowance, the used
percentage and when it resets; the name appears only when more than one
allowance applies to the selected model.
The indicator refreshes when the panel opens, after a message, on focus, and
every 30 seconds while visible. Disabled limits are invisible. Server admission
remains authoritative and rejected submissions preserve the user's draft.

## Set a background emergency stop

On **Rules**, optionally enable **Background AI emergency stop**. Set a positive
stop threshold and, optionally, a lower warning threshold in the shared unit.
It covers combined priced background calls over the **rolling last 24 hours**,
including workflows, internal tasks, image inspection, file transcription and
compaction. It is independent of Assistant budgets and off by default. Live
dictation has its own [daily minute allowance](/en/docs/ai/live-dictation).

Crossing a threshold creates a durable alert for platform administrators.
Delivery uses existing notification preferences and the recovery worker.
A stop blocks new priced background calls. Calls already running can finish
and all known costs still count. An unknown charge is visible in the report
and does not trigger a stop by itself.

Set **Advanced → Default output limit (tokens)** in the provider dialog to
bound response length. Tasks can set their own technical output limit.

Once triggered, the stop **stays active until explicitly released**; the next day
does not automatically restart work. Review Usage, then wait for costs to leave
the rolling window, raise the threshold, or disable the stop. Save configuration
changes before choosing **Release stop**. Release is refused while the known
cost still reaches the threshold. An operator decides which failed workflows
to retry.
Releasing a latched stop advances the configuration revision. Export the
configuration again before the next CLI update. Unpriced models and direct
Assistant calls remain unaffected.

## Operate through the CLI

All administration uses the same APIs and authorization as the GUI:

```bash
cld admin ai models list --json
cld admin ai models show MODEL_ID --json
cld admin ai models update MODEL_ID --input-file model-patch.json --yes --json
cld admin ai variants update MODEL_ID:deep --input-file variant-patch.json --yes --json
cld admin ai quotas config get --json > quotas.json
cld admin ai quotas config set --config-file quotas.json --yes --json
cld admin ai quotas background status --json
cld admin ai quotas background release --yes --json
cld admin ai quotas users --search Alex --json
cld admin ai quotas report --range 7d --sort cost --status exhausted --json
cld admin ai quotas balance --type user --id USER_UUID --json
cld admin ai quotas reset --type user --id USER_UUID --scope '*' \
  --request-id RESET_UUID --yes --json
cld admin ai usage workflows --range 30d --sort cost --json
cld admin ai usage runs --workflow WORKFLOW_UUID --workflow-run RUN_UUID --json
cld admin ai usage report --range 7d --json
```

For example, `model-patch.json` is
`{"pricing":{"inputPerMillion":0.5,"outputPerMillion":2}}`; `{"pricing":null}`
removes model pricing. A variant patch can override prices or set
`reasoningEffort`, such as `{"reasoningEffort":"low"}`. Variant `pricing: null`
restores inherited model pricing. Commands read the model or variant revision
before writing and leave omitted fields unchanged. Read again and reconcile
on conflict. See [Models and providers](/en/docs/ai/models-and-providers) for
request settings.

Quota configuration export includes `enabled`, `revision`, `unit`, `background`
and `rules`. Preserve its revision and save the full edited document; `--stdin`
is also supported.
`background` is `{ "enabled": true, "warnAt": 5, "stopAt": 10 }`; `warnAt: null`
disables the warning. Limits and thresholds accept up to six decimal places.

Rules carry `scope`, `hours`, `anchor` and `grants` with a cost `limit` (`null`
means unlimited). `authenticated` matches signed-in people, including guests and their delegated
credentials. A service account of the organization needs a grant of its own or a group. Every
service account of a person counts toward the allowance of that person in the
[OpenAI-compatible API](/en/docs/ai/openai-compatible-api#limits-and-usage), also one with rights
of its own: a grant for that account has no effect there.
Use `user`/`userId`, `group`/`groupId`, or `service_account`/`serviceAccountId` for
specific identities. Group membership follows the normal permission rules.
Exported grants also carry `displayName`. Cloud resolves it again on
every read, so the rule table shows a service account the same way
as the principal picker, and editing it changes nothing. A file from an older `cld` can still
contain `serviceAccountKind`. Cloud accepts `serviceAccountKind` and `serviceAccountOwner` in a grant
and ignores both.

Resets are idempotent by request UUID. Reuse the UUID after an uncertain response;
a new intentional reset needs a new UUID. Quote `*` to avoid shell expansion.
Changing `hours` through the CLI keeps the submitted `anchor`; also change the
anchor when intentionally starting a new window.

`ai quotas report` returns the same chat cost report and current balances as the
Assistant limits page. It supports `--range`, `--until`, `--search`, `--model`,
`--status`, `--sort`, `--direction`, `--page`, `--identity` and `--identity-type`.
Reuse `query.until` when fetching subsequent pages.

Usage list commands are `users`, `models`, `tasks`, `apps`, `workflows`, `launches`,
`feedback` and `runs`. Use `--json` for the envelope including unit and pagination,
or `--jsonl` for rows of one page. `--page` and `--per-page` (1–100) paginate;
reuse the returned `query.until` as `--until` for consistent multipage exports.
The CLI does not fetch later pages automatically.

## HTTP and server interfaces

Administrator endpoints:

- `GET /api/admin/core/ai-usage/report` and `/facets`
- `GET /api/admin/core/ai-usage/report/{table}` reads one of `users`, `models`,
  `apps`, `workflows`, `launches`, `feedback` or `runs`. Pass the same report
  filters and `until` with the next `page`. The response contains `table`,
  `items`, `page`, `perPage` and `total`.
- `GET /api/admin/core/ai-usage/runs/{chat|background}/{callUuid}`

  Each run names the service account that asked in `serviceAccountId` and `serviceAccountName`,
  also when it counts for the person who owns the account. Both are `null` for other runs.
  After the account was deleted, only calls through the
  [OpenAI-compatible API](/en/docs/ai/openai-compatible-api) keep both, and only those since Cloud
  records the account that asked. After its person was deleted, they keep `serviceAccountId`, and
  `serviceAccountName` is `null`, like
  [every name of that person's accounts](/en/docs/identity/service-accounts#after-an-account-is-deleted).
- `GET|PUT /api/admin/core/ai-quotas`
- `GET /api/admin/core/ai-quotas/models`, `/users`, `/balance`, `/report`
- `GET /api/admin/core/ai/models` and `/models/{id}`
- `PATCH /api/admin/core/ai/models/{id}` with `{pricing,revision}`
- `PATCH /api/admin/core/ai/variants/{id}` with `{pricing,revision}`
- `POST /api/admin/core/ai-quotas/reset`
- `GET /api/admin/core/ai-quotas/background`
- `POST /api/admin/core/ai-quotas/background/release`

Report periods are `24h`, `7d`, `30d`, `90d`. Usage uses `AiUsageQuerySchema` from
`@k2b/cloud/shared`, including `workflowId` and `workflowRunId`. Quota reports sort
by `label`, `cost` or `lastUsed`; they show period totals and current balances.
Server administration is exported from `@k2b/cloud/ai/admin` and requires the
caller to establish the administrator boundary.

`getAiChatQuotas(accessSubject)` and authenticated `GET /api/ai/quotas` return
only the caller's allowances and accessible unpriced or free model IDs. Each
allowance is `{ scope, unlimited, usedPercent, resetsAt }`: `usedPercent` is a
whole number from 0 to 100 that reaches 100 only when the allowance is used up,
and is `null` when the allowance is unlimited or its usage cannot be measured.
The percentage describes the last reading. A parallel request can exhaust
the balance before the next dispatch.
The response carries no amounts, limits, or unit, and omits grant identities and
inaccessible models. It takes no target-user parameter and uses `no-store`.
`AiChatQuotaSnapshot` is browser-safe. Amounts stay on the administrator
endpoints above.

Upgrading to Nessi 5 keeps the ledger, price snapshots, allowances, and reset
history. Older entries lack a request ID and may have no provider charge or
cache-write count. Cloud leaves those fields empty.

## Mail conversation summaries

Editing a Mail summary or saving an internal note uses no AI allowance.
When a Code automation calls `core.ai.generate`, the model call counts
against the calling account's allowance. See
[Mail conversation actions](/en/docs/platform/mail-conversation-actions)
for the write permissions and how Mail protects manual edits.
