---
title: Automate Spaces
navTitle: Automation
section: Work
order: 132
description: Schedule tasks with feat/code, use the Spaces CLI and capabilities, and react to resource events.
tags: [spaces, automation, code, cli, capabilities]
updated: 2027-01-02
---

# Automate Spaces

Schedule a task with [feat/code](/en/code/use-cases), work from the
[terminal](#automate-spaces-from-the-terminal), or call
[capabilities](#assistant-workflows) from another application.
Each call checks your current access to the Space.

## Create a weekly task with feat/code

Create **Plan the week** every Monday at 09:00 Berlin time. Personal Code runs
as you. You need **Edit** access to the Space. Leave the task unassigned so the
schedule can run without asking for confirmation.

Replace `work` with your [Cloud CLI](/en/docs/operations/cli-administration)
profile. Install the two plugins if needed, find the Space ID, and create the project.

```bash
cld --profile work plugins install code
cld --profile work plugins install spaces
cld --profile work spaces ls --json
cld --profile work code init --title "Weekly planning"
```

Open `code/me/<Code-ID>` using the ID printed by `init`. Run
`cld --profile work code sdk pull` there. Replace the contents of `code.ts`
with the following code. Use your Space ID wherever you see `Spc001`,
including in the test below.

```ts
import { app, spaces } from "@sdk";

const destination = spaces.space("Spc001");

app.schedule(
  { cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "weekly-planning" },
  async ({ scheduledAt, runId }) => {
    await destination.task.create({
      title: "Plan the week",
      idempotencyKey: `weekly-planning:${scheduledAt ?? runId}`,
    });
  },
);

export default app;
```

The key stays the same when a scheduled run is retried. A manual run gets its
own key. Keep the schedule's `name` stable when editing the Code.

### Test without creating a task

Run `cld --profile work code check`. Look for one schedule and
`spaces.task.create` targeting your Space. Create the `test` directory and save
this [mock response](/en/docs/platform/test-code) as `test/weekly-planning.json`.

```json
{
  "version": 1,
  "name": "Create a weekly planning task",
  "now": 1797235200000,
  "seed": 1,
  "mocks": [{
    "operation": "spaces.task.create",
    "target": { "type": "spaces.space", "id": "Spc001" },
    "input": { "title": "Plan the week" },
    "replies": [{ "ok": true, "data": {
      "kind": "task", "id": "Itm001", "spaceId": "Spc001", "columnId": "Col001",
      "title": "Plan the week", "titleTruncated": false,
      "description": null, "descriptionTruncated": false,
      "completedAt": null, "assignees": [], "tags": [], "relationsTruncated": false,
      "createdAt": "2026-12-14T08:00:00Z", "updatedAt": "2026-12-14T08:00:00Z",
      "deadline": null, "deadlineAllDay": false, "estimatedDurationMinutes": null,
      "activeBlockerCount": 0, "priority": null
    }}]
  }],
  "runs": [{
    "entrypoint": "weekly-planning",
    "scheduledAt": "2026-12-14T08:00:00Z",
    "expect": { "ok": true, "calls": [{ "operation": "spaces.task.create" }] }
  }]
}
```

Run `cld --profile work code test`. The test passes when the schedule makes
one matching call. It writes nothing to Spaces. If the mock does not match,
check the Space ID in both files and the title in `input`.

### Switch on the schedule

Run `cld --profile work code submit`. On the Code page, review the version,
obtain any required approval, then choose **Switch on**. See the
[Code walkthrough](/en/code/first-code) for the full workflow.

To create **one real task now** instead of waiting until Monday, run these
commands in the project folder.

```bash
cld --profile work code run weekly-planning --key first-try
cld --profile work code runs
```

Open the Space's **List** and look for **Plan the week** in the first open
status. Unassigned tasks stay out of **For me**. Reuse `first-try` only to
retry this start. The next Monday run still creates its own task.

Creating a task with `assigneeIds` or a template requires confirmation.
Changing assignees later also requires confirmation. [These actions cannot run unattended](/en/docs/reference/spaces-task-mutations).

In a signed-in chat, Assistant creates ordinary events and tasks without
asking. You can request several events in one message; Spaces checks your
write access for each one. For task edits and tag changes, you can let
Assistant remember your approval for the same chat and Space. Deleting an
item always needs its own decision.

## Automate Spaces from the terminal

### Check your tasks from the terminal

```bash
cld --profile work spaces ls "Product" --mine --json
cld --profile work spaces show "Product":"Review the homepage" --json
cld --profile work spaces show "Product": --json
```

Spaces accept an ID or exact name. Items accept an ID or
`<space>:<exact-title>`. There is no default Space. An ambiguous address fails
with candidate IDs. Retry with one of those IDs. Persist IDs in scripts because
names can change. JSON resource objects include a `permalink` for links.

```bash
cld --profile work spaces add "Product":"Write release notes" --json
cld --profile work spaces set "Product":"Write release notes" --add-assignee me
cld --profile work spaces done "Product":"Write release notes"
```

`assign` and `--assignee` replace the assignment set. Prefer
`--add-assignee`/`--remove-assignee` when changing individual assignments.
Use `--from <file|->` for long Markdown, `--json` for structured output and
`--jsonl` for supported lists. Deletion needs `--yes`.

| Task | Commands after `cld --profile work spaces` |
| --- | --- |
| Read and filter | `ls`, `show`, `activity` |
| Create or change | `add`, `set`, `mv`, `done`, `reopen`, `due`, `rm` |
| Reuse work | `templates ls`, `templates show`, `templates add`, `add --template` |
| Coordinate workers | `work`, `claim`, `release`, `progress`, `deps`, `show --context` |
| Discuss and link | `comments`, `reactions`, `checklist`, `attachments`, `references`, `links` |
| Plan dates | `calendar`, `overlap`, `invitation context`, `invitation draft` |
| Share | `access list`, `access grant`, `access set`, `access revoke`, `access search-principals` |

Run `cld --profile work spaces help` or a command's `--help` for flags.

## API reference

| Caller | Use |
| --- | --- |
| Spaces browser or external HTTP client | [Spaces HTTP API](/en/apps/spaces/api) |
| Terminal | `cld --profile work spaces` |
| Assistant, MCP, Code, or another Cloud application | Capabilities through Core |

### Assistant workflows

Discover the installed contract with `cld --profile work capabilities catalog --json`,
or pull the generated SDK for your Code. Capability names below include
the `spaces.` prefix. Queries need View access. Item changes need Edit.

| Goal | Capabilities |
| --- | --- |
| Find a destination | `spaces.space.browse`, `spaces.space.read`. Use `minimumPermission: "write"` to find writable Spaces |
| Find people or service accounts | `spaces.space.assignee.list` with `spaceId` |
| Read work | `spaces.task.focus` across Spaces, `spaces.task.list` and `spaces.event.list` in one Space, `spaces.item.read` for full details |
| Create work | `spaces.task.create` and `spaces.event.create` with optional template defaults |
| Update a task | `spaces.task.update`, `spaces.task.set-completed`, `spaces.task.checklist.*`, `spaces.task.blocker.*` |
| Read dates and activity | `spaces.event.agenda`, `spaces.space.activity` |
| Discuss and link | `spaces.comment.*`, `spaces.reaction.add/remove`, `spaces.item.reference.*`, `spaces.item.tags.set` |
| Reuse defaults | `spaces.template.list/read/create/update/delete` |

Read an item before replacing its content, and resolve assignees through
`spaces.space.assignee.list`. List previews can omit people, tags, and content.
Use counts and truncation flags rather than treating a preview as complete.

### Call capabilities with a Space target

Resource Actions take the Space beside `input`. The creation input has no
`spaceId`. Item, column, tag, and template IDs must belong to the selected Space.
For example, the invocation body for `spaces.task.create` includes:

```json
{
  "target": { "type": "spaces.space", "id": "Spc001" },
  "input": { "title": "Write release notes" }
}
```

The caller also supplies the required invocation idempotency key. In Code,
`spaces.space("Spc001").task.create(...)` supplies the target, as in the example
above. Chat and MCP use flat arguments such as `{ space, title }`. Queries retain their
own inputs, such as `spaceId` for `spaces.task.list`.
See the [invocation contract](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

### HTTP endpoints

The HTTP API starts at `/api/spaces`. Use the public Space ID as `id`:
[List items](/en/apps/spaces/api?op=GET+%2F%7Bid%7D%2Fitems),
[Create item](/en/apps/spaces/api?op=POST+%2F%7Bid%7D%2Fitems),
[Update item](/en/apps/spaces/api?op=PATCH+%2F%7Bid%7D%2Fitems%2F%7BitemId%7D),
and [Get item by ID](/en/apps/spaces/api?op=GET+%2Fitems%2F%7BitemId%7D).
The generated reference owns request bodies, filters, responses, and errors.

### Safe writes and ordering

| Situation | What to do |
| --- | --- |
| Uncertain response | Reuse the unchanged body and `requestKey` (CLI: `--request-key`). Receipts last 24 hours. Changed input returns `IDEMPOTENCY_CONFLICT`, and a deleted/transferred result returns `CREATE_RESULT_GONE`. REST retries without a key can duplicate. |
| Title changed concurrently | Send `expectedTitle` from your read. `TITLE_CONFLICT` (409) changes nothing. Read and review again. |
| Repetition changed concurrently | Send `expectedRecurrence` from your read with a new `recurrence` or a new time of a series, `null` for an event that did not repeat. `RECURRENCE_CONFLICT` (409) changes nothing. Read and review again. |
| Series moved before you change or delete one of its events | Send the `recurrence` of the series as `expectedRecurrence` with the `recurrenceId`. `RECURRENCE_CONFLICT` (409) changes nothing. Read the events again. |
| Concurrent assignment | Use replacement **or** add/remove deltas, never both. For CLI/capability changes, release the claim before removing its holder. |
| Date-only deadline | Send `YYYY-MM-DD` for all-day, an offset-aware ISO date-time for timed, or `null` to clear. |
| Stale move neighbor | Reload the column after a 404/409 before retrying. Neighbor IDs take precedence over a rank. |
| Background action refused | Check write access and the mandate. Plain creation, links, comments, and tag changes can run in the background. Templates and assignee changes, including assignment at creation, need confirmation. |

See [Retry and concurrent Spaces task writes](/en/docs/reference/spaces-task-mutations)
for exact retry and background approval rules. Item creation and comment creation
have their own required capability idempotency keys. Do not generate a fresh one
for a retry of the same effect.

### Calendar and pagination

Follow `page.nextCursor` while `page.hasMore`, keeping filters unchanged. Bound
your loop to the run's call budget. A short or empty page is not necessarily the
end. If you stop early, label the result incomplete.

`spaces.event.agenda` reads event occurrences, excluding task deadlines, in a
half-open `[from, to)` interval of at most 31 days. Use offset-aware instants.
Collect its pages and sort by `startsAt`. Changing the range, Space, or assignment
requires a fresh cursor. If a series exceeds the recurrence budget,
inspect the series with `spaces.event.list` and `spaces.item.read`.

### Delete events of a series

`spaces.item.delete` with the `itemId` of a repeating series deletes every event
of it. To delete less, pass `occurrence` with the `recurrenceId` that
`spaces.event.agenda` returns and a `scope`:

- `this` deletes only that event. An event that was changed on its own does not
  return at its old time.
- `following` deletes that event and all later ones. An event counts by its place
  in the series, not by the time it was moved to.

Also pass `expectedRecurrence`: the `recurrence` that `spaces.event.agenda`
returned with the event. If somebody moved the series or changed how it repeats
since then, the time can belong to another event. The request then fails with
`RECURRENCE_CONFLICT`, and nothing is deleted. Without the field, the event that
has this time now is deleted. See
[Name one event of a series](/en/docs/reference/spaces-task-mutations#name-one-event-of-a-series).

A series stores no time zone of its own. Which events it has for a deletion
follows the time zone of the installation, never that of the caller.
`recurrenceId` is therefore the time of the event in that zone, or the stored
`recurrenceId` of a changed event. A time calculated in another zone can differ
after a clock change. The request is then refused and nothing changes.

Deleting the same event again changes nothing. A series with no event left is
deleted. Deleting the `itemId` of a changed event deletes only that event.

In the terminal, `cld spaces rm <item> --occurrence <time>` deletes one event and
`--following` adds the later ones. It sends the repetition that it reads before
it deletes; `--expected-recurrence` and `--expected-start` replace it with what
you read earlier. Over HTTP, send
`POST /api/spaces/{id}/items/{itemId}/recurrence/remove` with `recurrenceId`,
`scope`, and `expectedRecurrence`, where `itemId` is the series. A series can leave out at most 1,000
events one by one.

However an event leaves its series, its date leaves with it. An item update that
clears or changes `recurringEventId` does the same as a deletion for the old
series. An update cannot give a changed event another `recurrenceId`; move it
with `startsAt` and `endsAt`.

### Move a series

Send a new `startsAt` and `endsAt` for the series, and `recurrence` only when the
rule changes. The server moves deleted dates, changed events, and comments: the
n-th event of the series becomes the n-th event of the moved one. When the
frequency, the interval, or the weekdays change too, a date moves by as many days
as the start and gets the new time of day.

Send `expectedRecurrence` as you read it, so that a series somebody ended or
removed meanwhile is neither moved nor brought back. See
[Check the repetition of an event](/en/docs/reference/spaces-task-mutations#check-the-repetition-of-an-event).

When you send `recurrence`, its `exdate` is the list of deleted dates. Send the
stored dates as you read them, and they move along with the start; do not move
them yourself. Any other list replaces the stored one as it is. An empty list
brings all deleted events back.

Without `exdate`, an HTTP `PATCH` keeps the deleted dates and moves them along.
`spaces.event.update` treats a missing `exdate` as an empty list, so always send
the stored one there.

### Calendar invitations

Use `spaces.calendar-invitation.preview` before importing a Mail invitation.
`spaces.calendar-destination.list` finds writable destinations. Invitation
prepare/commit operations coordinate with Mail, and some are `code: false`.
Use the [invitation draft workflow](/en/apps/mail/automation#prepare-a-calendar-reply) and inspect
[HTTP invitation context](/en/apps/spaces/api?op=GET+%2F%7Bid%7D%2Fitems%2F%7BitemId%7D%2Finvitation-context)
before preparing a draft.

### Reactions and attachment content

Reaction add/remove operations are idempotent and do not reset inactivity.
Attachment URLs require item read access. See the [user guide](/en/apps/spaces/guide#react-to-an-item)
for limits and [attachment operations](/en/apps/spaces/api?op=GET+%2F%7Bid%7D%2Fitems%2F%7BitemId%7D%2Fattachments)
for access and content handling.

## Connect a program to one Space

A script that works in one Space gets a service account of this Space, with an API key of
its own. As a manager, open **Space settings → Integrations → Service accounts** and create
one. Choose the lowest level that works:

| Level | What the program can do |
| --- | --- |
| **View** | Read tasks, events, comments, and attachments |
| **Edit** | Also create and change tasks and events, claim tasks, comment, and react |
| **Manage** | Also change access and wormholes, and delete the Space |

Cloud shows the key once, so store it at once. The list also shows the Code of the Space.
Deleting the Space deletes its service accounts, and their keys stop working.

In a terminal, use the plugin `service-accounts`. It needs the ID of the Space from
`cld spaces ls --json` and a sign-in with the `admin` scope:

```bash
cld plugins install service-accounts
cld login <profile> --scope 'openid profile email offline_access read write admin'
cld service-accounts add spaces.space <space-id> --name "Nightly import" --level write --out import.key
```

The key ends after 90 days unless you pass `--expires never` or a date. Only a person who
manages the Space can manage these accounts. A service account cannot, also with **Manage**.
A personal API key can list these accounts, change their name and level, and create one with
`--no-key`. It cannot create, replace, or delete a key, or delete an account.

## Share a Space with a service account

Share a Space with an account that exists already if one program works in several Spaces.

A manager can grant View/Edit to a person, group, or service account under
**Space settings → Access → Edit access**. Changing the sharing needs **Manage**.
A sign-in with scopes also needs the `admin` scope. A read/write scope is not
enough. An API key without scopes needs only **Manage**. Grant another manager
before removing the last one (`LAST_MANAGER`, 409).

The access of a Space decides for every service account, also for one of another
Space. A sign-in with scopes never gets more than they allow. With Edit,
a service account claims tasks, comments, and reacts under its own name. Only
people and their personal API keys create Spaces.

If a Space is public, every service account can read it. An account of the
organization gets the level of the public entry, so it can also change a Space
that is shared publicly with Edit. A service account of a Space, one of a
person with rights of its own, and Code only read, and need Edit of their own to
change something.

Only you can add your own service account to a Space, and you need Manage there.
While the account has no entry that counts, everybody else who manages the Space gets
the same answer as for an account that does not exist: `403` with the code
`ACCOUNT_NOT_AVAILABLE`. If it has one, adding it again answers `409` for everybody.
Others who manage the Space see the account in the access list with your name. They can
change its level to View or Edit, and can remove its entry. An account that acts with all
your rights needs no share.

A share with a service account of a person with rights of its own rests on the entry
through which this person manages the Space. While that entry does not give Manage,
the share is paused. If that entry is deleted, the share is deleted too, and the
person shares again.

### Code access to a Space

Personal Code runs as its owner. For Code that runs as a dedicated service
account, share the Space by the Code's exact handle. Give View or Edit as needed.
Code service accounts get no Manage and no inherited group access. They can read a
public Space without a share, but never change it.
Activation and version approval grant no Space access. Revocation applies at
the next permission check. Reactivation cannot restore the share. See
[Code with access](/en/docs/identity/authorization#code-with-access).

## Implementation tasks and agent handoffs

Keep the repository's Space ID in agent instructions. Find an open, unblocked
task, read its context, then claim it with a fresh worker UUID:

```bash
cld --profile work spaces ls Spc001 --ready --json
cld --profile work spaces show Item01 --context --json
claim_id=$(uuidgen)
cld --profile work spaces claim Item01 --claim-id "$claim_id"
cld --profile work spaces progress Item01 --claim-id "$claim_id" --from handoff.md
cld --profile work spaces done Item01 --claim-id "$claim_id" --from result.md --commit a1b2c3d
```

Replace the example IDs and commit hash. Prepare `handoff.md` and `result.md` with your notes. Retain that claim ID for retries,
progress, completion, and release. Claims do not expire and are not locks on
ordinary edits. A task whose service account is disabled or deleted is free again. A competing claim conflicts even under the same account. You and
your personal API keys share a claim, so either of you can go on with its ID.
When stopping, use `cld --profile work spaces release Item01 --claim-id "$claim_id"`.
An ended claim returns 409. Read the current work before acting.

Completion can save a result and commit atomically. The commit needs a result.
Progress and result notes hold up to 5,000 characters. Reopening retains the
last result. `show --context` includes only pages of comments and dependents.
Follow their pagination before treating the context as complete. See
[task write rules](/en/docs/reference/spaces-task-mutations).

## Connect automations to a Space

Each event identifies the Space and refers to an item or comment.
Read its current content through an authorized capability.

| Event | When it occurs |
| --- | --- |
| `spaces.item.created` | A task or event was created |
| `spaces.item.completed` | An open item became completed |
| `spaces.item.updated` | Assignees, deadline, or status changed. `data.changed` names the changed fields |
| `spaces.item.due` | An open task reached its deadline |
| `spaces.comment.created` | A comment was added |

Code subscribes with `app.on(spaces.space("Spc001"), "spaces.item.due", handler)`.
The executing account must be able to read that Space at activation and before
each run. In the handler, use `event.subject.id` with `spaces.item.read`. The
event itself grants no access.

Due events exclude tasks already overdue at the first successful sweep. A
future deadline permits a new due event when reached. If you need a periodic
review of all overdue work, use a schedule and a task query instead.
See [resource events](/en/docs/platform/app-events#built-in-resource-events) and
[Code event handlers](/en/docs/platform/code-sdk#react-to-resource-events) for
retry, delivery, pause, and catch-up rules.

## Integrate resource discussions

Application authors can use the [discussions role](/en/docs/platform/resource-types-and-discussions):
Spaces nests `item` inside `space`, with permission-aware readers, localized
views and `spaces.space.containers` for container discovery.
