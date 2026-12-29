---
title: Retry and concurrent Spaces task writes
navTitle: Spaces task writes
section: Reference
order: 1260
description: Change assignees, titles and repetitions safely and retry task creation without duplicates.
tags: [spaces, api, cli, concurrency]
updated: 2026-12-29
---

# Retry and concurrent Spaces task writes

All routes below use public Space, column and item IDs. They require current
Space write access. The typed Spaces browser client exposes the same request
and response fields.

## Change individual assignees

Send `PATCH /api/spaces/:spaceId/items/:itemId` with
`{"addAssigneeIds":["<account-uuid>"],"removeAssigneeIds":[]}`. Additions and
removals apply to the current list under the item's write lock. Independent
concurrent changes are kept. Adding someone already assigned or removing
someone absent has no further effect. Assignees must have access to the Space;
a task has at most 100 assignees.

Use either these deltas or `assigneeIds`, the existing whole-list replacement.
Mixing them or adding and removing the same ID returns 400. Removing a claim
holder keeps the existing claim-ID and takeover checks. The response is the
updated item.

CLI: `cld spaces set Item01 --add-assignee me --remove-assignee <account>`.
Both flags are repeatable. `assign`, `--assignee` and `--clear-assignees` keep
their explicit replacement behavior. The `spaces.task.update` capability uses
`addAssigneeIds` and `removeAssigneeIds` too.

## Check the title you edited

Send `PATCH /api/spaces/:spaceId/items/:itemId` with
`{"title":"Next","expectedTitle":"Original"}`. The server compares the exact
previous title under the write lock. A mismatch returns HTTP 409 with
`code: "TITLE_CONFLICT"` and applies none of the request's changes. Read the
current item, keep the person's draft and let them review the current title
before retrying. A successful response is the updated item.

`expectedTitle` remains optional in the REST API for existing integrations.
The web editor sends it. A `spaces.task.update` title edit requires it so an
approval remains tied to the title the caller read.

CLI: `cld spaces set Item01 --title "Next" --expected-title "Original"`.
When the flag is omitted, the CLI uses the title it resolves before writing.

## Check a description before saving

The same PATCH route accepts `expectedDescription` for tasks and events.
Pass the exact Markdown you read, including `null` for a missing description.
For example, `{"description":"Bring the plan","expectedDescription":null}`
adds a description only if the item still has none. A mismatch under the
write lock rejects the entire patch with HTTP 409 and `DESCRIPTION_CONFLICT`.
Omitting the field skips this check. The detail view and the form that edits
an item keep the draft and show the current description for comparison before
a retry.

## Check the repetition of an event

The same PATCH route accepts `expectedRecurrence`. Send the `recurrence` you
read, or `null` for an event that did not repeat, whenever you change how an
event repeats or move a whole series:
`{"recurrence":null,"expectedRecurrence":{"rrule":"FREQ=WEEKLY;COUNT=5","dtstart":"2027-03-01T08:00:00.000Z"}}`.
The server compares it under the write lock. If somebody changed, ended or
removed the repetition meanwhile, or gave the series another start, it answers
HTTP 409 with
`RECURRENCE_CONFLICT` and saves nothing of the request. Read the event again and
let the person see it as it is now. Do not send the old repetition or time again
on your own: the first event may have another time, and events that were changed
on their own may be single events. The form in Spaces shows the current event,
and the person sets a repetition again if they still want it.

- **What counts:** the frequency, the interval, the weekdays, the number of
  events and the last day, in the time zone of the person.
- **The start:** `dtstart` counts when the patch sets a new `startsAt`, `endsAt`
  or `recurrence`, because they were chosen for the start that was read. A series
  that somebody removed and set again can have the same rule and another first
  day. For an event whose `dtstart` is `null`, send its `startsAt`. The start does
  not count when `recurrence` is `null` and the patch sets no new time.
- **What does not count:** `exdate`, the order of the parts and the way the end
  is written.

If you send the rule without `dtstart`, the start is not compared, and your patch
can move a series that somebody gave another start meanwhile. Send both as you
read them.

Omitting the field skips this check. An update that an organizer sends by mail
replaces the event and compares nothing.

CLI: `cld spaces set Item01 --starts-at … --ends-at … --expected-recurrence "FREQ=WEEKLY;COUNT=5" --expected-start 2027-03-01T08:00:00Z`,
or `--expected-recurrence none` for no repetition. A rule without
`--expected-start` is sent without `dtstart`. When both flags are omitted, the CLI
uses the repetition and the start it reads before writing. The `spaces.event.update` capability accepts
`expectedRecurrence` too.

## Send only what changed

A field that the patch leaves out keeps its current value. The form that edits
an item relies on this: it compares every field with the value it opened with,
or loaded since after a `RECURRENCE_CONFLICT`. It sends only those that differ,
so a save keeps what someone else changed in the other fields meanwhile. An
emptied field is sent as `null`, or as an empty list for tags. A save without a
difference sends nothing.

