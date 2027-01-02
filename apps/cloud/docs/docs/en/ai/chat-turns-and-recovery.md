---
title: Chat turns and recovery
navTitle: Chat turns and recovery
section: AI
order: 1031
description: Handle dictation revisions, failed turns, runtime budgets, and transient provider failures.
tags: [ai, chat, streaming]
updated: 2027-01-02
---

# Chat turns and recovery

Continue from [Chat runtime and streaming](/en/docs/ai/chat-runtime-and-streaming).

## Dictation and draft revisions

Assistant records a complete mono WAV before uploading it. There is no live
audio stream, automatic prompt submission, or meeting transcription. Microphone
permission and AudioWorklet support are required. Recording stops at the
25,000,000-byte transcription limit; its duration depends on the device sample
rate. Before upload confirmation, reloading or closing the tab can lose the
recording. Navigation during recording stops and uploads it to its bound chat.

A recording belongs to the chat and to the person who spoke. Nobody else gets it or its
text: not the other readers of the chat, not the agent, and not a program of the person. The
text reaches the others when the person sends it.

Core owns the Assistant dictation API and worker. These conversation endpoints answer only the
person themselves, in a browser session or in the Cloud app, as the draft does. An API key, `cld`,
or an agent gets `403`. The code is `draft_only_in_person`, unless an earlier check refuses a write
with a code of its own:

| Endpoint suffix below `/api/ai/conversations/:conversationId` | Operation |
| --- | --- |
| `POST /dictations` | Multipart `file`, client UUID `operationId`, optional two-letter `language` |
| `POST /dictations/discard` | Client UUID `operationId`; discard even before the start response |
| `GET /dictations` | Pending items; optional `after` cursor and `limit` up to 50 |
| `GET /dictations/:dictationId` | Status and complete transcript |
| `POST /dictations/:dictationId/apply` | Local draft `content` and `expectedRevision`; append once atomically |
| `POST /dictations/:dictationId/action` | `action: "retry"` or `action: "discard"` |
| `GET /recordings` | The sounds the person can listen to: `id`, `name`, `mediaType`, `size`, and `recordedAt`, the newest first |
| `GET /recordings/:recordingId/content` | The sound itself |
| `DELETE /recordings/:recordingId` | Delete the sound. A text in the draft or in a message stays. |

