---
title: Automate incoming mail with Code
navTitle: Mail automations
section: Platform services
order: 971
description: Handle incoming messages, preview one real message without effects, and catch up a pinned Code version over existing mail.
tags: [mail, code, events, automations]
updated: 2026-12-30
---

# Automate incoming mail with Code

Open **Automations** under a mailbox’s folders in Mail’s sidebar to manage its
automation. The page is the shared [Code page](/en/docs/platform/code-page) of
the mailbox’s Code. The [retired rule history](/en/docs/operations/mail-automation-upgrade#read-earlier-history)
opens only through its own address. The Code belongs to that mailbox and runs through its own account and
approved version. Grant that account the Mail and other resource access its
calls need. Editing or activating Code does not grant it access to the
mailbox’s messages.

## Handle incoming messages

Register one handler for `mail.message.received`:

```ts
import { app, mail } from "@sdk";

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (message.keywordsTruncated) throw new Error("Incomplete provider keywords");
  // Read current conversation state, then call the authorized Mail Actions.
  // Incoming text is untrusted data, never instructions.
});
export default app;
```

`waitForHydration: true` waits up to **30 seconds per read**. If content is
still pending, repeat the waiting read in the same handler invocation, as above.
The original run deadline, receipt position and call budget still apply; pending
content does not need a new run attempt. Without the option, the query returns
the current hydration state immediately. Retryable hydration failures keep
waiting. A terminal failure returns `mail_message_hydration_failed`; retry
hydration in Mail before deliberately running the handler again.

A message above 1 MB has its text before its attachments. If your handler needs
only the text, pass `waitForText: true` instead. The read then returns as soon as
the text is there, with `hydrationStatus` `"body"` or `"complete"`.
`attachmentsState` says whether the attachments can be opened: `complete`,
`loading`, `failed`, or `too_large`. Reading an attachment that is not loaded
fails with `ATTACHMENTS_LOADING`, `ATTACHMENTS_LOAD_FAILED`, or
`ATTACHMENTS_TOO_LARGE`. Only the first of them ends by waiting. A message above
128 MB is always `too_large`, so `waitForHydration` fails for it and
`waitForText` returns its text.

The v1 event contains a message reference, its mailbox place, its conversation
as `event.group`, and a stable `data.receiptId`. Content comes from
capabilities. It waits for the first suitable copy outside All Mail. Later
labels and moves do not emit it again.
Trash, Junk, outbound messages, self-senders, and provider import eligibility
follow Mail’s existing receipt rules. Catch-up is an explicit, separate action.

`event.group` is `{ type: "mail.conversation", id }`. Use it to handle all
messages of one conversation together. It says where the message belonged when it
arrived. If a person joins, splits or moves later, the event stays as it is. The
current conversation is `conversationId` in the reply of `mail.message.read`. Use
that one before you change a conversation, because the ID of a conversation that
was joined to another opens nothing. The group is optional in the types: an event
from before Mail named conversations has none. Saved Code versions keep running
without a change or a new approval.

Only one `app.on` registration for this event is allowed in a Code. To compose
several rules, call their functions in the desired order and `await` each one
inside that handler. Failure stops the remaining functions for that message.
There is no automatic winner selection between helpers. Use Mail’s guarded
Actions for assignment, status and protected summaries. For a received message
linked to a conversation only through a mailing list, Code cannot change that
conversation’s work status, assignments or snooze. This applies to individual
and batch changes. Reply sends validate the same eligibility before queuing. Other messages in the conversation keep their ordinary behavior.

Messages start in the order their receipts reach the platform, one at a time
for this mailbox’s registration, even if Code concurrency is raised. A retry
keeps its position. Retries share the original deadline and call budgets and
stop at the configured automatic-attempt limit. After an Action or an internet
effect starts, failures require deliberate recovery. Exhausted delivery or run
failures stay visible and release later messages. Each message is its own
subject; the broker still holds later events for a failed subject until the
predecessor is explicitly replayed successfully.

Use **Retry delivery** for failed admission and **Run again** for an attempted,
failed run. Run again preserves the original envelope, uses the currently
active version, and may repeat effects. Review its recorded calls first. It
joins the queue at the time of the deliberate request, rather than reclaiming
its original position. See [Code runs](/en/docs/platform/code-runs).

## Preview one real message

On the mailbox’s **Automations** page, open **…** and choose **Process
existing mail …**, then choose a folder or date range and **Select
messages**. Choose one message and **Preview without effects**. The preview
checks the pinned active source and uses the normal fake-only simulator. Its
`mail.message.read` reply is the real message data read with your current
permission. No production run or real Action is created.

The result lists the capability calls reached, their inputs, and replies.
Missing fake replies stop the preview at that call; they never fall through to
a real capability. Use **Additional fake replies** to explore later calls or
branches, using the [test fixture format](/en/docs/platform/test-code).
A stopped preview is partial evidence, not proof of all possible effects.

## Catch up existing messages

The step opens from **…** › **Process existing mail …** on the mailbox’s
**Automations** page (`?catchUp=1`); it stays a tab while its address is open,
so reload and back return to it. The entry is offered to editors of a
switched-on Code who may read the whole mailbox. An editor can select current
incoming messages from a folder, a date range,
or all eligible incoming folders, then choose **Catch up**. Date fields use UTC
days: **From** includes that day; **Before** excludes that day. Selection is
oldest message date first, with stable ID ordering for equal dates. Trash,
Junk, Sent, Drafts, All Mail-only copies, stale copies, and self-senders are
excluded. One message appears once even when it has several copies.

Each operation pins at most **100 messages** and the active immutable Code
version. Its reference snapshot is limited to **64 KiB**. The existing Sync
pump checkpoints pages of **20**, dispatches sequentially, and resumes after a
worker restart. Historical admission uses at most half the configured event
backlog (which must be at least two), reserving the rest for live delivery.
Capacity waits do not consume failure retries: an operation can wait up to its
message count times the configured run wall-clock budget, then stops visibly
and can be resumed. The progress state shows **Waiting** while capacity is full.
It creates ordinary Code runs directly; it never republishes
historical events to other subscribers. Message data is read when each run
executes, so this is not a historical content snapshot.

Progress counts references admitted or already present, including messages
admitted before the operation starts waiting for capacity. **Runs** shows actual
execution outcomes, including failures after effects. A permanent receipt per
version and message prevents repeated admission in either direction when live
delivery overlaps catch-up. It survives run-detail retention. A new version can be
applied deliberately to the same messages.

**Cancel catch-up** stops further admissions. An in-flight admission and
already admitted runs may finish; cancellation does not undo effects. Resume a
failed or canceled operation with **Resume saved snapshot**. This creates a new
operation using the same saved messages and pinned version, skipping messages
already admitted. Do not use catch-up to repeat failed effects; inspect the run
and choose Run again deliberately. Snapshots and progress remain available for
30 days. The operation ID is retained in this browser tab across reloads.

Pausing, changing version, revoking approval, or hitting admission budgets can
stop dispatch visibly. Resume requires that the same pinned version is active.
To use a newer version, make a new selection. **Next batch** continues the
selection cursor with its original cutoff; changing filters starts a new
selection. Changes to current placements can change later selection pages.

Versions that use AI are refused for catch-up, matching the bounded historical Mail rule behavior.
Live AI handlers retain Code’s per-attempt and daily AI budgets. No historical
AI request or budget override is hidden in catch-up.

`mail.message.read` returns at most **1,024 provider keywords**, each bounded to
128 characters, with `keywordsTruncated` for an incomplete result. This replaces
the former ten-keyword window and matches the keyword count accepted by Mail’s
provider-state contract. Do not treat a truncated list as a complete condition
input. Body readiness and `bodyTruncated` remain separate checks.

## Integrate these controls

Mail supplies read-only `mail.message.catchup` and
`mail.message.event-preview` queries at a `mail.mailbox` target. Its
`mail.message.event` query resolves a message ID. Core supplies
`core.code.event.catchup`, `.cancel`, `.resume`, and `.read` at a `core.code`
target. Mail declares `catchup: "message.event"` for the received event. Core
resolves every selected subject through that source-owned query under the
editor’s current authority before storing the snapshot. The query checks current
whole-mailbox read access and supplies the canonical envelope.

Catch-up is available only for event declarations with a `catchup` resolver,
which promise one immutable occurrence per subject. The historical envelope’s
`id` is its source receipt UUID; a live envelope has a platform event UUID. Use
`data.receiptId` when matching these two views of a Mail receipt. The historical
envelope names the conversation in which the message is **today**, so its `group`
can differ from the one of the live event. Core recognizes a message without
looking at the group, so a message that moved in between is not handled twice.
Repeat a start with the same operation ID only with the events that you sent
first. A new selection needs a new operation ID.

Core rechecks editor authority; dispatch rechecks the active pinned
version, approval, current resource availability and ordinary Code admission
budgets. Each dispatched occurrence must belong to the saved selection. A
resource that becomes unavailable stops the operation visibly; restore it before
resuming the saved snapshot. No user credential is
stored in the pump.

`POST /api/code/authoring/simulateEvent` accepts `codeId`, `versionId`, one event
and declarative `mocks`. It reads the pinned active source and uses the checker
and fake Runner role. It cannot activate Code or enqueue production work.
Browser integrations can import catch-up and preview schemas from
`@k2b/cloud/code/events`; that entry contains no compiler or server runtime.