- **Time of an event:** `startsAt`, `endsAt`, and `allDay` are one entry. When
  one of them or the repetition changed, the form sends all three with
  `expectedRecurrence`. Sent one by one, they could combine with someone else's
  change into an event that nobody wanted. Only removing the repetition goes
  without a time that nobody changed, because the
  [event that stays](/en/apps/spaces/automation#stop-a-series-from-repeating) may
  have its own. `deadline` and
  `estimatedDurationMinutes` are fields of their own.
- **Repetition:** the form sends `recurrence` when the person changed it. When a
  series moves to another day, its weekday and its last day are part of that
  change.
- **Title and description:** the form sends them with `expectedTitle` or
  `expectedDescription`.
- **Assignees:** the form sends `addAssigneeIds` and `removeAssigneeIds`.
- **Tags:** `tagIds` replaces the whole list, and there is no way to add or
  remove a single tag. When two people change the tags of an item at the same
  time, the last save wins.

## Retry creation after an uncertain response

Send `POST /api/spaces/:spaceId/items` with the usual create fields plus
`requestKey`, a nonempty string of at most 200 characters. Generate one key per
logical create and retain it with the unchanged request until the result is
confirmed. The server stores the receipt in the same transaction as the task,
activity and outbox. Concurrent or later retries by the same actor return the
first item response for **24 hours**, including its original values. Reading
the item afterwards returns its current values. The same key from a different
actor identifies a separate create.

A changed request with the same key returns HTTP 409 and
`code: "IDEMPOTENCY_CONFLICT"`. If the created item was deleted or moved out of
the Space, the replay returns HTTP 409 and `code: "CREATE_RESULT_GONE"`.
Replays require current Space write access. After 24 hours the key may create
a new item; expired receipts are purged by an hourly maintenance job in bounded batches.
Unkeyed REST requests retain their existing behavior and may duplicate on retry.

CLI: `cld spaces add "Roadmap:Write notes" --request-key <stable-key>`.
Without that flag, each CLI invocation generates a new key. Web create forms
keep the key for a retry of unchanged input. The `spaces.task.create` Action
uses the invocation's required idempotency key; repeat the same key and input.

## Read what changed

`GET /api/spaces/:spaceId/items/:itemId/activity` returns the item's history,
newest first. Each entry has a `row` for people: `summary` says what happened,
with the new value, and `details` holds the lines the summary leaves out. That
is the value before (`Before Open`), or every changed field with both values
when one entry stands for several changes (`Status: Open → In progress`).
`details` is empty when the summary says it all.

An entry keeps both values of the title, status, priority, due date, time,
estimate, place, tags, assignees and the words of a checklist entry. Of the
description, link and repetition it keeps only that they changed. Entries from
before this was recorded have no values.

- A write that changes nothing records nothing. This includes a new place in
  the same status.
- The changes one person makes to an item's fields within an hour share an
  entry. It names the first value before and the last value after. A field that
  is back at its first value is left out, and an entry without a change left is
  removed.
- `metadata.changed` still names the changed fields.

## Use Actions from background work

`spaces.task.create`, `spaces.event.create`, `spaces.task.update`,
`spaces.item.reference.add`, `spaces.comment.create`, and `spaces.item.tags.set`
declare an explicit `silent: "shared"` policy.
Background callers still need current write access to the target Space and an
authorized mandate. The policy grants no access. In signed-in personal chats,
`spaces.task.create` and `spaces.event.create` use `chat: "automatic"` for
plain creation. Assistant checks each call and sends its own idempotency key.
For other scoped changes, people can remember approval for the Space or,
when adding comments, for the item.

Plain task and event creation, linking an existing Cloud resource, adding a
comment, and replacing item tags can run under that policy. Comments keep their
required idempotency key and are authored by the calling person or eligible
service account. Comment editing and deletion keep their existing policies.
Creation with a template always asks because the template
can supply additional fields. Creation with assignees and any task update that
supplies an assignee replacement, addition, or removal always ask because they
affect other people. Those calls cannot run unattended, even with a remembered
Space approval. Template changes and deletion keep their existing approval
requirements. Task title updates still require `expectedTitle`.

Reviews are available in English and German and retain the complete proposed
fields, including long descriptions, in the review's content view.

## React to Spaces events

Spaces declares `comment.created`, `item.updated`, and `item.due` alongside
`item.created` and `item.completed`. Every event has a Space as its place and
only public resource references. `item.updated` adds a bounded `changed` list
(`assignees`, `due`, `status`); the event contains no field values or content.
Read the current item or comment through its permission-aware capability.

No-op writes emit no update. Changing assignees through `task.update`, including
add/remove deltas, uses the same event path as API and CLI writes. The existing
`involves_people` review still requires confirmation for these calls.

Due events fire once per task and due value, with a global limit of **524 per
minute**. They fire when the due time is reached after the first successful due
sweep; there are no events for tasks that were already overdue at that first sweep. All-day deadlines
use midnight in `app.timezone`. See
[Built-in resource events](/en/docs/platform/app-events#built-in-resource-events)
for eligibility, retries, overdue tasks, and delivery authorization.