The sound is stored once, with the dictation, and is no file of the chat. Listing the files of the
chat, the agent, and a copy of the chat leave it out. It counts toward the
[storage limit of the chat](/en/docs/ai/chat-runtime-and-streaming#the-files-of-a-draft). It stays
after the message was sent and after the person discarded the text, until the person deletes it. It
also ends with the chat and with the person. When the person deletes a sound whose text is not there
yet, Core keeps the bytes until the text is made or discarded, and they count toward the limit until
then.

On the computer, the person finds their recordings in the files of the chat under **Voice recordings**,
where they can listen to them, save them, and delete them. To show them in an application of your
own, read them on the server with `readRecordings()` from `@k2b/cloud/ai/server`. `aiRecordingPath()`
from `@k2b/cloud/ai/solid` gives a recording a path that `conversationFileSource()` can read,
download, and delete.

A recording from before this rule is still a file of the chat. Its metadata has
`dictationRecordedAt`, and renames and copies keep it. Everybody who reads the files of the chat
gets it, until somebody deletes it. While its text is not there yet, Core also holds a working copy
of the sound. So it counts twice toward the limit until the text is made or discarded.

The operation ID is bound to user, chat, bytes, and options. Repeating it with different input
returns a conflict; repeating identical input returns the same dictation even
if the configured default model changed. Each person can have one pending dictation in a
chat. It does not block the input of anybody else. Results use public short IDs; operation IDs are client correlation.

The worker uses the pinned profile ID and rechecks model access. It also asks whether the
person may still write in the chat: before it calls the provider, every few seconds while it waits,
and again when the text arrives. If not, the dictation fails and no text is stored. The code is
`transcription_aborted` when the worker notices it while it waits, and otherwise
`transcription_chat_unavailable`.
Two concurrent jobs share the Core runtime lifecycle. Postgres leases fence
stale workers; a sweep every 15 seconds recovers missing queue delivery and
expired claims. Transient provider failures have at most three automatic
attempts. After a failure, the sound stays available for an explicit retry. A crash around provider completion
can repeat the provider request and its charge.

The live channel `draft` tells the person's own sessions that a recording changed, with an
`AiRecordingsChanged` and without audio or text. The list of the chat does not reload. A database
trigger creates the outbox entry in the same transaction as each change. Initial loading, reconnect, and
returning to a chat reload pending dictations through HTTP. A completed upload
also refreshes that query to cover completion before subscription.

Each local composer tracks the revision of the draft actually displayed and a
separate edit generation. Controller `saveDraft()` and `send()` accept explicit
`conversationId` and `expectedDraftRevision` for that binding. Without
`expectedDraftRevision`, `saveDraft()`, `send()`, and `queueMessage()` use the
newest version that the page knew at the call. While the text waits for its turn,
only the page's own writes advance that version; a newer text from another device
is a conflict. So is a stored text when the page had not read the draft yet; an
empty draft or the same text is not. A remote refresh
cannot advance the base of dirty local text. Safe unchanged sessions can append
a finished dictation automatically; changes, navigation, or reload require an
explicit **Insert**. Apply checks the revision and marks the dictation applied
in the same transaction. The text goes into the draft of the person who spoke it, and
apply needs that person themselves, as every change of a draft does. Words typed during
apply stay, and the dictation goes behind them, unless another device saved a newer draft. Conflicts never retry with an unseen
newer revision.

This worker is specific to Assistant conversations. Other applications call
`runAiTranscription()` from their own authorized service or durable worker and
own their own inputs and results.

Dictation clients can discard an upload before receiving its job ID with
`POST /api/ai/conversations/:conversationId/dictations/discard` and
`{ operationId }`. Core serializes this with start and apply, retaining a
conversation-owned cancellation marker so a delayed upload cannot recreate
the job. Repeated discard is safe. An already applied draft is preserved;
the response reports `applied` or `discarded`. The sound stays in **Voice recordings**.

Transcription attempts use AI traces and the structured-run ledger. Failed attempts
record a safe error message, a stable error code, and the trace ID. Provider HTTP
failures include the status and a diagnostic hint without retaining response bodies,
audio, or transcripts in logs. Filter Logs by `ai:transcription` or `ai:dictations`;
dictation worker entries also include the dictation ID, model profile, attempt,
and retry decision. Dictations are not workflow runs.

### Retired Assistant routines

Scheduled chat routines are retired. See [Routines became Code](/en/docs/operations/routines-to-code) for export and rebuild instructions. Existing transcript text remains readable without run controls.

### Background Assistant tabs

Hiding the browser tab does not close the visible conversation's SSE stream,
so a turn keeps streaming and its frontend tools keep running. The live socket
closes while the tab is hidden and replays the missed updates when it returns.
This does not override browser suspension, operating-system sleep, reload, or
closing the tab. Agent code execution uses the Code runner, so changing or
closing the tab does not stop it. Entering secrets and answering approval
prompts still require a client.

When code in that host calls a capability Action or sends an external HTTP
request, the chat approval names the app and Action, repeats the owning app's
review in the reader's language, and lists each reviewed value as its own row.
An Action without a review lists its input fields. The approval never shows the
raw request object, and secret references appear only by name.

Code Mode source and runtime tools do not require confirmation. Source Actions
retain permission checks and idempotency. Browser execution claims resolve a
public short turn ID to the authorized active turn's UUID before persistence.
A duplicate claim cannot repeat an interaction. A call that does not complete
returns `CodeToolFailure` (`{failed: true, error, guidance?}`), and the
server-run code tools report it to the agent as a tool error. Host failures
carry guidance to report them rather than rewrite otherwise valid application
source or repeat unchanged calls.

The execution host and its approval waits belong to one Assistant process.
Keep one Assistant replica for now: a poll or an approval that reaches another
replica marks the call lost, and temporary JavaScript state is not transferred
between replicas or recovered after a process restart. This limit belongs to
the Code Mode host work in [#47](https://github.com/k2b-dev/cloud/issues/47).
Durable call records prevent an uncertain operation from being replayed. A new run is required after
host loss. Startup and health checks are bounded independently of the user's
browser timers.

Complete active-turn snapshots replace the observed block baseline when their
attempt and sequence are current. Older snapshots cannot restore obsolete
streaming block IDs. Pending local steering remains visible until acknowledged.
In-attempt continuations publish a complete turn baseline before incremental
updates, so persisted and streamed representations do not appear together.

ZIP archives (`.zip` or `.ZIP`, `application/zip` or `application/x-zip-compressed`)
are ordinary file attachments with a download and the same 50 MiB file limit.
Uploads store their bytes unchanged; the server does not unpack archives.

Conversation multipart uploads accept an optional `directory` form field
(default `/`). The normal path validation applies.
Collisions receive a suffix; use the returned `file.path` rather than deriving
a path from the original filename.

Chat timing uses the durable user turn's wall-clock interval. Each model request
records its generation interval before tool execution; these measurements survive
client actions and executor resumption. Tool execution and approval/browser waits
use their durable audit timestamps: an approval or an answer waits until the user
gives it, a secret prompt included, and a tool the browser runs by itself waits
only until it starts. Overlapping phases are counted once. An older or
incomplete trace has no aggregate timing or token-rate estimate; the chat can
still display elapsed time from persisted messages. The chat shows a turn's work
time: wall time minus time spent waiting for approvals and other user actions.
While a turn runs, its state snapshot carries `actionWaitMs`, the time already
spent on answered waits, and `waitingSince`, the start of the wait that is still
open, by the same rules, so a client that reconnects continues the same clock
and the finished turn shows the same value. Older servers omit both fields.

A turn that is finished without a loop end of its own, such as a stop while an
approval waits or a turn the sweep finalizes, records `aborted` after a stop,
or `error` when it failed or its wait expired, as `loopDoneReason` on its last
assistant message. A failure also replaces the `aborted` that a loop cut off by
its run time limit records, so the limit never looks like a user stop. History
then shows the turn as stopped or interrupted, and a call that never ran as not
run. A call the user approved that never returned keeps its decision as
`toolOutcomes` on the message that holds the call, so history still shows its
receipt; a call whose approval nobody answered records `expired` there. A
custom approval, which code requests while its call runs, counts for that call,
and one approved request outweighs a later one that expired. Live
`message_saved` events carry usage after each model response, before its tools
finish, without rendering a second copy of the active response.

Nessi stores each server call's replay policy and whether execution started.
Cloud marks an unsafe call as started atomically before running it, under the
turn's current lease. Parallel sibling starts preserve each other's marks.
Recovery may execute a call proven not to have started; an unsafe call that
started without a result becomes `not_returned`. A saved approval alone is
not evidence that a legacy call never ran. Live approval replies carry the
provider request's `turnId`, so an expired approval cannot authorize a later
request that reused a call ID. Cloud also assigns request-scoped tool IDs
before retries and execution, retaining one ID across previews, issues, and
final call blocks. Duplicate IDs within a response remain an error.


### Failed turns

When a model sends a tool call that Cloud cannot use, for example arguments
that are not valid JSON, the chat keeps it as a failed tool step. Its error
result names the problem and asks the model to re-send the call with its exact
tool name and complete, valid JSON arguments. The step appears when Cloud saves
the response, after the other steps of that response, and stays in the same
place after reload and in history. A provider failure keeps a partial response
that has content in history, without the unusable call. A response that is
never saved, for example an attempt that exceeded the context window and that
compaction retries, shows no such step. Cloud never runs a malformed call, also
when a run stopped before it saved the error result. A response cut off at the
model's output limit runs none of its calls; each gets an error result that asks
for a shorter response.

The model may repair two such responses in a row. If its third response in a
row still has an unusable call, the turn fails with reason `failed` and keeps
the completed steps; a resumed turn counts the responses it already stored. A
response with only usable calls, or a message the person sends while the turn
runs, starts the count again. Repairs do not count as tool rounds and do not
acknowledge user steering.

Read-only capability Queries of one response run at the same time, at most four
at once; every other tool call runs alone, in the order the model sent them.
Their steps and results keep that order.

Truncated streams and provider failures end with `loop_end` reason `error`.
A provider that stops an answer itself ends the turn as failed with
`provider_stopped`: a gateway error, malformed call, content filter or refusal
can cause this, and Cloud cannot tell them apart. Its tool calls are never
executed, including on a later resume, so the chat offers **Continue**.
A loop that ends normally but whose final response has no text and no tool call
right after a round with a failed tool call fails with `tool_failed`;
rejected approvals do not count as failures. Worker recovery restores this
state from the latest stored assistant round, including repaired malformed
calls. A later text answer still completes the turn. A loop that ends normally
also fails with `provider_stopped` when its final response has no text and no
tool call and the whole turn shows no text, result, or action. A pause from
the turn's safety budget is a visible ending and keeps the turn completed. The stored
status, the completion line in a chat that delegated the work, and `cld` then
report a failure, not a success that nobody can read.

Each model `turn_start` has one `turn_end`, including errors and cancellation.
`turn_end` carries the partial assistant message with `stopReason: "error"` or
`"interrupted"` when generation failed or was stopped. It does not mean that
an answer succeeded or its tool calls ran. Partial content stays in history,
except for a context-overflow attempt that compaction may retry. Compaction replaces context only after a normal `stop` with nonempty summary
text. A failed, cancelled, truncated, tool-calling, or empty response retains
the existing context. Forced compaction fails visibly; optional compaction can
continue with the original history. Cancellation also reaches the summarizer. The chat shows
failed or interrupted content accordingly and keeps calls that never ran as
not run. Leaving the loop iteration early aborts the loop.

A failed turn records why as `meta.turnError` on the last message of its loop,
which is the user's own message when the model never answered. The code is
stable and never translated; clients word it in their reader's language:

| `code` | Meaning | A new message can continue |
| --- | --- | --- |
| `provider_stopped` | The provider ended the answer early, for example a gateway error, malformed tool call, content filter or refusal, or the turn ended without any text, result, or action | yes |
| `tool_failed` | A tool call failed and the model's next response ended without text or a tool call | yes |
| `model_unavailable` | The model service failed or timed out, also after its retries | yes |
| `quota_exhausted` | The user's AI usage limit for the period is used up, or its usage could not be measured | no |
| `context_full` | The chat no longer fits the model, also after compaction | no |
| `time_limit` | The turn's run time limit ended it; `limitMinutes` names the limit | yes |
| `step_limit` | The model profile's `maxToolRounds` is used up, or the model kept calling tools after it was asked to answer | yes |
| `wait_expired` | An approval or an answer did not arrive before the wait's deadline | yes |
| `interrupted` | Cloud stopped in an orderly way while it worked on the turn, or workers lost the turn repeatedly and it used up its recovery attempts | yes |
| `sender_refused` | The sender of the message may not go on: the person is locked or expired, or the API key, the OAuth client or the account of the program has ended | no |
| `not_allowed` | The chat may no longer use its model, apps, or background mandate, the person for whom the answer runs may no longer use the chat, AI settings offer no usable model, or the background AI budget stopped the run | no |
| `skill_unavailable` | The person can no longer use a Skill they selected for the message; `skills` holds its name when the message shows one | no |
| `failed` | Any other cause | yes |

A person can answer a step just before its turn ends, so that the model never
receives the answer. The answer is then saved with the turn, and the next
message gives it to the model. This is the same when a worker ends the turn as
failed, for example with `skill_unavailable`, and when Cloud ends it without a
worker: after repeated interruptions, past its time limit, or when no worker
took up the answer before the wait's deadline.

| The person | The chat keeps | The next model request reads |
| --- | --- | --- |
| Answered a question, or their window or computer returned a result | The answer as the result of the step | The same result |
| Declined an approval | The step as rejected | That the person declined. For a step that asked while it ran, also that earlier effects are possible |
| Approved a step that then returned nothing | The approval, with an unknown outcome | That the step returned nothing and may or may not have run |

An approval never counts as a result, because Cloud cannot prove what became of
the step. The approval itself ends with the turn, so a repeated step asks again.
When one step asked several questions, the last one counts.

A turn that the person stopped does not save such an answer. A step that nobody
answered stays without a result.

Cloud loads the Skills selected for a message again each time the turn starts or
resumes. A Skill is gone when it is no longer shared with the person, is
deleted or turned off, or its app refuses the person. The turn then ends at its
first attempt with `skill_unavailable`, before any request to the model, and the
chat asks the person to send the message again without the Skill. When several
Skills were selected, one that is gone is enough.

An outage is not lost access. When the database, the app registry, or the access
check of the Skill's app does not answer, the turn is tried again as after any
other failure. The same applies while the app is away, however long that takes:
only an app that is running and answers can refuse a person. Cloud cannot tell an
app that was removed for good, or an app's Skill that a new release no longer
ships, from an outage. A turn that selected such a Skill is therefore tried again
too and ends with `interrupted`. Deleting the Skill makes it gone at once.

After `interrupted` and `sender_refused`, the newest answer also offers to answer the same
message again. Cloud does not start such a turn by itself, so an Action that already ran is not
repeated without the person.

`AiTurn.error`, `AiConversation.runError`, and the `error` of `turn_finished`
hold the worded reason for readers without the chat view, such as `cld`: in the
turn's language, or in English when the sweep finalized the turn. When a new
message can continue, it adds that the results so far are kept and that a new
message continues the task; a failed compaction holds the reason only. A
background run that its mandate or the background AI budget blocked keeps
Cloud's own explanation there. `AiConversation.runTurnId` is the public ID of
the latest turn, which `runStatus` and `runError` describe; the messages of that
turn carry it as `loopId`. Provider failures and loop issues use fixed Cloud
diagnostics in the error log entry `AI turn failed` under `ai:executor` and in
[usage records](/en/docs/ai/usage-and-feedback#read-the-report). Provider
messages, response bodies, and tool-validation payloads do not enter these
diagnostics. Detailed tool-validation feedback remains in the authorized
conversation for model repair. A stop records no reason.

Provider history preserves each complete assistant message, including its
producing `provider` and reasoning blocks' `signature`, `redacted`, and `details`.
Those fields remain unchanged through tool-result repair and in the recent
context retained by compaction. Display and enrichment projections do not
rewrite that history.

Nessi summarizes complete exchanges. Inside a long task it can also cut
between complete batches of tool calls. The newest batch stays intact. The
checkpoint refers to the original request and follow-up instructions by
message sequence. It preserves those instructions on resume and in copies
without storing temporary file contents a second time. Cloud commits the
checkpoint and archives its prefix together. Later messages remain active.
The loop total already includes summary usage. The inference ledger counts
each provider request once, even if a checkpoint fails.

Cloud puts common rules and response conventions first, followed by tool
hints in stable name order. Organization rules can interpolate Liquid values
and keep their precedence. Turn details, the chat ID, the user, and the clock come last.
The model sees a short budget reminder near the context limit or before the
last available tool round. The runtime still enforces the limits.

Cloud rebuilds the system prompt and tool list for each turn. Compaction replaces
older turns with a summary. A provider that binds replayed reasoning to an
unchanged conversation prefix, such as current Anthropic models on newer
accounts, can reject a later request.

The next turn of the chat sees the failed turn's finished steps in its context.
A turn that ended while a call ran or waited for an approval leaves that call
without a result. Each model request answers such a call with an error result
saying it did not return and may or may not have run, right after the message
that made it; stored history keeps the call as not run. A result stored after a
scheduled result that arrived while its call ran moves up next to its call in
the request. Providers reject a history with an unanswered call or a result
apart from its call, so before, the chat's next turn failed.

### Run time budget

Administrators configure `ai.turn_timeout_minutes` in AI settings. The default
is 30 minutes; zero or clearing the field disables this run time limit. Values
must be nonnegative whole minutes. The worker snapshots the budget when it
first claims a turn. Later setting changes do not alter a claimed turn, including
lease recovery. Resuming after a human interaction uses that same configured
budget for its new running phase. Individual provider and tool timeouts and
worker leases remain independent, even with an unlimited turn budget.

The last tenth of the run time is kept for the answer: a model call that starts
in it gets no tools and is asked to answer with what the turn has done, to say
what is still open, and to tell the user that a new message continues the task.
With the default of 30 minutes, tool use ends after 27 minutes. The turn then
completes normally with that answer.

An expired execution deadline still ends the turn as failed with the reason
`time_limit`, for example when a single model or tool call outlasts the
reserve; see [Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns). It is distinct from a user's
Stop action. Continuing does not automatically replay uncertain external calls.

### Loops within a turn

A chat turn, including one that runs scheduled or in the background, watches
for two patterns that rarely lead anywhere:

- the same tool called with the same input fails twice;
- six calls in a row to `search_tools`, `list_apps`, or `load_tools` without a
  working step that completed.

The first time a pattern appears, the next model call gets a short hint to
change its approach or tell the user what blocks it. When either pattern
appears again after its hint, also with another tool or input, the next model
call gets no tools and is asked to answer with what the turn has, say what
blocked it, and what the user can do. The turn then completes with that
answer. A rejected approval is the user's decision and does not count as a
failure. After the search hint, loading a tool that a search found is still
allowed; another search, or a load that adds no tool, continues the pattern.

The counts belong to the turn since its start or its latest steering message.
When a turn resumes after an approval or on another worker, its finished calls
count again, including rounds that compaction archived, but a hint given
before is not remembered, so the pattern gets one more hint. A steering
message starts these checks over: the turn continues with tools, also after a
loop's final answer, unless it is in the last tenth of its run time or has
used up the model profile's `maxToolRounds`.

The model profile's `maxToolRounds` ends tool use the same way; see
[Models and providers](/en/docs/ai/models-and-providers). If the model still
calls a tool in a model call without tools, the turn ends as failed with the
reason `step_limit` instead of continuing without them. Each hint logs the warning `AI turn got a loop hint`
and each switch to the final answer logs `AI turn answers without further
tools`, both under `ai:executor` with the conversation and turn IDs.

### Automatic turn safety budget

Only turns with an explicit non-person trigger (such as an automation or another
chat) have the automatic input, call and output allowance. Missing triggers,
including legacy turns, keep person limits. Service accounts, also
with a delegated user, are treated like people unless an explicit non-person
trigger says otherwise. Code review revisions retain `CODE_AUTHORING_TURN_BUDGET`;
they acquire neither an automatic inference allocation nor its per-call output
ceiling or 32k compaction threshold.
`AUTOMATION_TURN_BUDGET` allows 192,000 cumulative input tokens, 12 model
attempts and 12,000 output tokens, with at most 4,096 output tokens per call,
regardless of the model's price. The values come from a measurement of twenty
briefings and thirty number posts on 16 November 2026: the largest briefing
read 178,000 input tokens in nine calls. Chat calls, transient provider
retries and automatic compaction share the allowance. Worker recovery reads
the whole turn's usage once; a recovered call without usage reserves 64,000
input tokens and the per-call output ceiling. Admission uses the same
conservative request estimate as the authoring guard and keeps higher reported
usage. These are safety estimates, not an exact provider invoice ceiling.
Steering by a person does not reset the trigger or refill the allowance.

At the limit Cloud persists a localized stop notice without another model
call. Existing results remain visible. Continuing requires the person's
explicit follow-up through the normal send path; reload and reconnect do not
restart the work. A number post reads the whole chat history, so automatic
turns compact a history above 32,000 estimated tokens even when the model has
a larger context window. Turns a person starts keep the model's normal
compaction threshold. Archived messages stay visible, but cannot be retried in
place.

### Code authoring safety budget

For a turn started by a person or a Code-review revision, invoking a lasting Code
authoring tool or selecting the authoring Skill allows at most 90 model attempts, followed by at most
one tool-free closing attempt after all existing drafts are submitted. Priced
models on Assistant chat turns with an effective finite cost limit have no additional cumulative
input-token limit. All other models admit at most 5,760,000 cumulative input tokens,
including instructions, conversation and tool schemas. Provider retries and
automatic compaction share the turn's attempt and, when applicable, token allowance. Previously loaded tools alone do not activate
the allowance in a later turn. Admission reserves the input estimate; reported input replaces it when higher. These
estimates use the same four-characters-per-token convention as AI accounting,
so they are a safety budget rather than an exact provider invoice ceiling.

The same Code authoring error gets an initial attempt and two retries.
Different diagnostic codes, source locations, messages, and assertion paths
are separate errors; an undifferentiated failed check is not an error identity.
Changing a fixture title, source text, or switching between test and simulation
does not reset that error count. Successful fixtures that deliberately test
an error do not count as failures. A response containing several checks cannot
run more identical failing checks than this allowance.

When all drafts in the turn have been submitted, reaching an authoring
bound permits exactly one closing model call without tools. Gustav describes the
submitted work and any requested work not yet started. Cost admission still applies;
without an effective finite cost allowance, the closing request must fit the remaining
token allowance. Only a successful closing answer removes the pause notice. A later
edit, another unfinished draft, or insufficient closing allowance still requires a pause.
A tool call, provider failure or rejected cost admission during that closing attempt
persists the pause receipt and completes the turn. Cancellation keeps its normal abort behavior.
Automatic turns retain their own input, output and call allocation; a closing
answer never extends that allocation.

At a bound with unfinished work, Gustav completes the current tool, skips remaining authoring tools
in that response when the repair allowance is spent, and ends with a short
persisted receipt in the chat. Assistant renders it in English or German as one
neutral notice: one sentence says Gustav is taking a break; a quiet line names
the reason (the same problem repeated, the step limit or the work allowance)
and whether a draft or version is saved. The pause has no checklist.
The receipt contains counts, so it does not
invent a saved version's number. This summary comes from settled tool results,
not model prose; a later draft edit invalidates earlier passing checks. No
additional model call writes the notice. Saved results and the server-held
draft remain available. The receipt describes the state at the stop, rather
than promising indefinite draft retention. Forks omit this conversation-bound
receipt because they do not copy its draft. **Continue** starts a new turn through the normal
message send path only after a click; rendering, reconnecting and reloading
never resume work. The action is disabled during other work and while sending;
a failed send keeps the notice with a retry explanation. Sending, failure and
temporary blocking use the quiet line's reserved space, keeping the card and
its action in place. On narrow chat columns the action fills the row below
the text and remains neutral with an outline in every width. Its place stays
reserved while the receipt belongs to the newest turn, including before turn-end.
A newer message or turn makes the receipt historical and releases that space;
a historical pause offers no continuation action. Stopping does not
submit or activate the draft. Hosts of `createAiChatTimeline` provide localized
presentation with `AiChatActions.renderCodeAuthoringStop`, whose reactive third
argument reports whether a newer message or turn has superseded the receipt, and use
`useAiChatActions()` from `@k2b/cloud/ai/ui` for the shared continuation action.
Worker recovery restores provider usage and check failures for the whole turn,
including archived messages. Missing provider input usage reserves 64,000
estimated tokens per call on recovery, rather than spending the entire turn
allowance. Steering does not refill this safety budget.

These are authoring limits, separate from the configured Assistant cost
allowances, which still apply to every provider call. The F7 per-attempt and
daily AI allowances apply to AI invoked **by saved Code**. They do not fund
Gustav's interactive authoring, and an unpriced model supplies no conversion
from those monetary allowances to authoring tokens.

The attempt allocation uses the default 30-minute turn and the provider's
60-second first-byte timeout as reference windows: one call and the existing
two malformed-response repair attempts per window give `30 × 3 = 90` attempts.
This is an operational capacity allocation; streaming calls can take longer or
shorter than a minute, and the configured turn deadline still applies. Models
without an effective cost limit receive 90 half-reference-window inputs: `90 × 64,000 =
5,760,000` tokens. A half-window also estimates a recovered call without usage
and reserves room before compaction, whose source is bounded to 60,000 characters.
The repeated-error allowance remains an initial attempt plus two retries.
The token allowance is lifted only when `aiQuotas.assertAllowed` confirms a finite
cost limit without bypass for the executed model and subject. Disabled cost limits,
unlimited grants, bypasses, free models and missing prices retain the 5,760,000-token
allowance. A missing turn trigger follows the person allocation, including service
accounts acting for a delegated user; review revisions do too.

After a successful check of a Code's draft, later requests replace its earlier
SDK dumps with a short reload note. The complete results stay in conversation
history. Gustav can request fresh signatures when editing again. Normal model
compaction remains available for earlier turns and smaller context windows,
subject to the same authoring allowance. Authoring asks for compaction when
history exceeds the half-window reserve, so a model with a large window does
not wait until history alone exceeds the turn allowance. There is no separate fixed request
ceiling that could permanently block a long conversation. The representative
context regression fixture pins requests below the 32,000-token planning size.

### Transient provider failures

A chat turn, including one that runs scheduled or in the background, repeats a
model call that failed before the model produced any output because of HTTP
408, 409, 425, 429 or 5xx, a lost connection, or a provider first-byte or idle
timeout. It retries at most twice. The wait follows the provider's
`retry-after-ms` or `Retry-After` header, otherwise 1 and then 4 seconds. A
requested wait over 60 seconds, or one that would end after the turn's run time
limit, is not started; the turn then fails as `model_unavailable`. Stop ends a
wait at once.

A failure after the call streamed text, reasoning, or a tool call still ends
the turn, because streamed output cannot be taken back. Context overflow goes
to compaction, and other errors fail the turn without a retry. Each attempt is a
separate provider call with its own admission, quota check and
[usage record](/en/docs/ai/usage-and-feedback#read-the-report).

While a call waits, the stream sends `provider_retry`. The controller marks the
active turn with `providerRetry: true` until its next event. A state snapshot
never carries it; the controller keeps the mark through a snapshot at the
retry's own position, so subscribing again during a long wait does not end it.
Meanwhile the work line of the live turn in the chat timeline
of `@k2b/cloud/ai/ui` reads **Reconnecting** and its clock stands; a turn
without a work line yet shows a **Reconnecting** row at its end. `cld assistant`
prints `model: reconnecting`
to standard error or writes a `provider_retry` JSONL line. An `assistant` CLI
plugin from an earlier release stops following the turn at this event; see
[Conversation streams announce provider retries](/en/docs/reference/deprecations-and-migrations#conversation-streams-announce-provider-retries).
Each retry logs the warning `AI provider call retried` under `ai:executor` with
the retry number, the wait, and the failure kind and message.

### Conversation completion

`AiConversation.done` is a nullable override: `true` means finished, `false`
keeps the chat active, and `null` uses automatic completion after seven days
without use. `isDone` exposes the effective result; `lastUsedAt` tracks opening,
reading, new turns, and delivered messages independently from metadata updates.
Queued, running, and waiting turns prevent automatic completion.

`PUT /api/ai/conversations/:id/done` accepts `{ "done": true }`,
`{ "done": false }`, or `{ "done": null }`. Only the owner can change it;
explicit completion while a turn is active returns 409. New turns clear an
explicit finished choice to automatic, but preserve explicit active choices.
Completion preserves history, files, access, and pinning; it is separate from
archiving. The migration preserves previously finished chats as `true`.

List and page filters `done=true|false` use the effective state. Omitting the
filter includes both states. The sidebar lists up to 40 active chats, pinned
ones first, and then offers the list of all chats; finished chats remain paginated. Time-based state is
recomputed on reads without a background job or destructive archival.

`aiConversations.getLatestTurn` reads the newest turn for an already-authorized
conversation, including its model profile; it does not authorize access itself.

Pinned chats always remain active, overriding explicit or automatic completion. Unpinning reveals the underlying completion choice again. The sidebar hides the Done action for pinned chats; pinning and unpinning are available directly in the chat preview.
